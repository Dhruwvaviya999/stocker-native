/**
 * Phase 14: the audit trail, end to end.
 *
 * ==================== WHAT THIS SUITE IS FOR ====================
 * An audit trail is only worth having if three things are true of it, and each
 * one fails silently:
 *
 *   IT IS COMPLETE      the events that happened are in it
 *   IT IS TRUE          the events in it happened, and are attributed correctly
 *   IT IS CONFINED      one company's trail is unreachable from another
 *
 * "Silently" is the operative word. A missing record looks exactly like an
 * action nobody performed; a record for a rolled-back transaction looks exactly
 * like one that committed. Neither shows up as an error anywhere. So the tests
 * below drive the real operations over HTTP and then read the trail back, which
 * is the only way to tell the three apart.
 *
 * TRANSACTIONS ARE REQUIRED — the inventory, purchase and sale events are
 * recorded from after-commit hooks, and those are exactly what a suite without
 * transactions cannot exercise.
 */
import type { INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types, type Connection, type Model } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';

import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';
import { dropTestDatabase, resolveTestDatabase } from '@/testing/test-database';

import { AuditAction } from './enums/audit-action.enum';
import { AuditActorType, AuditTargetType } from './enums/audit-target.enum';
import { AuditLog, type AuditLogDocument } from './schemas/audit-log.schema';

const DEFAULT_URI = 'mongodb://127.0.0.1:27018/stocker_test_audit?replicaSet=rstest';
const TEST_TARGET = resolveTestDatabase(DEFAULT_URI, 'AUDIT_TEST_MONGODB_URI');

function applyTestEnvironment(): void {
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = TEST_TARGET.uri;
  process.env.MONGODB_DB_NAME = TEST_TARGET.dbName;
  process.env.API_PREFIX = 'api/v1';
  process.env.CORS_ORIGINS = '*';
  process.env.JWT_ACCESS_SECRET = 'test-access-secret-0123456789-abcdefghijklmnop';
  process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-0123456789-abcdefghijklmnop';
  process.env.JWT_ACCESS_TTL = '15m';
  process.env.JWT_REFRESH_TTL = '30d';
  process.env.BCRYPT_ROUNDS = '10';
  process.env.RATE_LIMIT_ENABLED = 'false';
}

applyTestEnvironment();

const PASSWORD = 'Correct-Horse-9';
const COMPANY_HEADER = 'X-Company-Id';

const ROUTES = {
  register: '/api/v1/auth/register',
  companies: '/api/v1/companies',
  categories: '/api/v1/categories',
  brands: '/api/v1/brands',
  products: '/api/v1/products',
  suppliers: '/api/v1/suppliers',
  customers: '/api/v1/customers',
  purchases: '/api/v1/purchase-orders',
  sales: '/api/v1/sales',
  inventory: '/api/v1/inventory',
  stockIn: '/api/v1/inventory/stock-in',
  stockOut: '/api/v1/inventory/stock-out',
  transfers: '/api/v1/inventory/transfers',
  adjustments: '/api/v1/inventory/adjustments',
  returns: '/api/v1/inventory/returns',
  audit: '/api/v1/audit-logs',
} as const;

/* -------------------------------------------------------------------------- */
/* Wire-shape narrowing                                                       */
/* -------------------------------------------------------------------------- */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function describeValue(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

function successData(body: unknown): unknown {
  if (!isRecord(body) || body['success'] !== true || !('data' in body)) {
    throw new Error(`expected a success envelope, received ${describeValue(body)}`);
  }
  return body['data'];
}

function errorCode(body: unknown): string {
  if (!isRecord(body) || !isRecord(body['error'])) {
    throw new Error(`expected an error envelope, received ${describeValue(body)}`);
  }
  const code = body['error']['code'];
  if (typeof code !== 'string') throw new Error('error envelope has no code');
  return code;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`expected an object, received ${describeValue(value)}`);
  return value;
}

function items(data: unknown): Record<string, unknown>[] {
  const page = asRecord(data);
  if (!Array.isArray(page['items'])) {
    throw new Error(`not a paginated payload: ${describeValue(data)}`);
  }
  return page['items'].map(asRecord);
}

function meta(data: unknown): Record<string, unknown> {
  return asRecord(asRecord(data)['meta']);
}

function str(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  if (typeof value !== 'string') {
    throw new Error(`expected a string at "${key}", received ${describeValue(value)}`);
  }
  return value;
}

function num(source: Record<string, unknown>, key: string): number {
  const value = source[key];
  if (typeof value !== 'number') {
    throw new Error(`expected a number at "${key}", received ${describeValue(value)}`);
  }
  return value;
}

interface Actor {
  email: string;
  userId: string;
  token: string;
  name: string;
}

interface Tenant {
  companyId: string;
  admin: Actor;
  manager: Actor;
  staff: Actor;
  categoryId: string;
  brandId: string;
  productId: string;
  variantId: string;
}

let keyCounter = 0;
function newKey(label = 'k'): string {
  keyCounter += 1;
  return `${label}-audit-key-${String(keyCounter).padStart(6, '0')}`;
}

describe('Audit trail (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let auditModel: Model<AuditLogDocument>;

  beforeAll(async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppModule } = require('@/app.module') as typeof import('@/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1', { exclude: [] });
    await app.init();

    server = app.getHttpServer() as Server;
    connection = app.get<Connection>(getConnectionToken());
    userModel = app.get(getModelToken(User.name));
    auditModel = app.get(getModelToken(AuditLog.name));

    await Promise.all([auditModel.syncIndexes(), userModel.syncIndexes()]);
  }, 180_000);

  afterAll(async () => {
    // Generous, because the query-plan tests leave tens of thousands of
    // documents behind and dropping them is not instant.
    await dropTestDatabase(connection);
    await app.close();
  }, 120_000);

  beforeEach(async () => {
    await Promise.all([
      auditModel.deleteMany({}).exec(),
      connection.collection('inventory_movements').deleteMany({}),
      connection.collection('inventory').deleteMany({}),
      connection.collection('purchase_receipts').deleteMany({}),
      connection.collection('purchase_orders').deleteMany({}),
      connection.collection('sales').deleteMany({}),
      connection.collection('suppliers').deleteMany({}),
      connection.collection('customers').deleteMany({}),
      connection.collection('notifications').deleteMany({}),
      connection.collection('product_variants').deleteMany({}),
      connection.collection('products').deleteMany({}),
      connection.collection('categories').deleteMany({}),
      connection.collection('brands').deleteMany({}),
      connection.collection('company_memberships').deleteMany({}),
      connection.collection('companies').deleteMany({}),
      connection.collection('sequences').deleteMany({}),
      userModel.deleteMany({}).exec(),
    ]);
  });

  /* ======================================================================== */
  /* Fixtures                                                                 */
  /* ======================================================================== */

  let emailCounter = 0;

  async function registerActor(label: string): Promise<Actor> {
    emailCounter += 1;
    const email = `${label}.${String(emailCounter)}@audit.test`;
    const name = `Audit ${label}`;
    const response = await request(server)
      .post(ROUTES.register)
      .send({ name, email, password: PASSWORD });

    expect(response.status).toBe(201);
    const data = asRecord(successData(response.body));
    return { email, name, userId: str(asRecord(data['user']), 'id'), token: str(data, 'accessToken') };
  }

  function authed(
    method: 'get' | 'post' | 'patch' | 'delete' | 'put',
    path: string,
    actor: Actor,
    companyId?: string,
  ) {
    const call = request(server)[method](path).set('Authorization', `Bearer ${actor.token}`);
    return companyId === undefined ? call : call.set(COMPANY_HEADER, companyId);
  }

  /** A company with three roles and one product, built through the real API. */
  async function createTenant(prefix: string): Promise<Tenant> {
    const root = await registerActor(`${prefix}-root`);
    await userModel
      .updateOne({ _id: root.userId }, { $set: { globalRole: GlobalRole.SUPER_ADMIN } })
      .exec();

    const admin = await registerActor(`${prefix}-admin`);
    const manager = await registerActor(`${prefix}-manager`);
    const staff = await registerActor(`${prefix}-staff`);

    emailCounter += 1;
    const created = await authed('post', ROUTES.companies, root).send({
      name: `Audit ${prefix} ${String(emailCounter)}`,
      adminEmail: admin.email,
    });
    expect(created.status).toBe(201);
    const companyId = str(asRecord(asRecord(successData(created.body))['company']), 'id');

    for (const [actor, role] of [
      [manager, CompanyRole.MANAGER],
      [staff, CompanyRole.STAFF],
    ] as const) {
      const added = await authed('post', `${ROUTES.companies}/${companyId}/members`, admin).send({
        email: actor.email,
        role,
      });
      expect(added.status).toBe(201);
    }

    const category = await authed('post', ROUTES.categories, admin, companyId).send({
      name: `Shoes ${prefix}`,
    });
    const brand = await authed('post', ROUTES.brands, admin, companyId).send({
      name: `Nike ${prefix}`,
    });

    const product = await authed('post', ROUTES.products, admin, companyId).send({
      articleNo: `AUD-${prefix.toUpperCase()}-1`,
      articleName: `${prefix} Air Max`,
      category: str(asRecord(successData(category.body)), 'id'),
      brand: str(asRecord(successData(brand.body)), 'id'),
      basePurchasePricePaise: 300000,
      baseSellingPricePaise: 499900,
      unit: 'PAIR',
      variants: [{ size: '9', color: 'Black' }],
    });
    expect(product.status).toBe(201);

    const detail = asRecord(successData(product.body));
    const variants = detail['variants'];
    if (!Array.isArray(variants) || variants.length === 0) throw new Error('no variant');

    return {
      companyId,
      admin,
      manager,
      staff,
      categoryId: str(asRecord(successData(category.body)), 'id'),
      brandId: str(asRecord(successData(brand.body)), 'id'),
      productId: str(detail, 'id'),
      variantId: str(asRecord(variants[0]), 'id'),
    };
  }

  /** Every audit record for a company, oldest first, read from the database. */
  async function records(tenant: Tenant): Promise<AuditLogDocument[]> {
    return auditModel
      .find({ company: new Types.ObjectId(tenant.companyId) })
      .sort({ createdAt: 1, _id: 1 })
      .exec();
  }

  async function actionsFor(tenant: Tenant): Promise<AuditAction[]> {
    return (await records(tenant)).map((record) => record.action);
  }

  async function recordsFor(tenant: Tenant, action: AuditAction): Promise<AuditLogDocument[]> {
    return (await records(tenant)).filter((record) => record.action === action);
  }

  /**
   * The MOST RECENT record of an action.
   *
   * Not the only one: `createTenant` builds a company, a category, a brand and
   * a product through the real API, so several of these actions already exist
   * before a test does anything. Asserting uniqueness here would be asserting
   * something about the fixture rather than about the behaviour under test —
   * the tests that care about counts use `recordsFor` and say so.
   */
  async function recordFor(tenant: Tenant, action: AuditAction): Promise<AuditLogDocument> {
    const found = await recordsFor(tenant, action);
    if (found.length === 0) throw new Error(`no ${action} record`);
    return found[found.length - 1]!;
  }

  async function stockIn(tenant: Tenant, quantity: number, location = 'SHOP'): Promise<void> {
    const response = await authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
      variant: tenant.variantId,
      location,
      quantity,
      idempotencyKey: newKey('in'),
    });
    expect(response.status).toBe(200);
  }

  /* ======================================================================== */
  /* The model                                                                */
  /* ======================================================================== */

  describe('what a record contains', () => {
    it('carries who, what, when, where and which request', async () => {
      const tenant = await createTenant('shape');

      const response = await authed('post', ROUTES.categories, tenant.manager, tenant.companyId)
        .set('X-Request-Id', 'audit-shape-0001')
        .send({ name: 'Sandals' });
      expect(response.status).toBe(201);

      const record = await recordFor(tenant, AuditAction.CATEGORY_CREATED);

      expect(record.company.toString()).toBe(tenant.companyId);
      expect(record.actorType).toBe(AuditActorType.USER);
      expect(record.actor?.toString()).toBe(tenant.manager.userId);
      expect(record.actorName).toBe(tenant.manager.name);
      expect(record.actorRole).toBe(CompanyRole.MANAGER);
      expect(record.targetType).toBe(AuditTargetType.CATEGORY);
      expect(record.targetId).not.toBeNull();
      expect(record.summary).toContain('Sandals');
      expect(record.createdAt).toBeInstanceOf(Date);

      /*
       * The SAME id the response echoed and the API logs carry. This is the
       * whole value of recording it: an investigator reads it off the audit
       * screen and greps for it. A second, audit-only id would correlate with
       * nothing.
       */
      expect(record.requestId).toBe('audit-shape-0001');
      expect(response.headers['x-request-id']).toBe('audit-shape-0001');
    });

    it('snapshots the actor name so a later rename cannot rewrite history', async () => {
      const tenant = await createTenant('snap');

      await authed('post', ROUTES.brands, tenant.manager, tenant.companyId).send({ name: 'Puma' });

      // The account changes name afterwards — a marriage, a correction, an
      // anonymisation. What the trail says about the past must not move.
      await userModel
        .updateOne({ _id: tenant.manager.userId }, { $set: { name: 'Someone Else' } })
        .exec();

      const record = await recordFor(tenant, AuditAction.BRAND_CREATED);
      expect(record.actorName).toBe(tenant.manager.name);
      expect(record.actorName).not.toBe('Someone Else');
    });

    it('snapshots the role held at the time, not the role held now', async () => {
      const tenant = await createTenant('role');

      // Acting as a MANAGER...
      await authed('post', ROUTES.brands, tenant.manager, tenant.companyId).send({ name: 'Asics' });

      const membership = await connection
        .collection('company_memberships')
        .findOne({ user: new Types.ObjectId(tenant.manager.userId) });

      // ...and demoted afterwards.
      await authed(
        'patch',
        `${ROUTES.companies}/${tenant.companyId}/members/${String(membership?._id)}`,
        tenant.admin,
      ).send({ role: CompanyRole.STAFF });

      const record = await recordFor(tenant, AuditAction.BRAND_CREATED);
      expect(record.actorRole).toBe(CompanyRole.MANAGER);
    });

    it('records the actual actor even when they are a SUPER_ADMIN', async () => {
      /*
       * Section 6. A platform operator acting inside a company is recorded by
       * NAME, exactly like anybody else — the whole point of an audit trail is
       * that privileged access is the access most worth recording.
       *
       * `actorRole` is absent rather than guessed: they hold no membership
       * here, and absent is a fact about their standing.
       */
      const tenant = await createTenant('super');
      const root = await registerActor('super-root2');
      await userModel
        .updateOne({ _id: root.userId }, { $set: { globalRole: GlobalRole.SUPER_ADMIN } })
        .exec();

      const membership = await connection
        .collection('company_memberships')
        .findOne({ user: new Types.ObjectId(tenant.staff.userId) });

      const response = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.companyId}/members/${String(membership?._id)}`,
        root,
      ).send({ role: CompanyRole.MANAGER });
      expect(response.status).toBe(200);

      const record = await recordFor(tenant, AuditAction.MEMBER_ROLE_CHANGED);
      expect(record.actor?.toString()).toBe(root.userId);
      expect(record.actorName).toBe(root.name);
      expect(record.actorRole).toBeUndefined();
    });

    it('keeps a summary bounded when it is built from a long name', async () => {
      /*
       * The catalog DTO already caps a brand name, so this cannot produce an
       * oversized summary through the API — which is the point: the bound holds
       * at both layers. The unbounded case is covered directly in
       * `audit-logic.spec.ts` (`auditText` truncates with an ellipsis) and the
       * schema's own refusal is asserted below.
       */
      const tenant = await createTenant('long');

      const response = await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({
        name: 'A'.repeat(60),
      });
      expect(response.status).toBe(201);

      const record = await recordFor(tenant, AuditAction.BRAND_CREATED);
      expect(record.summary.length).toBeLessThanOrEqual(240);
      expect(record.summary).toContain('AAAA');
    });

    it('refuses to store a record without a company', async () => {
      // The invariant every query in this module depends on. Enforced by the
      // schema, not by convention.
      await expect(
        auditModel.create({
          actorType: AuditActorType.SYSTEM,
          actor: null,
          action: AuditAction.COMPANY_CREATED,
          targetType: AuditTargetType.COMPANY,
          summary: 'orphan',
        }),
      ).rejects.toThrow();
    });

    it('refuses a summary past the schema cap', async () => {
      await expect(
        auditModel.create({
          company: new Types.ObjectId(),
          actorType: AuditActorType.SYSTEM,
          actor: null,
          action: AuditAction.COMPANY_CREATED,
          targetType: AuditTargetType.COMPANY,
          summary: 'x'.repeat(500),
        }),
      ).rejects.toThrow();
    });

    it('accepts a system event with no actor', async () => {
      // Nothing in the request path writes one; the seed scripts do. The shape
      // has to be expressible, and "nobody did this" has to be distinguishable
      // from "we lost track of who did".
      const created = await auditModel.create({
        company: new Types.ObjectId(),
        actorType: AuditActorType.SYSTEM,
        actor: null,
        action: AuditAction.PRODUCT_CREATED,
        targetType: AuditTargetType.PRODUCT,
        summary: 'Seeded a product',
      });

      expect(created.actorType).toBe(AuditActorType.SYSTEM);
      expect(created.actor).toBeNull();
      expect(created.actorName).toBeUndefined();
    });
  });

  /* ======================================================================== */
  /* Immutability                                                             */
  /* ======================================================================== */

  describe('the trail cannot be rewritten', () => {
    it('offers no route to edit or delete a record', async () => {
      const tenant = await createTenant('immut');
      await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({ name: 'Reebok' });
      const record = await recordFor(tenant, AuditAction.BRAND_CREATED);
      const path = `${ROUTES.audit}/${record._id.toString()}`;

      // Every verb an attacker would try, including the ones a REST client
      // offers by default.
      for (const method of ['patch', 'put', 'delete', 'post'] as const) {
        const response = await authed(method, path, tenant.admin, tenant.companyId).send({
          summary: 'Nothing happened here',
        });
        expect(response.status).toBe(404);
      }

      // And the collection route, in case a bulk operation was imagined.
      for (const method of ['patch', 'put', 'delete'] as const) {
        const response = await authed(method, ROUTES.audit, tenant.admin, tenant.companyId).send({});
        expect(response.status).toBe(404);
      }

      const after = await auditModel.findById(record._id).exec();
      expect(after?.summary).toBe(record.summary);
    });

    it('refuses an update at the model layer too', async () => {
      // Below the API, so a future service method that tried to rewrite history
      // fails on its first test run rather than succeeding quietly.
      const tenant = await createTenant('immut2');
      await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({ name: 'Fila' });
      const record = await recordFor(tenant, AuditAction.BRAND_CREATED);

      await expect(
        auditModel.updateOne({ _id: record._id }, { $set: { summary: 'rewritten' } }).exec(),
      ).rejects.toThrow(/append-only/i);

      const after = await auditModel.findById(record._id).exec();
      expect(after?.summary).toBe(record.summary);
    });

    it('has no updatedAt to advertise an operation that must not exist', async () => {
      const tenant = await createTenant('immut3');
      await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({ name: 'Vans' });
      const record = await recordFor(tenant, AuditAction.BRAND_CREATED);

      expect((record as unknown as Record<string, unknown>)['updatedAt']).toBeUndefined();
    });
  });

  /* ======================================================================== */
  /* Authorisation                                                            */
  /* ======================================================================== */

  describe('who may read the trail', () => {
    it('lets an ADMIN read it', async () => {
      const tenant = await createTenant('authadmin');
      const response = await authed('get', ROUTES.audit, tenant.admin, tenant.companyId);
      expect(response.status).toBe(200);
    });

    it('lets a MANAGER read it', async () => {
      // Section 43: a manager answers for the shift, so the question "who
      // corrected that count" should not have to go to an administrator.
      const tenant = await createTenant('authmgr');
      const response = await authed('get', ROUTES.audit, tenant.manager, tenant.companyId);
      expect(response.status).toBe(200);
    });

    it('refuses STAFF', async () => {
      const tenant = await createTenant('authstaff');

      const list = await authed('get', ROUTES.audit, tenant.staff, tenant.companyId);
      expect(list.status).toBe(403);
      expect(errorCode(list.body)).toBe('PERMISSION_DENIED');

      await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({ name: 'Crocs' });
      const record = await recordFor(tenant, AuditAction.BRAND_CREATED);

      // The detail route too. A permission enforced on the list and forgotten
      // on the item is the most common way this kind of thing leaks.
      const detail = await authed(
        'get',
        `${ROUTES.audit}/${record._id.toString()}`,
        tenant.staff,
        tenant.companyId,
      );
      expect(detail.status).toBe(403);
    });

    it('refuses a request with no company context', async () => {
      const tenant = await createTenant('authnoctx');
      const response = await authed('get', ROUTES.audit, tenant.admin);
      expect(response.status).toBe(403);
    });

    it('refuses a SUPER_ADMIN who holds no membership', async () => {
      /*
       * Section 43's "no global audit bypass", tested rather than asserted.
       *
       * A platform operator can reach a company's context — that is what
       * SUPER_ADMIN_COMPANY_PERMISSIONS is for — and still cannot read its
       * audit trail, because `audit:read` is not in that set. Reading the
       * record of what a tenant's people did, without anyone in that tenant
       * being able to see that you can, is exactly the unaccountable access an
       * audit system exists to prevent.
       */
      const tenant = await createTenant('authsuper');
      const root = await registerActor('authsuper-root2');
      await userModel
        .updateOne({ _id: root.userId }, { $set: { globalRole: GlobalRole.SUPER_ADMIN } })
        .exec();

      const response = await authed('get', ROUTES.audit, root, tenant.companyId);
      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe('PERMISSION_DENIED');
    });

    it('refuses an unauthenticated request', async () => {
      const tenant = await createTenant('authanon');
      const response = await request(server)
        .get(ROUTES.audit)
        .set(COMPANY_HEADER, tenant.companyId);
      expect(response.status).toBe(401);
    });
  });

  /* ======================================================================== */
  /* Tenant isolation                                                         */
  /* ======================================================================== */

  describe('one company cannot see another', () => {
    it('returns only its own records, on every filter', async () => {
      const alpha = await createTenant('isoa');
      const beta = await createTenant('isob');

      await authed('post', ROUTES.brands, alpha.admin, alpha.companyId).send({ name: 'AlphaOnly' });
      await authed('post', ROUTES.brands, beta.admin, beta.companyId).send({ name: 'BetaOnly' });

      const paths = [
        ROUTES.audit,
        `${ROUTES.audit}?action=${AuditAction.BRAND_CREATED}`,
        `${ROUTES.audit}?targetType=${AuditTargetType.BRAND}`,
        `${ROUTES.audit}?actor=${beta.admin.userId}`,
        `${ROUTES.audit}?search=BetaOnly`,
        `${ROUTES.audit}?from=2000-01-01T00:00:00.000Z`,
      ];

      for (const path of paths) {
        const response = await authed('get', path, alpha.admin, alpha.companyId);
        expect(response.status).toBe(200);

        for (const row of items(successData(response.body))) {
          expect(str(row, 'summary')).not.toContain('BetaOnly');
        }
      }

      // An actor filter naming the OTHER company's administrator returns
      // nothing rather than their records: the company clause is applied
      // first, and the actor is only ever a narrowing within it.
      const byForeignActor = await authed(
        'get',
        `${ROUTES.audit}?actor=${beta.admin.userId}`,
        alpha.admin,
        alpha.companyId,
      );
      expect(items(successData(byForeignActor.body))).toHaveLength(0);
    });

    it('answers 404 for another company record by id', async () => {
      const alpha = await createTenant('isoc');
      const beta = await createTenant('isod');

      await authed('post', ROUTES.brands, beta.admin, beta.companyId).send({ name: 'BetaBrand' });
      const betaRecord = await recordFor(beta, AuditAction.BRAND_CREATED);

      const response = await authed(
        'get',
        `${ROUTES.audit}/${betaRecord._id.toString()}`,
        alpha.admin,
        alpha.companyId,
      );

      /*
       * 404, not 403. A 403 would confirm the id exists somewhere, which is a
       * small disclosure an audit endpoint should not make — an attacker
       * enumerating ids would learn which are real.
       */
      expect(response.status).toBe(404);
    });

    it('ignores a forged company header the caller does not belong to', async () => {
      const alpha = await createTenant('isoe');
      const beta = await createTenant('isof');

      const response = await authed('get', ROUTES.audit, alpha.admin, beta.companyId);
      expect(response.status).toBe(403);
    });

    it('refuses a company named in the query string outright', async () => {
      /*
       * There is no `company` parameter on `AuditQueryDto`, and the global
       * pipe runs with `forbidNonWhitelisted` — so a caller who tries to name a
       * company gets a 400 rather than having it quietly ignored.
       *
       * Refusing is the better of the two: an ignored parameter looks like it
       * worked, and the next person to read the code assumes it did something.
       * The scope still comes from the verified context either way.
       */
      const alpha = await createTenant('isog');
      const beta = await createTenant('isoh');
      await authed('post', ROUTES.brands, beta.admin, beta.companyId).send({ name: 'BetaSecret' });

      const forged = await authed(
        'get',
        `${ROUTES.audit}?company=${beta.companyId}`,
        alpha.admin,
        alpha.companyId,
      );
      expect(forged.status).toBe(400);

      // And the ordinary request still answers with alpha's records only.
      const response = await authed('get', ROUTES.audit, alpha.admin, alpha.companyId);
      expect(response.status).toBe(200);
      for (const row of items(successData(response.body))) {
        expect(str(row, 'summary')).not.toContain('BetaSecret');
      }
    });
  });

  /* ======================================================================== */
  /* Business events                                                          */
  /* ======================================================================== */

  describe('business events are recorded when — and only when — they succeed', () => {
    it('records the catalog lifecycle', async () => {
      const tenant = await createTenant('cat');
      const before = (await records(tenant)).length;

      const category = await authed('post', ROUTES.categories, tenant.admin, tenant.companyId).send({
        name: 'Boots',
      });
      const categoryId = str(asRecord(successData(category.body)), 'id');

      await authed(
        'patch',
        `${ROUTES.categories}/${categoryId}`,
        tenant.admin,
        tenant.companyId,
      ).send({ name: 'Winter Boots' });

      await authed(
        'patch',
        `${ROUTES.categories}/${categoryId}/status`,
        tenant.admin,
        tenant.companyId,
      ).send({ isActive: false });

      await authed(
        'patch',
        `${ROUTES.categories}/${categoryId}/status`,
        tenant.admin,
        tenant.companyId,
      ).send({ isActive: true });

      const after = (await records(tenant)).slice(before).map((record) => record.action);
      expect(after).toEqual([
        AuditAction.CATEGORY_CREATED,
        AuditAction.CATEGORY_UPDATED,
        AuditAction.CATEGORY_DEACTIVATED,
        AuditAction.CATEGORY_REACTIVATED,
      ]);
    });

    it('records a product change by FIELD NAME and never by value', async () => {
      const tenant = await createTenant('prod');

      await authed(
        'patch',
        `${ROUTES.products}/${tenant.productId}`,
        tenant.admin,
        tenant.companyId,
      ).send({ baseSellingPricePaise: 599900, description: 'Updated' });

      const record = await recordFor(tenant, AuditAction.PRODUCT_UPDATED);
      const changed = record.metadata?.['changed'];

      expect(changed).toEqual(expect.arrayContaining(['baseSellingPricePaise', 'description']));
      // Section 12: the old price is not here, and neither is the new one.
      expect(JSON.stringify(record.metadata)).not.toContain('599900');
    });

    it('records nothing when a form resends what is already stored', async () => {
      const tenant = await createTenant('noop');
      const before = (await actionsFor(tenant)).length;

      const response = await authed(
        'patch',
        `${ROUTES.products}/${tenant.productId}`,
        tenant.admin,
        tenant.companyId,
      ).send({ articleName: 'noop Air Max' });

      expect(response.status).toBe(200);
      expect((await actionsFor(tenant)).length).toBe(before);
    });

    it('records the inventory operations, one per operation', async () => {
      const tenant = await createTenant('inv');
      const before = (await records(tenant)).length;

      await stockIn(tenant, 20);
      await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: 'SHOP',
        quantity: 5,
        idempotencyKey: newKey('out'),
      });
      await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: 'SHOP',
        toLocation: 'GODOWN',
        quantity: 5,
        idempotencyKey: newKey('xfer'),
      });
      await authed('post', ROUTES.adjustments, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        location: 'SHOP',
        physicalQuantity: 9,
        reason: 'Cycle count',
        idempotencyKey: newKey('adj'),
      });
      await authed('post', ROUTES.returns, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        location: 'SHOP',
        quantity: 2,
        idempotencyKey: newKey('ret'),
      });

      const after = (await records(tenant)).slice(before).map((record) => record.action);
      expect(after).toEqual([
        AuditAction.INVENTORY_STOCK_IN,
        AuditAction.INVENTORY_STOCK_OUT,
        // ONE record for a transfer, though the ledger holds two movements —
        // one person moved stock once.
        AuditAction.INVENTORY_TRANSFER,
        AuditAction.INVENTORY_ADJUSTMENT,
        AuditAction.INVENTORY_RETURN,
      ]);
    });

    it('records an adjustment that changed nothing', async () => {
      // "Counted, and it matched" is evidence the shelf was checked. A trail
      // that only showed corrections could not tell a verified count from one
      // nobody performed.
      const tenant = await createTenant('adjzero');
      await stockIn(tenant, 12);

      await authed('post', ROUTES.adjustments, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        location: 'SHOP',
        physicalQuantity: 12,
        reason: 'Cycle count',
        idempotencyKey: newKey('adj0'),
      });

      const record = await recordFor(tenant, AuditAction.INVENTORY_ADJUSTMENT);
      expect(record.metadata?.['delta']).toBe(0);
      expect(record.metadata?.['quantityBefore']).toBe(12);
      expect(record.metadata?.['quantityAfter']).toBe(12);
    });

    it('records who set a reorder policy', async () => {
      const tenant = await createTenant('reorder');
      await stockIn(tenant, 30);

      const position = await connection
        .collection('inventory')
        .findOne({ company: new Types.ObjectId(tenant.companyId) });

      const response = await authed(
        'patch',
        `${ROUTES.inventory}/${String(position?._id)}/reorder-settings`,
        tenant.manager,
        tenant.companyId,
      ).send({ reorderPoint: 10, reorderTarget: 40 });
      expect(response.status).toBe(200);

      const record = await recordFor(tenant, AuditAction.INVENTORY_REORDER_SETTINGS_UPDATED);
      expect(record.actor?.toString()).toBe(tenant.manager.userId);
      expect(record.metadata?.['reorderPoint']).toBe(10);
      expect(record.metadata?.['reorderTarget']).toBe(40);

      /*
       * ABSENT, not null. `sanitiseMetadata` drops null values rather than
       * storing them, so "there was no previous reorder point" is expressed by
       * the key not being there.
       *
       * That is a deliberate trade and it costs something: a detail screen
       * cannot distinguish "previously none" from "we did not record it". The
       * alternative — storing nulls — would put a key on every record for every
       * fact that did not apply, which is how metadata stops being a few useful
       * values. See `docs/audit.md`.
       */
      expect(record.metadata?.['previousReorderPoint']).toBeUndefined();
    });

    it('records the purchasing lifecycle, with one record for a delivery', async () => {
      const tenant = await createTenant('po');

      const supplier = await authed('post', ROUTES.suppliers, tenant.admin, tenant.companyId).send({
        name: 'Acme Supplies',
        phone: '+91 90000 00000',
        email: 'sales@acme.test',
      });
      expect(supplier.status).toBe(201);
      const supplierId = str(asRecord(successData(supplier.body)), 'id');

      const order = await authed('post', ROUTES.purchases, tenant.manager, tenant.companyId).send({
        supplier: supplierId,
        items: [{ variant: tenant.variantId, orderedQuantity: 10, unitPurchasePricePaise: 300000 }],
      });
      expect(order.status).toBe(201);
      const orderId = str(asRecord(successData(order.body)), 'id');
      const orderItems = asRecord(successData(order.body))['items'];
      const itemId = str(asRecord((orderItems as unknown[])[0]), 'id');

      await authed(
        'post',
        `${ROUTES.purchases}/${orderId}/submit`,
        tenant.manager,
        tenant.companyId,
      ).send({});

      const receipt = await authed(
        'post',
        `${ROUTES.purchases}/${orderId}/receive`,
        tenant.manager,
        tenant.companyId,
      ).send({
        location: 'GODOWN',
        lines: [{ purchaseOrderItem: itemId, quantity: 10 }],
        idempotencyKey: newKey('recv'),
      });
      expect(receipt.status).toBe(200);

      const actions = await actionsFor(tenant);
      expect(actions).toContain(AuditAction.SUPPLIER_CREATED);
      expect(actions).toContain(AuditAction.PURCHASE_CREATED);
      expect(actions).toContain(AuditAction.PURCHASE_SUBMITTED);
      expect(actions).toContain(AuditAction.PURCHASE_RECEIVED);

      /*
       * ONE record for the delivery, not one per line and not one per stock
       * movement. The stock DID move — the ledger holds a PURCHASE movement —
       * but the business event was "a delivery was received", and recording it
       * as five events would describe the implementation instead.
       */
      expect(actions.filter((action) => action === AuditAction.PURCHASE_RECEIVED)).toHaveLength(1);
      expect(actions).not.toContain(AuditAction.INVENTORY_STOCK_IN);

      const received = await recordFor(tenant, AuditAction.PURCHASE_RECEIVED);
      expect(received.metadata?.['totalQuantity']).toBe(10);
      expect(received.metadata?.['orderStatus']).toBe('RECEIVED');
      expect(received.targetId?.toString()).toBe(orderId);
    });

    it("does not copy a supplier's contact details into the trail", async () => {
      const tenant = await createTenant('supplierpii');

      const supplier = await authed('post', ROUTES.suppliers, tenant.admin, tenant.companyId).send({
        name: 'Contactful Ltd',
        contactPerson: 'Ravi Kumar',
        phone: '+91 98765 43210',
        email: 'ravi@contactful.test',
        address: '14 Long Road, Rajkot',
      });
      expect(supplier.status).toBe(201);

      const record = await recordFor(tenant, AuditAction.SUPPLIER_CREATED);
      const serialised = JSON.stringify(record.toObject());

      expect(serialised).toContain('Contactful Ltd');
      for (const detail of ['98765', 'ravi@contactful.test', 'Long Road', 'Ravi Kumar']) {
        expect(serialised).not.toContain(detail);
      }
    });

    it('records the sales lifecycle, with one record for a fulfilment', async () => {
      const tenant = await createTenant('sale');
      await stockIn(tenant, 20);

      const customer = await authed('post', ROUTES.customers, tenant.staff, tenant.companyId).send({
        name: 'Meera Shah',
        phone: '+91 91234 56789',
      });
      expect(customer.status).toBe(201);
      const customerId = str(asRecord(successData(customer.body)), 'id');

      const sale = await authed('post', ROUTES.sales, tenant.staff, tenant.companyId).send({
        customer: customerId,
        items: [{ variant: tenant.variantId, quantity: 3, unitSellingPricePaise: 499900 }],
      });
      expect(sale.status).toBe(201);
      const saleId = str(asRecord(successData(sale.body)), 'id');

      await authed('post', `${ROUTES.sales}/${saleId}/confirm`, tenant.staff, tenant.companyId).send(
        {},
      );
      const fulfilled = await authed(
        'post',
        `${ROUTES.sales}/${saleId}/fulfill`,
        tenant.staff,
        tenant.companyId,
      ).send({ location: 'SHOP', idempotencyKey: newKey('ful') });
      expect(fulfilled.status).toBe(200);

      await authed('post', `${ROUTES.sales}/${saleId}/return`, tenant.manager, tenant.companyId).send(
        { location: 'SHOP', idempotencyKey: newKey('retn') },
      );

      const actions = await actionsFor(tenant);
      expect(actions).toContain(AuditAction.CUSTOMER_CREATED);
      expect(actions).toContain(AuditAction.SALE_CREATED);
      expect(actions).toContain(AuditAction.SALE_CONFIRMED);
      expect(actions).toContain(AuditAction.SALE_FULFILLED);
      expect(actions).toContain(AuditAction.SALE_RETURNED);

      // The stock moved, and the ledger says so. The audit trail describes the
      // sale, once.
      expect(actions.filter((a) => a === AuditAction.SALE_FULFILLED)).toHaveLength(1);
      expect(actions).not.toContain(AuditAction.INVENTORY_STOCK_OUT);

      const record = await recordFor(tenant, AuditAction.SALE_FULFILLED);
      expect(record.metadata?.['unitCount']).toBe(3);
      expect(record.metadata?.['location']).toBe('SHOP');
      // The customer is an ID, never a name or a phone number.
      expect(record.metadata?.['customerId']).toBe(customerId);
      expect(JSON.stringify(record.metadata)).not.toContain('91234');
    });

    it('records a membership change with the role read from the server', async () => {
      const tenant = await createTenant('member');
      const membership = await connection
        .collection('company_memberships')
        .findOne({ user: new Types.ObjectId(tenant.staff.userId) });

      /*
       * Section 22: a client CANNOT supply the previous role. There is no such
       * field on the DTO, and the global pipe runs with `forbidNonWhitelisted`
       * — so an attempt is refused outright rather than silently ignored.
       *
       * The attack it forecloses is not hypothetical: a caller who could name
       * the old role could write "STAFF -> MANAGER" over what was really
       * "ADMIN -> MANAGER", making a demotion of themselves read as a promotion
       * of somebody else.
       */
      const forged = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.companyId}/members/${String(membership?._id)}`,
        tenant.admin,
      ).send({ role: CompanyRole.MANAGER, previousRole: CompanyRole.ADMIN });
      expect(forged.status).toBe(400);

      const response = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.companyId}/members/${String(membership?._id)}`,
        tenant.admin,
      ).send({ role: CompanyRole.MANAGER });
      expect(response.status).toBe(200);

      const record = await recordFor(tenant, AuditAction.MEMBER_ROLE_CHANGED);
      expect(record.metadata?.['previousRole']).toBe(CompanyRole.STAFF);
      expect(record.metadata?.['newRole']).toBe(CompanyRole.MANAGER);
      expect(record.summary).toContain('STAFF');
      expect(record.summary).toContain('MANAGER');
    });

    it('records a removal, naming who was removed', async () => {
      const tenant = await createTenant('remove');
      const membership = await connection
        .collection('company_memberships')
        .findOne({ user: new Types.ObjectId(tenant.staff.userId) });

      await authed(
        'delete',
        `${ROUTES.companies}/${tenant.companyId}/members/${String(membership?._id)}`,
        tenant.admin,
      ).send();

      // The target is gone by the time the record is written, which is why the
      // summary carries the identity and `targetId` is a soft reference.
      const record = await recordFor(tenant, AuditAction.MEMBER_REMOVED);
      expect(record.summary).toContain(tenant.staff.name);
      expect(record.metadata?.['previousRole']).toBe(CompanyRole.STAFF);
    });

    it('records the creation of a company against that company', async () => {
      const tenant = await createTenant('created');
      const record = await recordFor(tenant, AuditAction.COMPANY_CREATED);

      expect(record.company.toString()).toBe(tenant.companyId);
      // The SUPER_ADMIN who created it held no membership in it, so no role is
      // claimed — the initial ADMIN membership belongs to somebody else.
      expect(record.actorRole).toBeUndefined();
      expect(record.actorName).toContain('created-root');
    });
  });

  /* ======================================================================== */
  /* Failure and refusal                                                      */
  /* ======================================================================== */

  describe('a failed operation records nothing', () => {
    it('records no stock-out when there is not enough stock', async () => {
      const tenant = await createTenant('failout');
      await stockIn(tenant, 3);
      const before = (await actionsFor(tenant)).length;

      const response = await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: 'SHOP',
        quantity: 50,
        idempotencyKey: newKey('badout'),
      });
      expect(response.status).toBe(409);

      expect((await actionsFor(tenant)).length).toBe(before);
      expect(await actionsFor(tenant)).not.toContain(AuditAction.INVENTORY_STOCK_OUT);
    });

    it('records no transfer when the source cannot cover it', async () => {
      const tenant = await createTenant('failxfer');
      await stockIn(tenant, 2);

      const response = await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: 'SHOP',
        toLocation: 'GODOWN',
        quantity: 40,
        idempotencyKey: newKey('badxfer'),
      });
      expect(response.status).toBe(409);

      expect(await actionsFor(tenant)).not.toContain(AuditAction.INVENTORY_TRANSFER);
    });

    it('records no adjustment when the counted premise is stale', async () => {
      const tenant = await createTenant('failadj');
      await stockIn(tenant, 10);

      const response = await authed(
        'post',
        ROUTES.adjustments,
        tenant.manager,
        tenant.companyId,
      ).send({
        variant: tenant.variantId,
        location: 'SHOP',
        physicalQuantity: 8,
        expectedQuantity: 99,
        reason: 'Cycle count',
        idempotencyKey: newKey('staleadj'),
      });
      expect(response.status).toBe(409);

      expect(await actionsFor(tenant)).not.toContain(AuditAction.INVENTORY_ADJUSTMENT);
    });

    it('records no fulfilment when a line cannot be issued', async () => {
      const tenant = await createTenant('failful');
      // Two units in stock, three on the sale.
      await stockIn(tenant, 2);

      const sale = await authed('post', ROUTES.sales, tenant.staff, tenant.companyId).send({
        items: [{ variant: tenant.variantId, quantity: 3, unitSellingPricePaise: 499900 }],
      });
      const saleId = str(asRecord(successData(sale.body)), 'id');
      await authed('post', `${ROUTES.sales}/${saleId}/confirm`, tenant.staff, tenant.companyId).send(
        {},
      );

      const response = await authed(
        'post',
        `${ROUTES.sales}/${saleId}/fulfill`,
        tenant.staff,
        tenant.companyId,
      ).send({ location: 'SHOP', idempotencyKey: newKey('badful') });
      expect(response.status).toBe(409);

      expect(await actionsFor(tenant)).not.toContain(AuditAction.SALE_FULFILLED);
    });

    it('records no role change when authorisation fails', async () => {
      /*
       * Section 58. A denied request produced no business event, so there is no
       * business event to record — and recording one would be worse than
       * useless, because a trail where MEMBER_ROLE_CHANGED sometimes means "a
       * role changed" and sometimes means "somebody tried" cannot be read at
       * all.
       */
      const tenant = await createTenant('failauthz');
      const membership = await connection
        .collection('company_memberships')
        .findOne({ user: new Types.ObjectId(tenant.staff.userId) });

      const response = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.companyId}/members/${String(membership?._id)}`,
        tenant.staff,
      ).send({ role: CompanyRole.ADMIN });
      expect(response.status).toBe(403);

      expect(await actionsFor(tenant)).not.toContain(AuditAction.MEMBER_ROLE_CHANGED);
    });

    it('records no product when validation refuses it', async () => {
      const tenant = await createTenant('failval');
      const before = (await actionsFor(tenant)).length;

      const response = await authed('post', ROUTES.products, tenant.admin, tenant.companyId).send({
        articleNo: '',
      });
      expect(response.status).toBe(400);

      expect((await actionsFor(tenant)).length).toBe(before);
    });
  });

  /* ======================================================================== */
  /* Idempotency and concurrency                                              */
  /* ======================================================================== */

  describe('one committed operation produces one record', () => {
    it('does not record a second event for an idempotent replay', async () => {
      const tenant = await createTenant('replay');
      const key = newKey('replay');
      const body = {
        variant: tenant.variantId,
        location: 'SHOP',
        quantity: 7,
        idempotencyKey: key,
      };

      const first = await authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send(body);
      expect(first.status).toBe(200);

      const second = await authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send(body);
      expect(second.status).toBe(200);
      expect(asRecord(successData(second.body))['replayed']).toBe(true);

      const stockIns = (await actionsFor(tenant)).filter(
        (action) => action === AuditAction.INVENTORY_STOCK_IN,
      );
      expect(stockIns).toHaveLength(1);
    });

    it('does not record a second SALE_FULFILLED for a replayed fulfilment', async () => {
      const tenant = await createTenant('replayful');
      await stockIn(tenant, 20);

      const sale = await authed('post', ROUTES.sales, tenant.staff, tenant.companyId).send({
        items: [{ variant: tenant.variantId, quantity: 2, unitSellingPricePaise: 499900 }],
      });
      const saleId = str(asRecord(successData(sale.body)), 'id');
      await authed('post', `${ROUTES.sales}/${saleId}/confirm`, tenant.staff, tenant.companyId).send(
        {},
      );

      const key = newKey('fulreplay');
      const first = await authed(
        'post',
        `${ROUTES.sales}/${saleId}/fulfill`,
        tenant.staff,
        tenant.companyId,
      ).send({ location: 'SHOP', idempotencyKey: key });
      expect(first.status).toBe(200);

      const second = await authed(
        'post',
        `${ROUTES.sales}/${saleId}/fulfill`,
        tenant.staff,
        tenant.companyId,
      ).send({ location: 'SHOP', idempotencyKey: key });
      expect(second.status).toBe(200);
      expect(asRecord(successData(second.body))['replayed']).toBe(true);

      const fulfilled = (await actionsFor(tenant)).filter(
        (action) => action === AuditAction.SALE_FULFILLED,
      );
      expect(fulfilled).toHaveLength(1);
    });

    it('records one event when two identical fulfilments race', async () => {
      const tenant = await createTenant('racesale');
      await stockIn(tenant, 20);

      const sale = await authed('post', ROUTES.sales, tenant.staff, tenant.companyId).send({
        items: [{ variant: tenant.variantId, quantity: 2, unitSellingPricePaise: 499900 }],
      });
      const saleId = str(asRecord(successData(sale.body)), 'id');
      await authed('post', `${ROUTES.sales}/${saleId}/confirm`, tenant.staff, tenant.companyId).send(
        {},
      );

      const body = { location: 'SHOP', idempotencyKey: newKey('race') };
      const [left, right] = await Promise.all([
        authed('post', `${ROUTES.sales}/${saleId}/fulfill`, tenant.staff, tenant.companyId).send(body),
        authed('post', `${ROUTES.sales}/${saleId}/fulfill`, tenant.staff, tenant.companyId).send(body),
      ]);

      expect(left.status).toBe(200);
      expect(right.status).toBe(200);

      // Section 56: one committed fulfilment, one record. The loser became a
      // replay and never entered the transaction body.
      const fulfilled = (await actionsFor(tenant)).filter(
        (action) => action === AuditAction.SALE_FULFILLED,
      );
      expect(fulfilled).toHaveLength(1);
    });

    it('records exactly as many transfers as actually committed', async () => {
      const tenant = await createTenant('racexfer');
      await stockIn(tenant, 10);

      // Two DIFFERENT keys for 7 units each, against 10. One must lose.
      const [left, right] = await Promise.all([
        authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
          variant: tenant.variantId,
          fromLocation: 'SHOP',
          toLocation: 'GODOWN',
          quantity: 7,
          idempotencyKey: newKey('racex1'),
        }),
        authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
          variant: tenant.variantId,
          fromLocation: 'SHOP',
          toLocation: 'GODOWN',
          quantity: 7,
          idempotencyKey: newKey('racex2'),
        }),
      ]);

      const statuses = [left.status, right.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 409]);

      const transfers = (await actionsFor(tenant)).filter(
        (action) => action === AuditAction.INVENTORY_TRANSFER,
      );
      expect(transfers).toHaveLength(1);
    });

    it('records one submit when two race', async () => {
      const tenant = await createTenant('racesubmit');
      const supplier = await authed('post', ROUTES.suppliers, tenant.admin, tenant.companyId).send({
        name: 'Race Supplies',
      });
      const supplierId = str(asRecord(successData(supplier.body)), 'id');

      const order = await authed('post', ROUTES.purchases, tenant.manager, tenant.companyId).send({
        supplier: supplierId,
        items: [{ variant: tenant.variantId, orderedQuantity: 5, unitPurchasePricePaise: 300000 }],
      });
      const orderId = str(asRecord(successData(order.body)), 'id');

      const [left, right] = await Promise.all([
        authed('post', `${ROUTES.purchases}/${orderId}/submit`, tenant.manager, tenant.companyId).send(
          {},
        ),
        authed('post', `${ROUTES.purchases}/${orderId}/submit`, tenant.manager, tenant.companyId).send(
          {},
        ),
      ]);

      const statuses = [left.status, right.status].sort((a, b) => a - b);
      expect(statuses[0]).toBe(200);

      const submitted = (await actionsFor(tenant)).filter(
        (action) => action === AuditAction.PURCHASE_SUBMITTED,
      );
      expect(submitted).toHaveLength(1);
    });
  });

  /* ======================================================================== */
  /* Filtering, search and pagination                                         */
  /* ======================================================================== */

  describe('reading the trail', () => {
    /** Seeds `count` records directly, with ties on `createdAt`. */
    async function seedRecords(
      tenant: Tenant,
      count: number,
      overrides: Partial<Record<string, unknown>> = {},
    ): Promise<void> {
      const company = new Types.ObjectId(tenant.companyId);
      const base = Date.now();
      const documents = [];

      for (let index = 0; index < count; index += 1) {
        documents.push({
          company,
          actorType: AuditActorType.USER,
          actor: new Types.ObjectId(tenant.admin.userId),
          actorName: tenant.admin.name,
          actorRole: CompanyRole.ADMIN,
          action: AuditAction.PRODUCT_UPDATED,
          targetType: AuditTargetType.PRODUCT,
          targetId: new Types.ObjectId(tenant.productId),
          summary: `Seeded record ${String(index)}`,
          // THREE distinct timestamps across the whole set. Ties are the point:
          // without a tiebreaker in the sort, paging over them shows one row
          // twice and skips another.
          createdAt: new Date(base - (index % 3) * 1_000),
          ...overrides,
        });
      }

      await auditModel.collection.insertMany(documents);
    }

    it('filters by action', async () => {
      const tenant = await createTenant('filteraction');
      await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({ name: 'Filtered' });

      const response = await authed(
        'get',
        `${ROUTES.audit}?action=${AuditAction.BRAND_CREATED}`,
        tenant.admin,
        tenant.companyId,
      );

      const rows = items(successData(response.body));
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(str(row, 'action')).toBe(AuditAction.BRAND_CREATED);
    });

    it('filters by target type, which is broader than an action', async () => {
      const tenant = await createTenant('filtertarget');
      await authed(
        'patch',
        `${ROUTES.products}/${tenant.productId}`,
        tenant.admin,
        tenant.companyId,
      ).send({ articleName: 'Renamed' });

      const response = await authed(
        'get',
        `${ROUTES.audit}?targetType=${AuditTargetType.PRODUCT}`,
        tenant.admin,
        tenant.companyId,
      );

      const rows = items(successData(response.body));
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(str(row, 'targetType')).toBe(AuditTargetType.PRODUCT);
    });

    it('filters by actor', async () => {
      const tenant = await createTenant('filteractor');
      await authed('post', ROUTES.brands, tenant.manager, tenant.companyId).send({ name: 'ByMgr' });
      await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({ name: 'ByAdmin' });

      const response = await authed(
        'get',
        `${ROUTES.audit}?actor=${tenant.manager.userId}`,
        tenant.admin,
        tenant.companyId,
      );

      const rows = items(successData(response.body));
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(str(asRecord(row['actor']), 'id')).toBe(tenant.manager.userId);
      }
    });

    it('filters by date range', async () => {
      const tenant = await createTenant('filterdate');
      await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({ name: 'Today' });

      const future = new Date(Date.now() + 60 * 60 * 1_000).toISOString();
      const empty = await authed(
        'get',
        `${ROUTES.audit}?from=${future}`,
        tenant.admin,
        tenant.companyId,
      );
      expect(items(successData(empty.body))).toHaveLength(0);

      const past = new Date(Date.now() - 60 * 60 * 1_000).toISOString();
      const found = await authed(
        'get',
        `${ROUTES.audit}?from=${past}`,
        tenant.admin,
        tenant.companyId,
      );
      expect(items(successData(found.body)).length).toBeGreaterThan(0);
    });

    it('refuses an inverted date range rather than answering with nothing', async () => {
      // An empty page reads as "nothing happened", which is a different claim
      // and a false one.
      const tenant = await createTenant('filterbaddate');
      const response = await authed(
        'get',
        `${ROUTES.audit}?from=2026-12-01T00:00:00.000Z&to=2026-01-01T00:00:00.000Z`,
        tenant.admin,
        tenant.companyId,
      );

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe('VALIDATION_ERROR');
    });

    it('searches the summary', async () => {
      const tenant = await createTenant('search');
      await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({
        name: 'Distinctive',
      });

      const response = await authed(
        'get',
        `${ROUTES.audit}?search=distinct`,
        tenant.admin,
        tenant.companyId,
      );

      const rows = items(successData(response.body));
      expect(rows.length).toBe(1);
      expect(str(rows[0]!, 'summary')).toContain('Distinctive');
    });

    it('combines filters', async () => {
      const tenant = await createTenant('combo');
      await authed('post', ROUTES.brands, tenant.manager, tenant.companyId).send({ name: 'Combo' });
      await authed('post', ROUTES.categories, tenant.admin, tenant.companyId).send({ name: 'Combo' });

      const response = await authed(
        'get',
        `${ROUTES.audit}?action=${AuditAction.BRAND_CREATED}&actor=${tenant.manager.userId}&search=Combo`,
        tenant.admin,
        tenant.companyId,
      );

      const rows = items(successData(response.body));
      expect(rows).toHaveLength(1);
      expect(str(rows[0]!, 'action')).toBe(AuditAction.BRAND_CREATED);
    });

    it('rejects a filter value outside the vocabulary', async () => {
      const tenant = await createTenant('badfilter');
      const response = await authed(
        'get',
        `${ROUTES.audit}?action=DROP_EVERYTHING`,
        tenant.admin,
        tenant.companyId,
      );
      expect(response.status).toBe(400);
    });

    it('pages without duplicating or skipping, whatever the page size', async () => {
      const tenant = await createTenant('paging');
      const existing = (await records(tenant)).length;
      await seedRecords(tenant, 120);
      const total = existing + 120;

      async function walk(limit: number): Promise<string[]> {
        const ids: string[] = [];
        for (let page = 1; page <= 40; page += 1) {
          const response = await authed(
            'get',
            `${ROUTES.audit}?page=${String(page)}&limit=${String(limit)}`,
            tenant.admin,
            tenant.companyId,
          );
          expect(response.status).toBe(200);
          const rows = items(successData(response.body));
          for (const row of rows) ids.push(str(row, 'id'));
          if (rows.length < limit) break;
        }
        return ids;
      }

      const small = await walk(10);
      const large = await walk(50);

      expect(small).toHaveLength(total);
      expect(new Set(small).size).toBe(total);
      // The page SIZE must not change the sequence. It does the moment the sort
      // is ambiguous, because each page re-sorts the tied block independently.
      expect(small).toEqual(large);
    });

    it('returns the newest first', async () => {
      const tenant = await createTenant('order');
      await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({ name: 'First' });
      await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({ name: 'Second' });

      const response = await authed('get', ROUTES.audit, tenant.admin, tenant.companyId);
      const rows = items(successData(response.body));

      const timestamps = rows.map((row) => Date.parse(str(row, 'createdAt')));
      const sorted = [...timestamps].sort((a, b) => b - a);
      expect(timestamps).toEqual(sorted);
      expect(str(rows[0]!, 'summary')).toContain('Second');
    });

    it('reports a total that matches what paging returns', async () => {
      const tenant = await createTenant('total');
      const existing = (await records(tenant)).length;
      await seedRecords(tenant, 25);

      const response = await authed(
        'get',
        `${ROUTES.audit}?limit=10`,
        tenant.admin,
        tenant.companyId,
      );

      expect(num(meta(successData(response.body)), 'total')).toBe(existing + 25);
      expect(items(successData(response.body))).toHaveLength(10);
    });

    it('returns one record by id', async () => {
      const tenant = await createTenant('detail');
      await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({ name: 'Detail' });
      const record = await recordFor(tenant, AuditAction.BRAND_CREATED);

      const response = await authed(
        'get',
        `${ROUTES.audit}/${record._id.toString()}`,
        tenant.admin,
        tenant.companyId,
      );

      expect(response.status).toBe(200);
      const view = asRecord(successData(response.body));
      expect(str(view, 'id')).toBe(record._id.toString());
      expect(str(view, 'action')).toBe(AuditAction.BRAND_CREATED);
      expect(str(asRecord(view['actor']), 'name')).toBe(tenant.admin.name);
      // The company is NOT echoed — every record on a response is from the
      // company that asked, by construction.
      expect(view['company']).toBeUndefined();
    });

    it('answers 404 for a malformed id, like an unknown one', async () => {
      const tenant = await createTenant('badid');
      const response = await authed('get', `${ROUTES.audit}/not-an-id`, tenant.admin, tenant.companyId);
      expect(response.status).toBe(404);
    });
  });

  /* ======================================================================== */
  /* Query safety                                                             */
  /* ======================================================================== */

  describe('the query surface is not an attack surface', () => {
    const INJECTIONS: [string, string][] = [
      ['operator on action', 'action[$ne]=null'],
      ['operator on actor', 'actor[$ne]=null'],
      ['operator on targetType', 'targetType[$ne]=null'],
      ['operator on search', 'search[$regex]=.*'],
      ['operator on from', 'from[$gt]='],
      ['regex wildcard', 'search=.*'],
      ['unclosed group', 'search=('],
      ['unclosed class', 'search=['],
      ['lone backslash', 'search=%5C'],
      ['anchors', 'search=%5E%24'],
      ['catastrophic backtracking', 'search=(a%2B)%2B%24'],
    ];

    it.each(INJECTIONS)('survives %s', async (_label, query) => {
      const tenant = await createTenant(`inj${_label.replace(/[^a-z]/gi, '').slice(0, 6)}`);
      await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({ name: 'Safe' });

      const response = await authed(
        'get',
        `${ROUTES.audit}?${query}`,
        tenant.admin,
        tenant.companyId,
      );

      /*
       * Either refused as invalid input, or answered as a LITERAL substring
       * search. What must never happen is a metacharacter being honoured as a
       * regex, or an operator reaching the filter.
       *
       * So the assertion is not "no rows" — a summary can legitimately contain
       * a bracket, and `Created product X (AUD-1)` does. It is that every row
       * that came back actually CONTAINS the term as typed. A wildcard honoured
       * as a regex would return rows whose summary does not.
       */
      expect([200, 400]).toContain(response.status);

      if (response.status === 200 && query.startsWith('search=')) {
        const term = decodeURIComponent(query.slice('search='.length));
        for (const row of items(successData(response.body))) {
          expect(str(row, 'summary').toLowerCase()).toContain(term.toLowerCase());
        }
      }
    });

    it('caps the page size', async () => {
      const tenant = await createTenant('limitcap');
      const response = await authed(
        'get',
        `${ROUTES.audit}?limit=1000000`,
        tenant.admin,
        tenant.companyId,
      );
      expect(response.status).toBe(400);
    });

    it('rejects a negative page', async () => {
      const tenant = await createTenant('negpage');
      const response = await authed('get', `${ROUTES.audit}?page=-5`, tenant.admin, tenant.companyId);
      expect(response.status).toBe(400);
    });

    it('rejects a non-numeric page', async () => {
      const tenant = await createTenant('nanpage');
      const response = await authed(
        'get',
        `${ROUTES.audit}?page=drop`,
        tenant.admin,
        tenant.companyId,
      );
      expect(response.status).toBe(400);
    });

    it('caps the search term', async () => {
      const tenant = await createTenant('longsearch');
      const response = await authed(
        'get',
        `${ROUTES.audit}?search=${'x'.repeat(500)}`,
        tenant.admin,
        tenant.companyId,
      );
      expect(response.status).toBe(400);
    });

    it('cannot be told who the actor was', async () => {
      /*
       * Section 3. The actor comes from the authenticated context; there is no
       * field on any DTO through which a client could name somebody else. The
       * whitelisting pipe strips what is sent anyway, and the record names the
       * real caller.
       */
      const tenant = await createTenant('forgeactor');

      // Every name a client might reach for. All four are refused by the
      // whitelisting pipe before any handler runs.
      for (const field of ['actor', 'actorId', 'performedBy', 'createdBy']) {
        const forged = await authed('post', ROUTES.brands, tenant.manager, tenant.companyId).send({
          name: `Forged ${field}`,
          [field]: tenant.admin.userId,
        });
        expect(forged.status).toBe(400);
      }

      // And the ordinary request records the caller, not anybody named in it.
      const response = await authed('post', ROUTES.brands, tenant.manager, tenant.companyId).send({
        name: 'Honest',
      });
      expect(response.status).toBe(201);

      const record = await recordFor(tenant, AuditAction.BRAND_CREATED);
      expect(record.actor?.toString()).toBe(tenant.manager.userId);
      expect(record.actor?.toString()).not.toBe(tenant.admin.userId);
    });

    it('cannot be told which company an event belongs to', async () => {
      const alpha = await createTenant('forgecoa');
      const beta = await createTenant('forgecob');

      await authed('post', ROUTES.brands, alpha.admin, alpha.companyId).send({
        name: 'ForgedCompany',
        company: beta.companyId,
        companyId: beta.companyId,
      });

      const record = await recordFor(alpha, AuditAction.BRAND_CREATED);
      expect(record.company.toString()).toBe(alpha.companyId);
    });

    it('refuses a forged request id and generates its own', async () => {
      /*
       * `resolveRequestId` accepts only `[A-Za-z0-9_-]{8,64}`. A value carrying
       * a newline could forge a log line, and one carrying an escape sequence
       * could rewrite a terminal reading it — so an unacceptable id is replaced
       * rather than sanitised, and the record gets the generated one.
       */
      const tenant = await createTenant('forgereq');

      // A value the HTTP layer will actually transmit, and which the pattern
      // still refuses: spaces and punctuation are not in `[A-Za-z0-9_-]`. A
      // newline cannot be sent at all — Node's header validation rejects it
      // before it reaches the server, which is a second, earlier defence.
      const response = await authed('post', ROUTES.brands, tenant.admin, tenant.companyId)
        .set('X-Request-Id', 'bad id; DROP TABLE audit_logs')
        .send({ name: 'ForgedRequest' });
      expect(response.status).toBe(201);

      const record = await recordFor(tenant, AuditAction.BRAND_CREATED);
      expect(record.requestId).toBeDefined();
      expect(record.requestId).not.toContain('DROP');
      expect(record.requestId).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    });
  });

  /* ======================================================================== */
  /* Secrets                                                                  */
  /* ======================================================================== */

  describe('nothing secret reaches the collection', () => {
    it('holds no credential, token or connection string after a full workflow', async () => {
      /*
       * ============ THE SWEEP ============
       * Section 98 asks for the collection to be scanned. Every audited event
       * is exercised above; this drives a representative slice again and then
       * reads EVERY document as raw BSON, looking for the things that must
       * never be there.
       *
       * The password is the sharpest probe: it was sent to `/auth/register` in
       * this very suite, so if any code path ever spread a request body into
       * metadata, it would be here.
       * ===================================
       */
      const tenant = await createTenant('secrets');
      await stockIn(tenant, 5);
      await authed('post', ROUTES.suppliers, tenant.admin, tenant.companyId).send({
        name: 'Secretive Ltd',
        email: 'a@b.test',
      });
      await authed('post', ROUTES.customers, tenant.staff, tenant.companyId).send({
        name: 'Some Person',
        phone: '+91 90000 11111',
      });

      const all = await auditModel.find({}).lean().exec();
      expect(all.length).toBeGreaterThan(0);
      const serialised = JSON.stringify(all);

      for (const forbidden of [
        PASSWORD,
        'password',
        'passwordHash',
        '$2b$',
        'accessToken',
        'refreshToken',
        'Bearer ',
        'eyJhbGciOi',
        'ExponentPushToken',
        'mongodb://',
        'mongodb+srv://',
        'authorization',
        'JWT_ACCESS_SECRET',
        'test-access-secret',
      ]) {
        expect(serialised).not.toContain(forbidden);
      }

      // And no email addresses, which is the PII rule rather than the secret
      // one — `actorName` is a name, and ids resolve to everything else.
      expect(serialised).not.toContain('@audit.test');
      expect(serialised).not.toContain('a@b.test');
    });

    it('drops a forbidden metadata key even if one were ever passed', async () => {
      // Belt and braces against the write path: `sanitiseMetadata` is unit
      // tested, and this proves the service actually calls it.
      const tenant = await createTenant('secretmeta');
      const service = app.get<import('./audit.service').AuditService>(
        (await import('./audit.service')).AuditService,
      );

      await service.record(
        { id: tenant.companyId, slug: 'x', name: 'x' },
        { id: tenant.admin.userId, name: 'X', email: 'x@x.test', globalRole: GlobalRole.MEMBER, isActive: true },
        {
          action: AuditAction.PRODUCT_UPDATED,
          targetType: AuditTargetType.PRODUCT,
          summary: 'probe',
          metadata: { quantity: 1, password: PASSWORD, refreshToken: 'eyJhbGciOi.aaa.bbb' },
        },
      );

      const record = (await records(tenant)).find((entry) => entry.summary === 'probe');
      expect(record?.metadata).toEqual({ quantity: 1 });
    });
  });

  /* ======================================================================== */
  /* Query plans                                                              */
  /* ======================================================================== */

  describe('every audit query is served by an index', () => {
    /*
     * The same discipline Phase 13 established for the inventory feeds, applied
     * here before the collection is large rather than after.
     *
     * An audit collection grows without bound and is never pruned — section 67
     * — so it is the one collection where a blocking in-memory sort is
     * guaranteed to become an outage rather than merely risking one.
     */
    interface Stage {
      stage: string;
      inputStage?: Stage;
      inputStages?: Stage[];
    }

    function stages(stage: Stage): string[] {
      const children = stage.inputStages ?? (stage.inputStage === undefined ? [] : [stage.inputStage]);
      return [stage.stage, ...children.flatMap(stages)];
    }

    const PAGE_SIZE = 20;

    async function planOf(
      filter: Record<string, unknown>,
    ): Promise<{ chain: string[]; keys: number; docs: number }> {
      const explained = (await auditModel
        .find(filter as never)
        .sort({ createdAt: -1, _id: -1 })
        .limit(PAGE_SIZE)
        .explain('executionStats')) as unknown as {
        executionStats: {
          executionStages: Stage;
          totalKeysExamined: number;
          totalDocsExamined: number;
        };
      };

      return {
        chain: stages(explained.executionStats.executionStages),
        keys: explained.executionStats.totalKeysExamined,
        docs: explained.executionStats.totalDocsExamined,
      };
    }

    /** Enough records that a blocking sort is unmistakable in the key count. */
    async function seedBulk(tenant: Tenant): Promise<void> {
      const company = new Types.ObjectId(tenant.companyId);
      const actors = [
        new Types.ObjectId(tenant.admin.userId),
        new Types.ObjectId(tenant.manager.userId),
      ];
      const actions = [
        AuditAction.PRODUCT_UPDATED,
        AuditAction.SALE_FULFILLED,
        AuditAction.INVENTORY_STOCK_IN,
      ];
      const targets = [
        AuditTargetType.PRODUCT,
        AuditTargetType.SALE,
        AuditTargetType.INVENTORY,
      ];

      const base = Date.now();
      const documents = [];
      for (let index = 0; index < 1_500; index += 1) {
        documents.push({
          company,
          actorType: AuditActorType.USER,
          actor: actors[index % actors.length],
          actorName: 'Seed',
          actorRole: CompanyRole.ADMIN,
          action: actions[index % actions.length],
          targetType: targets[index % targets.length],
          targetId: new Types.ObjectId(),
          summary: `Bulk record ${String(index)}`,
          // Twenty distinct timestamps over 1,500 rows: ties everywhere, which
          // is what makes the `_id` in the index load-bearing.
          createdAt: new Date(base - (index % 20) * 1_000),
        });
      }

      await auditModel.collection.insertMany(documents);
    }

    it.each([
      ['the default feed', {}],
      ['one action', { action: AuditAction.SALE_FULFILLED }],
      ['one actor', { actor: 'ADMIN' }],
      ['one target type', { targetType: AuditTargetType.SALE }],
      ['a date range', { createdAt: { $gte: 'HOUR_AGO' } }],
      ['an action within a date range', {
        action: AuditAction.SALE_FULFILLED,
        createdAt: { $gte: 'HOUR_AGO' },
      }],
    ])('%s needs no blocking sort', async (_label, rawFilter) => {
      const tenant = await createTenant(`plan${_label.replace(/[^a-z]/gi, '').slice(0, 8)}`);
      await seedBulk(tenant);

      // The placeholders are resolved here because the table is static and the
      // ids are not known until the tenant exists.
      const filter: Record<string, unknown> = {
        company: new Types.ObjectId(tenant.companyId),
      };
      for (const [key, value] of Object.entries(rawFilter)) {
        if (value === 'ADMIN') {
          filter[key] = new Types.ObjectId(tenant.admin.userId);
        } else if (isRecord(value) && value['$gte'] === 'HOUR_AGO') {
          filter[key] = { $gte: new Date(Date.now() - 60 * 60 * 1_000) };
        } else {
          filter[key] = value;
        }
      }

      const plan = await planOf(filter);

      expect(plan.chain).not.toContain('SORT');
      expect(plan.chain).not.toContain('COLLSCAN');
      // Twenty rows should cost about twenty keys. A blocking sort reads every
      // match, so this is the assertion that actually bites.
      expect(plan.keys).toBeLessThanOrEqual(2 * PAGE_SIZE);
      expect(plan.docs).toBeLessThanOrEqual(2 * PAGE_SIZE);
    });

    it('never reads another company, whatever the filter', async () => {
      const alpha = await createTenant('planisoa');
      const beta = await createTenant('planisob');
      await seedBulk(alpha);
      await seedBulk(beta);

      const rows = await auditModel
        .find({ company: new Types.ObjectId(alpha.companyId) })
        .sort({ createdAt: -1, _id: -1 })
        .limit(3_000)
        .exec();

      for (const row of rows) {
        expect(row.company.toString()).toBe(alpha.companyId);
      }
    });
  });
});
