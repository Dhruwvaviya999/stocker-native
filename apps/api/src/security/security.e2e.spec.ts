import { type INestApplication, RequestMethod } from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Connection } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';

import { assertTestDatabase, dropTestDatabase } from '@/testing/test-database';
import { createTestSuperAdmin, createTestUser } from '@/testing/test-identity';

/**
 * The security suite (sections 59 and 92).
 *
 * Every test here is an ATTACK, written from the attacker's side. Nothing in
 * this file asserts that a feature works; each case asserts that something a
 * hostile caller would try is refused, and refused in a way that discloses
 * nothing useful.
 *
 * Runs against real MongoDB in a database of its own, through the assembled
 * application — guards, pipes, filters, middleware and the limiter all active,
 * in the order they run in production. A mocked guard would prove nothing.
 */
const TEST_DB_NAME = 'stocker_test_security';

assertTestDatabase(TEST_DB_NAME);

/**
 * MUST be assigned before `@/app.module` is loaded — `ConfigModule.forRoot()`
 * validates the environment at module-evaluation time.
 */
function applyTestEnvironment(): void {
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = `mongodb://127.0.0.1:27017/${TEST_DB_NAME}`;
  process.env.MONGODB_DB_NAME = TEST_DB_NAME;
  process.env.API_PREFIX = 'api/v1';
  process.env.CORS_ORIGINS = '*';
  process.env.JWT_ACCESS_SECRET = 'test-access-secret-0123456789-abcdefghijklmnop';
  process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-0123456789-abcdefghijklmnop';
  process.env.JWT_ACCESS_TTL = '15m';
  process.env.JWT_REFRESH_TTL = '30d';
  process.env.BCRYPT_ROUNDS = '10';
  /*
   * ON, unlike every other suite.
   *
   * The other e2e files switch the limiter off because they sign dozens of
   * accounts in from one address. This one is where the shipped limits are proved,
   * so it runs with the real thing — which is also why every fixture below is
   * created ONCE in `beforeAll` rather than per test.
   */
  process.env.RATE_LIMIT_ENABLED = 'true';
}

applyTestEnvironment();

const PASSWORD = 'Correct-Horse-9-Battery';

const ROUTES = {
  register: '/api/v1/auth/register',
  login: '/api/v1/auth/login',
  refresh: '/api/v1/auth/refresh',
  logout: '/api/v1/auth/logout',
  me: '/api/v1/auth/me',
  companies: '/api/v1/companies',
  products: '/api/v1/products',
  categories: '/api/v1/categories',
  brands: '/api/v1/brands',
  inventory: '/api/v1/inventory',
  sales: '/api/v1/sales',
  customers: '/api/v1/customers',
  suppliers: '/api/v1/suppliers',
  purchaseOrders: '/api/v1/purchase-orders',
  reportsDashboard: '/api/v1/reports/dashboard',
  health: '/health',
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function successData(body: unknown): unknown {
  if (!isRecord(body) || body['success'] !== true) {
    throw new Error(`expected a success envelope, got ${JSON.stringify(body)}`);
  }
  return body['data'];
}

function errorCode(body: unknown): string {
  if (!isRecord(body) || !isRecord(body['error'])) return '';
  const code = body['error']['code'];
  return typeof code === 'string' ? code : '';
}

interface Actor {
  email: string;
  userId: string;
  accessToken: string;
  refreshToken: string;
  /** Company login identity; empty for an account that belongs to no company. */
  companyCode: string;
  username: string;
}

interface Tenant {
  companyId: string;
  admin: Actor;
  staff: Actor;
  productId: string;
  variantId: string;
  categoryId: string;
  brandId: string;
}

describe('security (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  let connection: Connection;

  /** Two whole tenants that never touch each other. Built once; see the note above. */
  let alpha: Tenant;
  let beta: Tenant;
  /** Signed in, member of nothing. */
  let outsider: Actor;

  beforeAll(async () => {
    const { AppModule } = await import('@/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1', { exclude: [{ path: 'health', method: RequestMethod.GET }] });
    await app.init();

    server = app.getHttpServer();
    connection = app.get<Connection>(getConnectionToken());

    await connection.dropDatabase();

    /*
     * Login is limited too, so the limiter's store is cleared before each
     * fixture sign-in. That is not cheating the test: the limiter is asserted
     * directly in its own describe block below, against the real counters, and
     * clearing here keeps that assertion honest.
     */
    const { RateLimitStore } = await import('@/common');
    const store = app.get(RateLimitStore);

    const loginActor = async (companyCode: string, username: string): Promise<Actor> => {
      store.clear();
      const response = await request(server)
        .post(ROUTES.login)
        .send({ companyCode, username, password: PASSWORD });
      expect(response.status).toBe(200);

      const data = successData(response.body);
      if (!isRecord(data) || !isRecord(data['user'])) throw new Error('bad login payload');
      return {
        email: String(data['user']['email']),
        userId: String(data['user']['id']),
        accessToken: String(data['accessToken']),
        refreshToken: String(data['refreshToken']),
        companyCode,
        username,
      };
    };

    // No endpoint grants SUPER_ADMIN — that is asserted below. Production uses
    // `pnpm grant:super-admin`; the fixture writes the account directly.
    const root = await createTestSuperAdmin(app);

    const buildTenant = async (prefix: string): Promise<Tenant> => {
      const companyCode = prefix.toUpperCase();
      const created = await request(server)
        .post(ROUTES.companies)
        .set('Authorization', `Bearer ${root.token}`)
        .send({
          name: `${prefix} Trading`,
          code: companyCode,
          admin: { name: `${prefix} admin`, password: PASSWORD, email: `${prefix}.admin@example.com` },
        });
      expect(created.status).toBe(201);
      const companyId = String((successData(created.body) as Record<string, Record<string, unknown>>)['company']['id']);
      const admin = await loginActor(companyCode, 'admin01');

      const asAdmin = (method: 'get' | 'post' | 'patch', path: string) =>
        request(server)[method](path)
          .set('Authorization', `Bearer ${admin.accessToken}`)
          .set('X-Company-Id', companyId);

      const addedStaff = await asAdmin('post', `${ROUTES.companies}/${companyId}/members`).send({
        name: `${prefix} staff`,
        role: 'STAFF',
        password: PASSWORD,
        email: `${prefix}.staff@example.com`,
      });
      expect(addedStaff.status).toBe(201);
      const staff = await loginActor(
        companyCode,
        String((successData(addedStaff.body) as Record<string, unknown>)['username']),
      );

      const category = await asAdmin('post', ROUTES.categories).send({ name: `${prefix} Shoes` });
      const brand = await asAdmin('post', ROUTES.brands).send({ name: `${prefix} Brand` });
      const categoryId = String((successData(category.body) as Record<string, unknown>)['id']);
      const brandId = String((successData(brand.body) as Record<string, unknown>)['id']);

      const product = await asAdmin('post', ROUTES.products).send({
        articleNo: `${prefix.toUpperCase()}-1`,
        articleName: `${prefix} Runner`,
        category: categoryId,
        brand: brandId,
        basePurchasePricePaise: 100_000,
        baseSellingPricePaise: 200_000,
        unit: 'PAIR',
        variants: [{ sku: `${prefix.toUpperCase()}-1-9`, size: '9', color: 'Black', barcode: `890${prefix.length}234567890` }],
      });
      expect(product.status).toBe(201);
      const productData = successData(product.body) as Record<string, unknown>;
      const variants = productData['variants'] as Record<string, unknown>[];

      return {
        companyId,
        admin,
        staff,
        productId: String(productData['id']),
        variantId: String(variants[0]?.['id']),
        categoryId,
        brandId,
      };
    };

    alpha = await buildTenant('alpha');
    beta = await buildTenant('beta');
    const outsiderUser = await createTestUser(app, {
      name: 'Outsider',
      email: 'outsider@example.com',
      password: PASSWORD,
    });
    outsider = {
      email: outsiderUser.email,
      userId: outsiderUser.userId,
      accessToken: outsiderUser.token,
      refreshToken: '',
      companyCode: '',
      username: '',
    };

    store.clear();
  }, 120_000);

  afterAll(async () => {
    await dropTestDatabase(connection);
    await app.close();
  });

  /** As a given actor, in a given company. */
  function as(
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    actor: Actor,
    companyId?: string,
  ) {
    const call = request(server)[method](path).set('Authorization', `Bearer ${actor.accessToken}`);
    return companyId === undefined ? call : call.set('X-Company-Id', companyId);
  }

  /* ---------------------------------------------------------------------- */
  /* Authentication bypass                                                  */
  /* ---------------------------------------------------------------------- */

  describe('authentication bypass', () => {
    it('refuses every business endpoint without a token', async () => {
      for (const path of [
        ROUTES.me,
        ROUTES.products,
        ROUTES.inventory,
        ROUTES.sales,
        ROUTES.customers,
        ROUTES.suppliers,
        ROUTES.purchaseOrders,
        ROUTES.categories,
        ROUTES.brands,
      ]) {
        const response = await request(server).get(path);
        expect(response.status).toBe(401);
      }
    });

    it('refuses a forged token', async () => {
      // Structurally a JWT, signed with nothing this server knows.
      const forged =
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJkZWFkYmVlZmRlYWRiZWVmZGVhZGJlZWYifQ.not-a-real-signature';
      const response = await request(server)
        .get(ROUTES.me)
        .set('Authorization', `Bearer ${forged}`);

      expect(response.status).toBe(401);
    });

    it('refuses a REFRESH token presented as an access token', async () => {
      // The reason the two secrets must differ. With one key, a stolen refresh
      // token — which is long-lived and travels in a body — would verify at
      // every protected endpoint.
      const response = await request(server)
        .get(ROUTES.me)
        .set('Authorization', `Bearer ${alpha.admin.refreshToken}`);

      expect(response.status).toBe(401);
    });

    it('refuses a token for a user that no longer exists', async () => {
      const ghost = await createTestUser(app, { name: 'Ghost', email: 'ghost@example.com' });
      const token = ghost.token;
      await connection.collection('users').deleteOne({ email: 'ghost@example.com' });

      const response = await request(server)
        .get(ROUTES.me)
        .set('Authorization', `Bearer ${token}`);

      expect(response.status).toBe(401);
    });

    it('never returns a password hash from any auth endpoint', async () => {
      const response = await as('get', ROUTES.me, alpha.admin, alpha.companyId);
      const body = JSON.stringify(response.body);

      expect(body).not.toMatch(/passwordHash/i);
      expect(body).not.toMatch(/\$2[aby]\$/); // a bcrypt digest
    });
  });

  /* ---------------------------------------------------------------------- */
  /* Cross-tenant access (BOLA / IDOR)                                      */
  /* ---------------------------------------------------------------------- */

  describe('BOLA / IDOR — company A reaching for company B', () => {
    /**
     * The core attack this application must survive: a real, authenticated user
     * naming a real object id that belongs to somebody else.
     *
     * The company header is the caller's OWN company throughout, because that is
     * the realistic case — the attacker is properly signed in and simply changes
     * the id in the URL.
     */
    it("refuses B's product, category, brand and variant", async () => {
      const attempts: [string, string][] = [
        ['product', `${ROUTES.products}/${beta.productId}`],
        ['category', `${ROUTES.categories}/${beta.categoryId}`],
        ['brand', `${ROUTES.brands}/${beta.brandId}`],
        ['variant positions', `${ROUTES.inventory}/variants/${beta.variantId}/positions`],
      ];

      for (const [label, path] of attempts) {
        const response = await as('get', path, alpha.admin, alpha.companyId);
        expect([403, 404]).toContain(response.status);
        expect(JSON.stringify(response.body)).not.toContain('beta');
        expect(label).toBeTruthy();
      }
    });

    it("refuses to MUTATE B's objects", async () => {
      // A read that leaks is bad; a write that lands is worse.
      const patch = await as(
        'patch',
        `${ROUTES.products}/${beta.productId}`,
        alpha.admin,
        alpha.companyId,
      ).send({ articleName: 'Renamed by the wrong company' });
      expect([403, 404]).toContain(patch.status);

      // And B still sees its own name.
      const check = await as('get', `${ROUTES.products}/${beta.productId}`, beta.admin, beta.companyId);
      expect(check.status).toBe(200);
      expect(JSON.stringify(check.body)).toContain('beta Runner');
    });

    it('refuses a company header naming a company the caller is not in', async () => {
      // Claiming an id grants nothing: the guard verifies membership every time.
      const response = await as('get', ROUTES.products, alpha.admin, beta.companyId);

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe('COMPANY_ACCESS_DENIED');
    });

    it('answers identically for a company that exists and one that does not', async () => {
      // Otherwise the difference is an oracle for enumerating tenants.
      const real = await as('get', ROUTES.products, outsider, beta.companyId);
      const invented = await as('get', ROUTES.products, outsider, '0'.repeat(24));
      const malformed = await as('get', ROUTES.products, outsider, 'not-an-object-id');

      expect(real.status).toBe(403);
      expect(invented.status).toBe(403);
      expect(malformed.status).toBe(403);
      expect(errorCode(real.body)).toBe(errorCode(invented.body));
      expect(errorCode(real.body)).toBe(errorCode(malformed.body));
    });

    it('refuses every company-scoped read with no company at all', async () => {
      for (const path of [ROUTES.products, ROUTES.inventory, ROUTES.sales, ROUTES.suppliers]) {
        const response = as('get', path, alpha.admin);
        expect((await response).status).toBe(403);
      }
    });

    it("refuses to read B's member list", async () => {
      const response = await as(
        'get',
        `${ROUTES.companies}/${beta.companyId}/members`,
        alpha.admin,
      );
      expect(response.status).toBe(403);
    });
  });

  /* ---------------------------------------------------------------------- */
  /* Privilege escalation                                                   */
  /* ---------------------------------------------------------------------- */

  describe('privilege escalation', () => {
    it('has no public registration endpoint', async () => {
      const response = await request(server).post(ROUTES.register).send({
        name: 'Climber',
        email: 'climber@example.com',
        password: PASSWORD,
      });

      expect(response.status).toBe(404);
    });

    it('ignores a globalRole smuggled into member creation', async () => {
      const response = await as(
        'post',
        `${ROUTES.companies}/${alpha.companyId}/members`,
        alpha.admin,
        alpha.companyId,
      ).send({ name: 'Climber', role: 'STAFF', password: PASSWORD, globalRole: 'SUPER_ADMIN' });

      // `forbidNonWhitelisted` rejects the unknown property outright, which is
      // the stronger answer — the field never reaches a service at all.
      expect(response.status).toBe(400);
    });

    it('refuses a STAFF member the operations reserved for a MANAGER', async () => {
      const forbidden: [string, 'post' | 'patch' | 'delete', Record<string, unknown>][] = [
        [ROUTES.categories, 'post', { name: 'Staff made this' }],
        [ROUTES.brands, 'post', { name: 'Staff made this' }],
        [`${ROUTES.inventory}/adjustments`, 'post', {}],
        [`${ROUTES.inventory}/transfers`, 'post', {}],
        [ROUTES.suppliers, 'post', { name: 'Staff supplier' }],
      ];

      for (const [path, method, body] of forbidden) {
        const response = await as(method, path, alpha.staff, alpha.companyId).send(body);
        expect(response.status).toBe(403);
        expect(errorCode(response.body)).toBe('PERMISSION_DENIED');
      }
    });

    it('refuses STAFF the commercial reports', async () => {
      const response = await as(
        'get',
        '/api/v1/reports/sales/summary?from=2026-01-01T00:00:00.000Z&to=2026-02-01T00:00:00.000Z',
        alpha.staff,
        alpha.companyId,
      );
      expect(response.status).toBe(403);
    });

    it('does not name the missing permission', async () => {
      // Naming it describes the authorisation model to somebody probing it, and
      // the caller cannot act on the answer anyway.
      const response = await as('post', ROUTES.categories, alpha.staff, alpha.companyId).send({
        name: 'x',
      });

      const message = JSON.stringify(response.body);
      expect(message).not.toContain('category:create');
      expect(message).not.toContain('MANAGER');
    });

    it('refuses a member of nothing everything company-scoped', async () => {
      const response = await as('get', ROUTES.products, outsider, alpha.companyId);
      expect(response.status).toBe(403);
    });

    it('cuts access off the moment a membership is deactivated', async () => {
      // The permission set is recomputed per request from the database, so this
      // takes effect on the very next call rather than when the token expires.
      const before = await as('get', ROUTES.products, alpha.staff, alpha.companyId);
      expect(before.status).toBe(200);

      await connection
        .collection('company_memberships')
        .updateOne({ user: { $exists: true }, role: 'STAFF' }, { $set: { isActive: false } });

      const after = await as('get', ROUTES.products, alpha.staff, alpha.companyId);
      expect(after.status).toBe(403);
      expect(errorCode(after.body)).toBe('MEMBERSHIP_INACTIVE');

      await connection
        .collection('company_memberships')
        .updateOne({ role: 'STAFF', isActive: false }, { $set: { isActive: true } });
    });
  });

  /* ---------------------------------------------------------------------- */
  /* MongoDB injection                                                      */
  /* ---------------------------------------------------------------------- */

  describe('MongoDB operator injection', () => {
    /**
     * The classic: a value that arrives as `{ "$ne": null }` and is spread into
     * a filter stops meaning "match this" and starts meaning "match everything".
     * On a tenant-scoped collection that is how one company's query returns
     * another company's rows.
     */
    it('refuses an operator object in a query parameter', async () => {
      const payloads = [
        'search[$ne]=null',
        'search[$gt]=',
        'isActive[$ne]=false',
        'sort[$ne]=null',
        'page[$gt]=0',
        'limit[$ne]=1',
      ];

      for (const payload of payloads) {
        const response = await as(
          'get',
          `${ROUTES.products}?${payload}`,
          alpha.admin,
          alpha.companyId,
        );
        // Either rejected outright, or coerced to something harmless — never a
        // 500, and never somebody else's data.
        expect(response.status).not.toBe(500);
        expect(JSON.stringify(response.body)).not.toContain('beta');
      }
    });

    it('refuses an operator object in a request body', async () => {
      const response = await as('post', ROUTES.categories, alpha.admin, alpha.companyId).send({
        name: { $ne: null },
      });

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe('VALIDATION_ERROR');
    });

    it('treats a search string as data, not as a query', async () => {
      const response = await as(
        'get',
        `${ROUTES.products}?search=${encodeURIComponent('{"$ne":null}')}`,
        alpha.admin,
        alpha.companyId,
      );

      expect(response.status).toBe(200);
      // The literal string matches nothing; it certainly does not match all.
      const data = successData(response.body) as Record<string, unknown>;
      expect((data['items'] as unknown[]).length).toBe(0);
    });

    it('refuses an unknown property rather than passing it to the database', async () => {
      const response = await as('post', ROUTES.categories, alpha.admin, alpha.companyId).send({
        name: 'Legit',
        $where: 'sleep(5000)',
      });

      expect(response.status).toBe(400);
    });
  });

  /* ---------------------------------------------------------------------- */
  /* Regex and search abuse                                                 */
  /* ---------------------------------------------------------------------- */

  describe('search and regex abuse', () => {
    it('survives every regex metacharacter as a search term', async () => {
      // Unescaped, `.*` matches the entire catalog and `(a+)+$` is catastrophic
      // backtracking. Escaping turns each of these into a literal.
      const hostile = ['.*', '.*.*.*', '(', '[', '\\', '^', '$', '(a+)+$', '((((((a))))))*'];

      for (const term of hostile) {
        const response = await as(
          'get',
          `${ROUTES.products}?search=${encodeURIComponent(term)}`,
          alpha.admin,
          alpha.companyId,
        );

        expect(response.status).toBe(200);
        const data = successData(response.body) as Record<string, unknown>;
        // `.*` as a LITERAL matches no article name, which is the proof that it
        // was escaped rather than compiled.
        expect((data['items'] as unknown[]).length).toBe(0);
      }
    });

    it('refuses a search term long enough to be a payload', async () => {
      const response = await as(
        'get',
        `${ROUTES.products}?search=${'a'.repeat(5_000)}`,
        alpha.admin,
        alpha.companyId,
      );

      expect(response.status).toBe(400);
    });
  });

  /* ---------------------------------------------------------------------- */
  /* Sort injection                                                         */
  /* ---------------------------------------------------------------------- */

  describe('sort injection', () => {
    it('ignores a sort field that is not on the allow-list', async () => {
      // Never interpolated: an unknown key falls back to the default sort
      // rather than reaching the database.
      const response = await as(
        'get',
        `${ROUTES.products}?sort=passwordHash`,
        alpha.admin,
        alpha.companyId,
      );

      expect([200, 400]).toContain(response.status);
      expect(response.status).not.toBe(500);
    });

    it('refuses a sort value long enough to be a payload', async () => {
      const response = await as(
        'get',
        `${ROUTES.products}?sort=${'a'.repeat(500)}`,
        alpha.admin,
        alpha.companyId,
      );

      expect(response.status).toBe(400);
    });
  });

  /* ---------------------------------------------------------------------- */
  /* Pagination abuse                                                       */
  /* ---------------------------------------------------------------------- */

  describe('pagination abuse', () => {
    it('refuses a page size big enough to hurt', async () => {
      for (const limit of ['1000000', '101', '0', '-1', 'abc', 'Infinity', 'NaN', '1e10']) {
        const response = await as(
          'get',
          `${ROUTES.products}?limit=${limit}`,
          alpha.admin,
          alpha.companyId,
        );
        expect(response.status).toBe(400);
      }
    });

    it('refuses a nonsensical page number', async () => {
      for (const page of ['0', '-1', 'abc', '1.5']) {
        const response = await as(
          'get',
          `${ROUTES.products}?page=${page}`,
          alpha.admin,
          alpha.companyId,
        );
        expect(response.status).toBe(400);
      }
    });

    it('bounds a default page even when nothing is asked for', async () => {
      const response = await as('get', ROUTES.products, alpha.admin, alpha.companyId);
      const data = successData(response.body) as Record<string, Record<string, unknown>>;

      expect(Number(data['meta']['limit'])).toBeLessThanOrEqual(100);
    });
  });

  /* ---------------------------------------------------------------------- */
  /* Boolean coercion                                                       */
  /* ---------------------------------------------------------------------- */

  describe('boolean query parameters', () => {
    it('accepts exactly true and false, and refuses everything ambiguous', async () => {
      const accepted = ['true', 'false'];
      const refused = ['TRUE', 'False', '1', '0', 'yes', 'no', 'null', 'undefined', ''];

      for (const value of accepted) {
        const response = await as(
          'get',
          `${ROUTES.products}?isActive=${value}`,
          alpha.admin,
          alpha.companyId,
        );
        expect(response.status).toBe(200);
      }

      for (const value of refused) {
        const response = await as(
          'get',
          `${ROUTES.products}?isActive=${value}`,
          alpha.admin,
          alpha.companyId,
        );
        expect(response.status).toBe(400);
      }
    });

    it('means what it says: isActive=false does not return active rows', async () => {
      // The Phase 4 bug, re-asserted. Implicit conversion truthy-casts the
      // string 'false' to `true`, which returned exactly the wrong half.
      const response = await as(
        'get',
        `${ROUTES.products}?isActive=false`,
        alpha.admin,
        alpha.companyId,
      );

      const data = successData(response.body) as Record<string, unknown>;
      expect((data['items'] as unknown[]).length).toBe(0);
    });
  });

  /* ---------------------------------------------------------------------- */
  /* Request size                                                           */
  /* ---------------------------------------------------------------------- */

  describe('request size', () => {
    it('refuses a body larger than the configured limit', async () => {
      const response = await as('post', ROUTES.categories, alpha.admin, alpha.companyId)
        .set('Content-Type', 'application/json')
        .send({ name: 'x', description: 'y'.repeat(400_000) });

      // 413 from body-parser, or 400 if it is rejected as malformed first.
      expect([400, 413]).toContain(response.status);
    });

    it('refuses an array of items long enough to be an attack', async () => {
      const items = Array.from({ length: 5_000 }, () => ({
        variant: alpha.variantId,
        quantity: 1,
        unitPurchasePricePaise: 1_000,
      }));

      const response = await as('post', ROUTES.purchaseOrders, alpha.admin, alpha.companyId).send({
        supplier: '0'.repeat(24),
        items,
      });

      expect([400, 413]).toContain(response.status);
    });

    it('refuses malformed JSON cleanly, with a request id', async () => {
      const response = await request(server)
        .post(ROUTES.login)
        .set('Content-Type', 'application/json')
        .send('{"email": "a@b.c", ');

      expect(response.status).toBe(400);
      expect(response.headers['x-request-id']).toMatch(/^[0-9a-f]{16}$/);
      expect(JSON.stringify(response.body)).not.toMatch(/at \w+ \(/);
    });
  });

  /* ---------------------------------------------------------------------- */
  /* Rate limiting                                                          */
  /* ---------------------------------------------------------------------- */

  describe('rate limiting', () => {
    it('throttles repeated failed logins and returns 429 with Retry-After', async () => {
      const attempt = () =>
        request(server).post(ROUTES.login).send({ companyCode: alpha.admin.companyCode, username: alpha.admin.username, password: 'wrong-one' });

      let throttled: request.Response | undefined;
      for (let i = 0; i < 15; i += 1) {
        const response = await attempt();
        if (response.status === 429) {
          throttled = response;
          break;
        }
        expect(response.status).toBe(401);
      }

      expect(throttled).toBeDefined();
      expect(errorCode(throttled?.body)).toBe('RATE_LIMITED');
      expect(Number(throttled?.headers['retry-after'])).toBeGreaterThan(0);
    });

    it('says nothing about the account in a throttled response', async () => {
      const response = await request(server)
        .post(ROUTES.login)
        .send({ companyCode: alpha.admin.companyCode, username: 'nobody-at-all', password: 'wrong' });

      const body = JSON.stringify(response.body);
      expect(body).not.toContain('nobody-at-all');
      expect(body).not.toMatch(/exists|unknown account|no such user/i);
    });

    it('refunds a successful login, so a shared address is not spent by real users', async () => {
      const { RateLimitStore } = await import('@/common');
      const store = app.get(RateLimitStore);
      store.clear();

      for (let i = 0; i < 9; i += 1) {
        const response = await request(server)
          .post(ROUTES.login)
          .send({ companyCode: alpha.admin.companyCode, username: alpha.admin.username, password: PASSWORD });
        expect(response.status).toBe(200);
      }

      // Nine successes have cost nothing, so a tenth still gets through.
      const tenth = await request(server)
        .post(ROUTES.login)
        .send({ companyCode: alpha.admin.companyCode, username: alpha.admin.username, password: PASSWORD });
      expect(tenth.status).toBe(200);

      store.clear();
    });

    it('does not throttle ordinary reads', async () => {
      // A limiter that broke normal use would be worse than none.
      for (let i = 0; i < 40; i += 1) {
        const response = await as('get', ROUTES.products, alpha.admin, alpha.companyId);
        expect(response.status).toBe(200);
      }
    });
  });

  /* ---------------------------------------------------------------------- */
  /* Session and replay                                                     */
  /* ---------------------------------------------------------------------- */

  describe('refresh token replay', () => {
    it('rotates, and burns the whole lineage when a spent token is replayed', async () => {
      const { RateLimitStore } = await import('@/common');
      app.get(RateLimitStore).clear();

      const login = await request(server)
        .post(ROUTES.login)
        .send({ companyCode: alpha.staff.companyCode, username: alpha.staff.username, password: PASSWORD });
      expect(login.status).toBe(200);
      const first = String((successData(login.body) as Record<string, unknown>)['refreshToken']);

      const rotated = await request(server).post(ROUTES.refresh).send({ refreshToken: first });
      expect(rotated.status).toBe(200);
      const second = String((successData(rotated.body) as Record<string, unknown>)['refreshToken']);
      expect(second).not.toBe(first);

      // The replay. A leaked copy of the spent token must not work...
      const replay = await request(server).post(ROUTES.refresh).send({ refreshToken: first });
      expect(replay.status).toBe(401);

      // ...and the successor is burned with it, because we cannot tell which
      // party holds which token. Both sides are forced to sign in again.
      const successor = await request(server).post(ROUTES.refresh).send({ refreshToken: second });
      expect(successor.status).toBe(401);
    });

    it('invalidates a refresh token at logout', async () => {
      const { RateLimitStore } = await import('@/common');
      app.get(RateLimitStore).clear();

      const login = await request(server)
        .post(ROUTES.login)
        .send({ companyCode: beta.staff.companyCode, username: beta.staff.username, password: PASSWORD });
      const token = String((successData(login.body) as Record<string, unknown>)['refreshToken']);

      await request(server).post(ROUTES.logout).send({ refreshToken: token }).expect(200);

      const after = await request(server).post(ROUTES.refresh).send({ refreshToken: token });
      expect(after.status).toBe(401);
    });

    it('answers identically for an unknown, a malformed and a spent token', async () => {
      const responses = await Promise.all([
        request(server).post(ROUTES.refresh).send({ refreshToken: 'not-a-token' }),
        request(server).post(ROUTES.refresh).send({ refreshToken: 'a.b.c' }),
        request(server)
          .post(ROUTES.refresh)
          .send({ refreshToken: alpha.admin.refreshToken.slice(0, -3) + 'aaa' }),
      ]);

      const codes = responses.map((response) => errorCode(response.body));
      expect(new Set(codes).size).toBe(1);
    });
  });

  /* ---------------------------------------------------------------------- */
  /* Disclosure                                                             */
  /* ---------------------------------------------------------------------- */

  describe('what errors and headers disclose', () => {
    it('leaks no stack trace, driver message, path or connection string', async () => {
      // Awaited one at a time. Building the three requests eagerly starts them
      // in parallel against one supertest ephemeral server, which races the
      // listener rather than testing anything.
      const responses = [
        await as('get', `${ROUTES.products}/not-an-object-id`, alpha.admin, alpha.companyId),
        await as('get', `${ROUTES.products}/${'0'.repeat(24)}`, alpha.admin, alpha.companyId),
        await as('post', ROUTES.products, alpha.admin, alpha.companyId).send({ articleNo: 1 }),
      ];

      for (const response of responses) {
        const body = JSON.stringify(response.body);

        expect(body).not.toMatch(/at \w+ \(/);
        expect(body).not.toMatch(/mongodb(\+srv)?:\/\//i);
        expect(body).not.toMatch(/MongoServerError|MongooseError|CastError/);
        expect(body).not.toMatch(/node_modules|[A-Za-z]:\\\\|\/src\//);
        expect(body).not.toMatch(/JWT_|SECRET/i);
      }
    });

    it('sets the security headers on every response, including failures', async () => {
      for (const response of [
        await request(server).get(ROUTES.health),
        await request(server).get(ROUTES.products),
      ]) {
        expect(response.headers['x-content-type-options']).toBe('nosniff');
        expect(response.headers['x-frame-options']).toBe('DENY');
        expect(response.headers['referrer-policy']).toBe('no-referrer');
        expect(response.headers['cross-origin-resource-policy']).toBe('same-origin');
        expect(response.headers['x-powered-by']).toBeUndefined();
      }
    });

    it('does not send HSTS outside production', async () => {
      // Sent from a development server on http://localhost it would poison the
      // developer's browser against every other local service on that host.
      const response = await request(server).get(ROUTES.health);
      expect(response.headers['strict-transport-security']).toBeUndefined();
    });

    it('keeps /health cheap and free of infrastructure detail', async () => {
      const response = await request(server).get(ROUTES.health);
      const body = JSON.stringify(response.body);

      expect(response.status).toBe(200);
      expect(body).not.toMatch(/mongodb(\+srv)?:\/\//i);
      expect(body).not.toMatch(/127\.0\.0\.1|localhost:\d+/);
      expect(body).not.toMatch(/SECRET|password/i);
    });
  });
});
