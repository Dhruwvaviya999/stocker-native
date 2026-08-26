import type { INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Connection, Model } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';

import { ErrorCode } from '@/common';
import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import { InventoryLocation } from '@/modules/inventory/enums/inventory-location.enum';
import { MovementType } from '@/modules/inventory/enums/movement-type.enum';
import { TransactionService } from '@/modules/inventory/transaction.service';
import { Sale, type SaleDocument } from '@/modules/sales/schemas/sale.schema';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';
import { resolveTestDatabase, dropTestDatabase } from '@/testing/test-database';

/**
 * REPORTING IS READ-ONLY, but the DATA it reports on is not: seeding it means
 * fulfilling sales and receiving purchases, both of which are transactional. So
 * this suite needs a replica set, exactly as Phases 5, 6 and 7 do.
 */
const DEFAULT_URI = 'mongodb://127.0.0.1:27018/stocker_test_reports?replicaSet=rstest';
/*
 * The database this suite drops on the way out is resolved through
 * `resolveTestDatabase`, which REFUSES any name that is not a test database.
 * Without that check, pointing the override below at a development or
 * production cluster would delete it. See `src/testing/test-database.ts`.
 */
const TEST_TARGET = resolveTestDatabase(DEFAULT_URI, 'REPORTS_TEST_MONGODB_URI');
const MONGODB_URI = TEST_TARGET.uri;

function applyTestEnvironment(): void {
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = MONGODB_URI;
  // SET, never deleted — deleting lets the developer's own .env supply a value,
  // and a dbName override wins over the URI. `afterAll` drops the database it
  // connects to, so a redirected target would destroy real data.
  process.env.MONGODB_DB_NAME = TEST_TARGET.dbName;
  process.env.API_PREFIX = 'api/v1';
  process.env.CORS_ORIGINS = '*';
  process.env.JWT_ACCESS_SECRET = 'test-access-secret-0123456789-abcdefghijklmnop';
  process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-0123456789-abcdefghijklmnop';
  process.env.JWT_ACCESS_TTL = '15m';
  process.env.JWT_REFRESH_TTL = '30d';
  process.env.BCRYPT_ROUNDS = '10';
  // The suites register dozens of accounts from one address, which the real
  // registration limit refuses. The limiter is asserted for real in
  // `src/security/security.e2e.spec.ts`, which switches it back on.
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
  customers: '/api/v1/customers',
  sales: '/api/v1/sales',
  suppliers: '/api/v1/suppliers',
  orders: '/api/v1/purchase-orders',
  stockIn: '/api/v1/inventory/stock-in',
  adjustments: '/api/v1/inventory/adjustments',
  transfers: '/api/v1/inventory/transfers',
  dashboard: '/api/v1/reports/dashboard',
  salesSummary: '/api/v1/reports/sales/summary',
  salesTrend: '/api/v1/reports/sales/trend',
  purchasesSummary: '/api/v1/reports/purchases/summary',
  purchasesTrend: '/api/v1/reports/purchases/trend',
  overviewTrend: '/api/v1/reports/overview/trend',
  topSelling: '/api/v1/reports/products/top-selling',
  topCustomers: '/api/v1/reports/customers/top',
  inventorySummary: '/api/v1/reports/inventory/summary',
  movementsSummary: '/api/v1/reports/inventory/movements-summary',
  movementsTrend: '/api/v1/reports/inventory/movements-trend',
  topStocked: '/api/v1/reports/inventory/top-stocked',
  productsSummary: '/api/v1/reports/products/summary',
  customersSummary: '/api/v1/reports/customers/summary',
  activity: '/api/v1/reports/activity',
} as const;

let keyCounter = 0;
function newKey(label = 'k'): string {
  keyCounter += 1;
  return `${label}-report-key-${String(keyCounter).padStart(6, '0')}`;
}

// ---------------------------------------------------------------------------
// Wire-shape narrowing
// ---------------------------------------------------------------------------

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
  if (!isRecord(body) || body['success'] !== false || !isRecord(body['error'])) {
    throw new Error(`expected an error envelope, received ${describeValue(body)}`);
  }
  const code = body['error']['code'];
  if (typeof code !== 'string') {
    throw new Error(`error envelope has no code: ${describeValue(body)}`);
  }
  return code;
}

function asRecord(data: unknown): Record<string, unknown> {
  if (!isRecord(data)) throw new Error(`expected an object: ${describeValue(data)}`);
  return data;
}

function asNamedId(data: unknown): string {
  if (!isRecord(data) || typeof data['id'] !== 'string') {
    throw new Error(`expected an object with an id: ${describeValue(data)}`);
  }
  return data['id'];
}

function asArray(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error(`expected an array: ${describeValue(value)}`);
  return value.map(asRecord);
}

/** Reads a numeric field, failing loudly rather than coercing `undefined` to 0. */
function num(source: Record<string, unknown>, key: string): number {
  const value = source[key];
  if (typeof value !== 'number') {
    throw new Error(`expected ${key} to be a number in ${describeValue(source)}`);
  }
  return value;
}

interface PagePayload {
  items: Record<string, unknown>[];
  meta: { page: number; limit: number; total: number; totalPages: number; hasMore: boolean };
}

function asPage(data: unknown): PagePayload {
  if (!isRecord(data) || !Array.isArray(data['items']) || !isRecord(data['meta'])) {
    throw new Error(`not a paginated payload: ${describeValue(data)}`);
  }
  return data as unknown as PagePayload;
}

describe('Reports: dashboard, trends, rankings and activity (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let saleModel: Model<SaleDocument>;
  let transactions: TransactionService;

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
    saleModel = app.get(getModelToken(Sale.name));
    transactions = app.get(TransactionService);

    if (!transactions.isSupported()) {
      throw new Error(
        `This suite needs a transaction-capable MongoDB. Detected: ${transactions.getCapability().topology}. ` +
          'See apps/api/docs/reports.md.',
      );
    }

    // Every trend endpoint depends on `$dateTrunc`, which arrived in MongoDB
    // 5.0. Asserting it here turns a missing feature into one clear failure
    // rather than an aggregation error inside each of five suites.
    const { version } = (await connection.db!.admin().serverInfo()) as { version: string };
    const major = Number.parseInt(version.split('.')[0] ?? '0', 10);
    if (major < 5) {
      throw new Error(`Reporting needs MongoDB 5.0+ for $dateTrunc. Detected ${version}.`);
    }

    await Promise.all(
      connection.modelNames().map((name) => connection.model(name).syncIndexes()),
    );
  }, 180_000);

  afterAll(async () => {
    await dropTestDatabase(connection);
    await app.close();
  });

  // -------------------------------------------------------------------------
  // Fixtures
  // -------------------------------------------------------------------------

  interface Actor {
    email: string;
    userId: string;
    name: string;
    token: string;
  }

  interface Tenant {
    companyId: string;
    admin: Actor;
    manager: Actor;
    staff: Actor;
    customerId: string;
    variantIds: string[];
    productId: string;
  }

  let emailCounter = 0;

  async function registerActor(name: string): Promise<Actor> {
    emailCounter += 1;
    const email = `${name}.${String(emailCounter)}@reports.test`;
    const fullName = `Rep ${name}`;
    const response = await request(server)
      .post(ROUTES.register)
      .send({ name: fullName, email, password: PASSWORD });

    expect(response.status).toBe(201);
    const data = successData(response.body);
    if (!isRecord(data) || typeof data['accessToken'] !== 'string' || !isRecord(data['user'])) {
      throw new Error(`unexpected register payload: ${describeValue(data)}`);
    }
    return { email, name: fullName, userId: String(data['user']['id']), token: data['accessToken'] };
  }

  function authed(
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    actor: Actor,
    companyId?: string,
  ) {
    const call = request(server)[method](path).set('Authorization', `Bearer ${actor.token}`);
    return companyId === undefined ? call : call.set(COMPANY_HEADER, companyId);
  }

  /** A company with all three roles, a customer and three variants. */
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
      name: `Rep ${prefix} ${String(emailCounter)}`,
      adminEmail: admin.email,
    });
    expect(created.status).toBe(201);
    const companyData = successData(created.body);
    if (!isRecord(companyData) || !isRecord(companyData['company'])) {
      throw new Error(`unexpected company payload: ${describeValue(companyData)}`);
    }
    const companyId = String(companyData['company']['id']);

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
      name: 'Shoes',
    });
    const brand = await authed('post', ROUTES.brands, admin, companyId).send({ name: 'Nike' });

    const product = await authed('post', ROUTES.products, admin, companyId).send({
      articleNo: `RP-${prefix.toUpperCase()}-1`,
      articleName: `${prefix} Air Max`,
      category: asNamedId(successData(category.body)),
      brand: asNamedId(successData(brand.body)),
      basePurchasePricePaise: 300000,
      baseSellingPricePaise: 499900,
      unit: 'PAIR',
      variants: [
        { size: '8', color: 'Black' },
        { size: '9', color: 'Black' },
        { size: '10', color: 'White' },
      ],
    });
    expect(product.status).toBe(201);
    const productData = successData(product.body);
    if (!isRecord(productData) || !Array.isArray(productData['variants'])) {
      throw new Error(`unexpected product payload: ${describeValue(productData)}`);
    }
    const variantIds = productData['variants'].map((variant) => asNamedId(variant));

    const customer = await authed('post', ROUTES.customers, admin, companyId).send({
      name: `${prefix} Primary Customer`,
    });
    expect(customer.status).toBe(201);

    return {
      companyId,
      admin,
      manager,
      staff,
      customerId: asNamedId(successData(customer.body)),
      variantIds,
      productId: String(productData['id']),
    };
  }

  /** Puts stock on a variant so a sale can actually be fulfilled. */
  async function stockUp(
    tenant: Tenant,
    variantId: string,
    quantity: number,
    location: InventoryLocation = InventoryLocation.SHOP,
  ): Promise<void> {
    const response = await authed('post', ROUTES.stockIn, tenant.manager, tenant.companyId).send({
      variant: variantId,
      location,
      quantity,
      idempotencyKey: newKey('setup-stock'),
    });
    expect(response.status).toBe(200);
  }

  interface SaleLine {
    variant: string;
    quantity: number;
    unitSellingPricePaise: number;
  }

  /** Drafts, confirms and fulfils a sale. Returns its id. */
  async function sellAndFulfil(
    tenant: Tenant,
    lines: SaleLine[],
    customerId: string | null,
    location: InventoryLocation = InventoryLocation.SHOP,
  ): Promise<string> {
    const body: Record<string, unknown> = { items: lines };
    if (customerId !== null) body['customer'] = customerId;

    const draft = await authed('post', ROUTES.sales, tenant.staff, tenant.companyId).send(body);
    expect(draft.status).toBe(201);
    const saleId = asNamedId(successData(draft.body));

    const confirmed = await authed(
      'post',
      `${ROUTES.sales}/${saleId}/confirm`,
      tenant.staff,
      tenant.companyId,
    ).send({});
    expect(confirmed.status).toBe(200);

    const fulfilled = await authed(
      'post',
      `${ROUTES.sales}/${saleId}/fulfill`,
      tenant.staff,
      tenant.companyId,
    ).send({ location, idempotencyKey: newKey('fulfil') });
    expect(fulfilled.status).toBe(200);

    return saleId;
  }

  async function returnSale(
    tenant: Tenant,
    saleId: string,
    location: InventoryLocation = InventoryLocation.SHOP,
  ): Promise<void> {
    const response = await authed(
      'post',
      `${ROUTES.sales}/${saleId}/return`,
      tenant.manager,
      tenant.companyId,
    ).send({ location, idempotencyKey: newKey('return') });
    expect(response.status).toBe(200);
  }

  /** Places a purchase order and receives part of it. Returns the ordered subtotal. */
  async function buyAndReceive(
    tenant: Tenant,
    lines: { variant: string; orderedQuantity: number; unitPurchasePricePaise: number }[],
    receiveIndex: number,
    receiveQuantity: number,
    location: InventoryLocation = InventoryLocation.GODOWN,
  ): Promise<void> {
    const supplier = await authed('post', ROUTES.suppliers, tenant.manager, tenant.companyId).send({
      name: `Supplier ${String(keyCounter)}`,
    });
    expect(supplier.status).toBe(201);

    const order = await authed('post', ROUTES.orders, tenant.manager, tenant.companyId).send({
      supplier: asNamedId(successData(supplier.body)),
      items: lines,
    });
    expect(order.status).toBe(201);
    const orderData = asRecord(successData(order.body));
    const orderId = String(orderData['id']);

    const submitted = await authed(
      'post',
      `${ROUTES.orders}/${orderId}/submit`,
      tenant.manager,
      tenant.companyId,
    ).send({});
    expect(submitted.status).toBe(200);

    const items = asArray(asRecord(successData(submitted.body))['items']);
    const target = items[receiveIndex];
    if (target === undefined) throw new Error('receiveIndex out of range');

    const received = await authed(
      'post',
      `${ROUTES.orders}/${orderId}/receive`,
      tenant.manager,
      tenant.companyId,
    ).send({
      location,
      lines: [{ purchaseOrderItem: String(target['id']), quantity: receiveQuantity }],
      idempotencyKey: newKey('receive'),
    });
    expect(received.status).toBe(200);
  }

  /**
   * A window wide enough to contain everything the suite just created, but
   * anchored on real instants rather than on a preset.
   *
   * Presets depend on the wall clock, so a suite that ran at 23:59 local time
   * would straddle midnight and half its data would fall into "yesterday". An
   * explicit range removes the clock from the question entirely.
   */
  function around(): { from: string; to: string } {
    const now = Date.now();
    return {
      from: new Date(now - 6 * 3_600_000).toISOString(),
      to: new Date(now + 6 * 3_600_000).toISOString(),
    };
  }

  function withPeriod(path: string, extra: Record<string, string> = {}): string {
    const { from, to } = around();
    const params = new URLSearchParams({ from, to, ...extra });
    return `${path}?${params.toString()}`;
  }

  /* ======================================================================= */
  /* The controlled dataset                                                  */
  /* ======================================================================= */

  /**
   * ONE SCENARIO, BUILT ONCE, WITH EVERY EXPECTED FIGURE CALCULATED BY HAND.
   *
   * Shared across the read-only assertions below, which is safe precisely
   * because reports are read-only — no test can disturb another's data, and
   * rebuilding a full tenant per assertion would cost minutes for nothing.
   *
   * The numbers:
   *
   *   Stock in     v0 SHOP 100, v1 SHOP 100, v2 GODOWN 50   (3 manual stock-ins)
   *
   *   Sale A  customer 1, from SHOP:  v0 x3 @1000.00 = 3000.00
   *                                   v1 x2 @ 500.00 = 1000.00   -> 4000.00, 5 units
   *   Sale B  WALK-IN,    from SHOP:  v0 x1 @1000.00            -> 1000.00, 1 unit
   *   Sale C  customer 2, from GODOWN: v2 x4 @ 250.00           -> 1000.00, 4 units
   *   Sale C is then RETURNED to GODOWN.
   *
   *   Purchase: order v0 x10 @200.00 + v1 x5 @300.00 = 3500.00, 15 units ordered
   *             receive v0 x6 into GODOWN            = 1200.00,  6 units received
   *
   * Which gives, for a period containing all of it:
   *
   *   fulfilledOrders 3      (Sale C counts even though it was later returned)
   *   unitsSold       10     (5 + 1 + 4)
   *   salesSubtotal   600000 paise
   *   averageOrder    200000 paise
   *   returnedOrders  1, returnedUnits 4, returnedSubtotal 100000
   *   salesAfterReturns 500000
   *   walkInOrders    1
   */
  interface Scenario {
    tenant: Tenant;
    secondCustomerId: string;
    saleIds: { a: string; b: string; c: string };
  }

  let scenarioPromise: Promise<Scenario> | undefined;

  function scenario(): Promise<Scenario> {
    scenarioPromise ??= buildScenario();
    return scenarioPromise;
  }

  async function buildScenario(): Promise<Scenario> {
    const tenant = await createTenant('main');
    const [v0, v1, v2] = tenant.variantIds as [string, string, string];

    await stockUp(tenant, v0, 100, InventoryLocation.SHOP);
    await stockUp(tenant, v1, 100, InventoryLocation.SHOP);
    await stockUp(tenant, v2, 50, InventoryLocation.GODOWN);

    const second = await authed('post', ROUTES.customers, tenant.admin, tenant.companyId).send({
      name: 'Second Customer',
    });
    expect(second.status).toBe(201);
    const secondCustomerId = asNamedId(successData(second.body));

    const a = await sellAndFulfil(
      tenant,
      [
        { variant: v0, quantity: 3, unitSellingPricePaise: 100000 },
        { variant: v1, quantity: 2, unitSellingPricePaise: 50000 },
      ],
      tenant.customerId,
      InventoryLocation.SHOP,
    );

    const b = await sellAndFulfil(
      tenant,
      [{ variant: v0, quantity: 1, unitSellingPricePaise: 100000 }],
      null,
      InventoryLocation.SHOP,
    );

    const c = await sellAndFulfil(
      tenant,
      [{ variant: v2, quantity: 4, unitSellingPricePaise: 25000 }],
      secondCustomerId,
      InventoryLocation.GODOWN,
    );
    await returnSale(tenant, c, InventoryLocation.GODOWN);

    await buyAndReceive(
      tenant,
      [
        { variant: v0, orderedQuantity: 10, unitPurchasePricePaise: 20000 },
        { variant: v1, orderedQuantity: 5, unitPurchasePricePaise: 30000 },
      ],
      0,
      6,
      InventoryLocation.GODOWN,
    );

    return { tenant, secondCustomerId, saleIds: { a, b, c } };
  }

  /* ======================================================================= */
  /* Sales                                                                   */
  /* ======================================================================= */

  describe('sales summary', () => {
    it('matches figures calculated by hand', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.salesSummary),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const kpi = asRecord(asRecord(successData(response.body))['kpi']);

      expect(num(kpi, 'fulfilledOrders')).toBe(3);
      expect(num(kpi, 'unitsSold')).toBe(10);
      expect(num(kpi, 'salesSubtotalPaise')).toBe(600000);
      expect(num(kpi, 'averageOrderValuePaise')).toBe(200000);
      expect(num(kpi, 'returnedOrders')).toBe(1);
      expect(num(kpi, 'returnedUnits')).toBe(4);
      expect(num(kpi, 'returnedSubtotalPaise')).toBe(100000);
      expect(num(kpi, 'salesAfterReturnsPaise')).toBe(500000);
      expect(num(kpi, 'walkInOrders')).toBe(1);
    });

    it('COUNTS A SALE THAT WAS LATER RETURNED as sold in the period it was fulfilled', async () => {
      // The single most important property in the module. `Sale.status` is one
      // field, so a returned sale no longer reads FULFILLED — a pipeline that
      // filtered on status would erase it from a day that is over, and the
      // report would shrink every time a customer changed their mind.
      const { tenant, saleIds } = await scenario();

      const stored = await saleModel.findById(saleIds.c).lean().exec();
      expect(stored?.status).toBe('RETURNED');
      expect(stored?.fulfillment?.at).toBeDefined();

      const response = await authed(
        'get',
        withPeriod(ROUTES.salesSummary),
        tenant.manager,
        tenant.companyId,
      ).send();

      // 3, not 2. The returned sale is still one of them.
      expect(num(asRecord(asRecord(successData(response.body))['kpi']), 'fulfilledOrders')).toBe(3);
    });

    it('names the money honestly and exposes no revenue or profit field', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.salesSummary),
        tenant.manager,
        tenant.companyId,
      ).send();

      const kpi = asRecord(asRecord(successData(response.body))['kpi']);
      for (const forbidden of ['revenue', 'netRevenue', 'profit', 'margin', 'grossProfit']) {
        expect(forbidden in kpi).toBe(false);
      }
      expect('salesSubtotalPaise' in kpi).toBe(true);
    });

    it('answers zero rather than NaN for a period with no sales', async () => {
      const { tenant } = await scenario();

      // A window a decade before anything existed.
      const params = new URLSearchParams({
        from: '2015-01-01T00:00:00.000Z',
        to: '2015-02-01T00:00:00.000Z',
      });
      const response = await authed(
        'get',
        `${ROUTES.salesSummary}?${params.toString()}`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const kpi = asRecord(asRecord(successData(response.body))['kpi']);
      expect(num(kpi, 'fulfilledOrders')).toBe(0);
      // Zero, not null and not Infinity — and returned beside its own count so
      // the zero is unambiguous.
      expect(num(kpi, 'averageOrderValuePaise')).toBe(0);
      expect(num(kpi, 'salesSubtotalPaise')).toBe(0);
    });

    it('reconciles line money against the stored subtotal', async () => {
      /*
       * Σ(quantity × unitSellingPricePaise) over the lines MUST equal
       * Σ(subtotalPaise) over the sales. It does today by construction, and the
       * KPI uses the stored subtotal while the rankings use the line maths — so
       * the day an order-level discount lands, this assertion fails loudly
       * rather than two dashboard tiles quietly disagreeing.
       */
      const { tenant } = await scenario();

      const [summary, ranking] = await Promise.all([
        authed('get', withPeriod(ROUTES.salesSummary), tenant.manager, tenant.companyId).send(),
        authed(
          'get',
          withPeriod(ROUTES.topSelling, { groupBy: 'variant', limit: '50' }),
          tenant.manager,
          tenant.companyId,
        ).send(),
      ]);

      const stored = num(asRecord(asRecord(successData(summary.body))['kpi']), 'salesSubtotalPaise');
      const fromLines = asArray(asRecord(successData(ranking.body))['rows']).reduce(
        (sum, row) => sum + num(row, 'salesSubtotalPaise'),
        0,
      );

      expect(fromLines).toBe(stored);
    });
  });

  describe('sales trend', () => {
    it('zero-fills every bucket in the period', async () => {
      // A `$group` returns only the buckets that had data. Without the skeleton
      // a quiet Tuesday vanishes and the chart joins Monday to Wednesday.
      const { tenant } = await scenario();

      const now = Date.now();
      const params = new URLSearchParams({
        from: new Date(now - 6 * 86_400_000).toISOString(),
        to: new Date(now + 86_400_000).toISOString(),
        bucket: 'DAY',
      });

      const response = await authed(
        'get',
        `${ROUTES.salesTrend}?${params.toString()}`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const payload = asRecord(successData(response.body));
      expect(payload['bucket']).toBe('DAY');

      const points = asArray(payload['points']);
      // Seven days requested; the skeleton is clamped to now, so the last
      // bucket is today and the future one is absent.
      expect(points.length).toBeGreaterThanOrEqual(6);
      expect(points.every((point) => typeof point['bucketStart'] === 'string')).toBe(true);
      // Most buckets are empty and must be present as explicit zeros.
      expect(points.filter((point) => num(point, 'orders') === 0).length).toBeGreaterThan(0);

      const total = points.reduce((sum, point) => sum + num(point, 'salesSubtotalPaise'), 0);
      expect(total).toBe(600000);
    });

    it('COARSENS a bucket too fine to render, and says which it used', async () => {
      const { tenant } = await scenario();

      const params = new URLSearchParams({
        from: '2024-01-01T00:00:00.000Z',
        to: '2025-01-01T00:00:00.000Z',
        bucket: 'HOUR',
      });

      const response = await authed(
        'get',
        `${ROUTES.salesTrend}?${params.toString()}`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const payload = asRecord(successData(response.body));
      // A year of hours is 8,760 points. Answered weekly rather than refused.
      expect(payload['bucket']).not.toBe('HOUR');
      expect(asArray(payload['points']).length).toBeLessThanOrEqual(400);
    });

    it('clamps the series to now rather than drawing the rest of the day as zero', async () => {
      const { tenant } = await scenario();

      const now = new Date();
      const startOfDay = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
      );
      const params = new URLSearchParams({
        from: startOfDay.toISOString(),
        to: new Date(startOfDay.getTime() + 86_400_000).toISOString(),
        bucket: 'HOUR',
        tzOffsetMinutes: '0',
      });

      const response = await authed(
        'get',
        `${ROUTES.salesTrend}?${params.toString()}`,
        tenant.manager,
        tenant.companyId,
      ).send();

      const points = asArray(asRecord(successData(response.body))['points']);
      // Hours that have not happened are absent, so the count can never exceed
      // the hours elapsed so far today.
      expect(points.length).toBeLessThanOrEqual(now.getUTCHours() + 1);
      expect(points.length).toBeGreaterThan(0);
    });
  });

  /* ======================================================================= */
  /* Date-range semantics                                                    */
  /* ======================================================================= */

  describe('period boundaries', () => {
    /** The exact instant the scenario's first sale was fulfilled. */
    async function fulfilledAt(saleId: string): Promise<Date> {
      const sale = await saleModel.findById(saleId).lean().exec();
      const at = sale?.fulfillment?.at;
      if (at === undefined) throw new Error('sale has no fulfilment');
      return at;
    }

    async function ordersBetween(
      tenant: Tenant,
      from: Date,
      to: Date,
    ): Promise<number> {
      const params = new URLSearchParams({ from: from.toISOString(), to: to.toISOString() });
      const response = await authed(
        'get',
        `${ROUTES.salesSummary}?${params.toString()}`,
        tenant.manager,
        tenant.companyId,
      ).send();
      expect(response.status).toBe(200);
      return num(asRecord(asRecord(successData(response.body))['kpi']), 'fulfilledOrders');
    }

    /*
     * EVERY WINDOW BELOW IS ONE MILLISECOND WIDE.
     *
     * The scenario's three sales are fulfilled back to back, so a window even a
     * second across catches more than one of them and stops being a test of the
     * boundary at all. A single millisecond isolates exactly the instant in
     * question, which is the only thing these assertions are about.
     */
    const MILLISECOND = 1;

    it('INCLUDES a sale at exactly `from`', async () => {
      const { tenant, saleIds } = await scenario();
      const at = await fulfilledAt(saleIds.a);

      expect(await ordersBetween(tenant, at, new Date(at.getTime() + MILLISECOND))).toBe(1);
    });

    it('EXCLUDES a sale at exactly `to`', async () => {
      // The half-open interval, proven at the one instant where it matters.
      const { tenant, saleIds } = await scenario();
      const at = await fulfilledAt(saleIds.a);

      expect(await ordersBetween(tenant, new Date(at.getTime() - MILLISECOND), at)).toBe(0);
    });

    it('excludes a sale one millisecond before the range starts', async () => {
      const { tenant, saleIds } = await scenario();
      const at = await fulfilledAt(saleIds.a);

      expect(
        await ordersBetween(
          tenant,
          new Date(at.getTime() + MILLISECOND),
          new Date(at.getTime() + 2 * MILLISECOND),
        ),
      ).toBe(0);
    });

    it('lets consecutive periods tile without gap or overlap', async () => {
      const { tenant, saleIds } = await scenario();
      const at = await fulfilledAt(saleIds.a);

      // Two abutting windows around the instant: `[at-1, at)` and `[at, at+1)`.
      const before = await ordersBetween(tenant, new Date(at.getTime() - MILLISECOND), at);
      const after = await ordersBetween(tenant, at, new Date(at.getTime() + MILLISECOND));

      // Exactly one period contains it. Never both, never neither.
      expect(before + after).toBe(1);
      expect(after).toBe(1);
    });

    it('refuses a reversed range', async () => {
      const { tenant } = await scenario();
      const params = new URLSearchParams({
        from: '2026-08-02T00:00:00.000Z',
        to: '2026-08-01T00:00:00.000Z',
      });

      const response = await authed(
        'get',
        `${ROUTES.salesSummary}?${params.toString()}`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.REPORT_INVALID_RANGE);
    });

    it('refuses an empty range rather than answering zero', async () => {
      const { tenant } = await scenario();
      const instant = '2026-08-01T00:00:00.000Z';
      const params = new URLSearchParams({ from: instant, to: instant });

      const response = await authed(
        'get',
        `${ROUTES.salesSummary}?${params.toString()}`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.REPORT_INVALID_RANGE);
    });

    it('refuses a range longer than the cap', async () => {
      const { tenant } = await scenario();
      const params = new URLSearchParams({
        from: '2000-01-01T00:00:00.000Z',
        to: '2026-01-01T00:00:00.000Z',
      });

      const response = await authed(
        'get',
        `${ROUTES.salesSummary}?${params.toString()}`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.REPORT_INVALID_RANGE);
    });

    it('refuses an unparseable date', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        `${ROUTES.salesSummary}?from=yesterday&to=today`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('accepts a preset and echoes the period it resolved to', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        `${ROUTES.salesSummary}?preset=LAST_30_DAYS&tzOffsetMinutes=330`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const period = asRecord(asRecord(successData(response.body))['period']);
      expect(num(period, 'tzOffsetMinutes')).toBe(330);
      const span = new Date(String(period['to'])).getTime() - new Date(String(period['from'])).getTime();
      expect(span).toBe(30 * 86_400_000);
    });

    it('rejects a preset that is not on the allowlist', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        `${ROUTES.salesSummary}?preset=SINCE_FOREVER`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });
  });

  /* ======================================================================= */
  /* Purchases                                                               */
  /* ======================================================================= */

  describe('purchase summary', () => {
    it('keeps ordered and received apart, and matches hand figures', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.purchasesSummary),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const kpi = asRecord(asRecord(successData(response.body))['kpi']);

      const ordered = asRecord(kpi['ordered']);
      expect(num(ordered, 'orders')).toBe(1);
      expect(num(ordered, 'units')).toBe(15);
      expect(num(ordered, 'subtotalPaise')).toBe(350000);

      const received = asRecord(kpi['received']);
      expect(num(received, 'receipts')).toBe(1);
      // Six units arrived out of fifteen ordered. The two are never added.
      expect(num(received, 'units')).toBe(6);
      expect(num(received, 'subtotalPaise')).toBe(120000);
      expect(num(received, 'averageReceiptValuePaise')).toBe(120000);
    });

    it('excludes a draft order from the ordered figures', async () => {
      const tenant = await createTenant('po-draft');
      const [v0] = tenant.variantIds as [string];

      const supplier = await authed(
        'post',
        ROUTES.suppliers,
        tenant.manager,
        tenant.companyId,
      ).send({ name: 'Draft Supplier' });
      const draft = await authed('post', ROUTES.orders, tenant.manager, tenant.companyId).send({
        supplier: asNamedId(successData(supplier.body)),
        items: [{ variant: v0, orderedQuantity: 9, unitPurchasePricePaise: 10000 }],
      });
      expect(draft.status).toBe(201);

      const response = await authed(
        'get',
        withPeriod(ROUTES.purchasesSummary),
        tenant.manager,
        tenant.companyId,
      ).send();

      // A draft is a thought, not a commitment to a supplier.
      expect(num(asRecord(asRecord(asRecord(successData(response.body))['kpi'])['ordered']), 'orders')).toBe(0);
    });
  });

  describe('overview trend', () => {
    it('plots both series on the same buckets and holds no difference field', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.overviewTrend, { bucket: 'DAY' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const points = asArray(asRecord(successData(response.body))['points']);
      expect(points.length).toBeGreaterThan(0);

      for (const point of points) {
        expect(typeof point['salesSubtotalPaise']).toBe('number');
        expect(typeof point['purchaseSubtotalPaise']).toBe('number');
        // Subtracting these is not profit, so no field offers to.
        for (const forbidden of ['profit', 'margin', 'difference', 'net']) {
          expect(forbidden in point).toBe(false);
        }
      }

      expect(points.reduce((sum, point) => sum + num(point, 'salesSubtotalPaise'), 0)).toBe(600000);
      expect(points.reduce((sum, point) => sum + num(point, 'purchaseSubtotalPaise'), 0)).toBe(
        120000,
      );
    });
  });

  /* ======================================================================= */
  /* Inventory                                                               */
  /* ======================================================================= */

  describe('inventory summary', () => {
    it('reports current stock per location with percentages that add up', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        ROUTES.inventorySummary,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const summary = asRecord(successData(response.body));

      /*
       * v0 SHOP   100 - 3 (sale A) - 1 (sale B)          =  96
       * v0 GODOWN                    + 6 (receipt)       =   6
       * v1 SHOP   100 - 2 (sale A)                       =  98
       * v2 GODOWN  50 - 4 (sale C) + 4 (return of C)     =  50
       */
      expect(num(summary, 'positions')).toBe(4);
      expect(num(summary, 'totalUnits')).toBe(250);
      expect(num(summary, 'variantsWithStock')).toBe(3);
      expect(num(summary, 'zeroStockPositions')).toBe(0);

      const byLocation = asArray(summary['byLocation']);
      const shop = byLocation.find((row) => row['location'] === InventoryLocation.SHOP);
      const godown = byLocation.find((row) => row['location'] === InventoryLocation.GODOWN);

      expect(num(asRecord(shop), 'units')).toBe(194);
      expect(num(asRecord(godown), 'units')).toBe(56);
      expect(num(asRecord(shop), 'percentage') + num(asRecord(godown), 'percentage')).toBeCloseTo(
        100,
        1,
      );
    });

    it('carries no inventory valuation', async () => {
      // Valuing stock needs a costing method this application does not have.
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        ROUTES.inventorySummary,
        tenant.manager,
        tenant.companyId,
      ).send();

      const summary = asRecord(successData(response.body));
      for (const key of Object.keys(summary)) {
        expect(key.toLowerCase()).not.toContain('paise');
        expect(key.toLowerCase()).not.toContain('value');
      }
    });

    it('REFUSES a period rather than accepting one and ignoring it', async () => {
      // There is no stock history, so a range cannot be honoured. Silently
      // ignoring it would hand back today's shelves to somebody who believed
      // they had asked for last Tuesday's.
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.inventorySummary),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('reports a variant with stock in one location and none in another as both', async () => {
      // Zero at the Shop and five at the Godown is one zero-stock POSITION and
      // one variant WITH stock. Conflating them would call it out of stock.
      const tenant = await createTenant('inv-split');
      const [v0] = tenant.variantIds as [string];

      await stockUp(tenant, v0, 5, InventoryLocation.SHOP);
      await stockUp(tenant, v0, 5, InventoryLocation.GODOWN);
      await sellAndFulfil(
        tenant,
        [{ variant: v0, quantity: 5, unitSellingPricePaise: 1000 }],
        null,
        InventoryLocation.SHOP,
      );

      const response = await authed(
        'get',
        ROUTES.inventorySummary,
        tenant.manager,
        tenant.companyId,
      ).send();

      const summary = asRecord(successData(response.body));
      expect(num(summary, 'zeroStockPositions')).toBe(1);
      expect(num(summary, 'variantsWithStock')).toBe(1);
    });
  });

  describe('movement summary', () => {
    it('counts each type and matches hand figures', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.movementsSummary),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const summary = asRecord(successData(response.body));
      const rows = asArray(summary['rows']);
      const row = (type: MovementType): Record<string, unknown> =>
        asRecord(rows.find((candidate) => candidate['type'] === type));

      // 3 manual stock-ins (100 + 100 + 50) plus 1 purchase receipt of 6.
      expect(num(row(MovementType.PURCHASE), 'movements')).toBe(4);
      expect(num(row(MovementType.PURCHASE), 'units')).toBe(256);
      expect(num(row(MovementType.PURCHASE), 'netUnits')).toBe(256);

      // Two lines on sale A, one each on B and C.
      expect(num(row(MovementType.SALE), 'movements')).toBe(4);
      expect(num(row(MovementType.SALE), 'units')).toBe(10);
      expect(num(row(MovementType.SALE), 'netUnits')).toBe(-10);

      expect(num(row(MovementType.RETURN), 'units')).toBe(4);
      expect(num(row(MovementType.RETURN), 'netUnits')).toBe(4);

      expect(num(summary, 'unitsReceived')).toBe(256);
      expect(num(summary, 'unitsIssued')).toBe(10);
      expect(num(summary, 'unitsReturned')).toBe(4);
      expect(num(summary, 'unitsTransferred')).toBe(0);
      expect(num(summary, 'netAdjustmentUnits')).toBe(0);
    });

    it('emits an explicit zero row for a type with no activity', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.movementsSummary),
        tenant.manager,
        tenant.companyId,
      ).send();

      const rows = asArray(asRecord(successData(response.body))['rows']);
      // Every member of the enum, present. A missing key is indistinguishable
      // from a bug; an explicit zero is an answer.
      expect(rows).toHaveLength(6);
      const adjustment = asRecord(rows.find((row) => row['type'] === MovementType.ADJUSTMENT));
      expect(num(adjustment, 'movements')).toBe(0);
      expect(num(adjustment, 'units')).toBe(0);
    });

    it('handles a SIGNED adjustment as magnitude and net', async () => {
      // -3 and +5 is two movements, EIGHT units of movement, and a net of +2.
      // Summing `quantity` naively would report 2 units moved; treating -3 as
      // an inflow would report 8 gained.
      const tenant = await createTenant('adj-sign');
      const [v0] = tenant.variantIds as [string];
      await stockUp(tenant, v0, 20, InventoryLocation.SHOP);

      /*
       * The endpoint takes a COUNTED TOTAL, not a delta — an adjustment is
       * somebody saying "there are actually 17 here", and the engine derives the
       * signed movement from that. So counting 17 against 20 writes -3, and then
       * counting 22 against 17 writes +5.
       */
      for (const physicalQuantity of [17, 22]) {
        const response = await authed(
          'post',
          ROUTES.adjustments,
          tenant.manager,
          tenant.companyId,
        ).send({
          variant: v0,
          location: InventoryLocation.SHOP,
          physicalQuantity,
          reason: 'stock count',
          idempotencyKey: newKey('adj'),
        });
        expect(response.status).toBe(200);
      }

      const response = await authed(
        'get',
        withPeriod(ROUTES.movementsSummary),
        tenant.manager,
        tenant.companyId,
      ).send();

      const summary = asRecord(successData(response.body));
      const adjustment = asRecord(
        asArray(summary['rows']).find((row) => row['type'] === MovementType.ADJUSTMENT),
      );

      expect(num(adjustment, 'movements')).toBe(2);
      expect(num(adjustment, 'units')).toBe(8);
      expect(num(adjustment, 'netUnits')).toBe(2);
      expect(num(summary, 'netAdjustmentUnits')).toBe(2);
    });

    it('counts a transfer at both ends but totals it ONCE', async () => {
      const tenant = await createTenant('xfer');
      const [v0] = tenant.variantIds as [string];
      await stockUp(tenant, v0, 30, InventoryLocation.SHOP);

      const transfer = await authed(
        'post',
        ROUTES.transfers,
        tenant.manager,
        tenant.companyId,
      ).send({
        variant: v0,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 10,
        idempotencyKey: newKey('xfer'),
      });
      expect(transfer.status).toBe(200);

      const response = await authed(
        'get',
        withPeriod(ROUTES.movementsSummary),
        tenant.manager,
        tenant.companyId,
      ).send();

      const summary = asRecord(successData(response.body));
      const rows = asArray(summary['rows']);
      const out = asRecord(rows.find((row) => row['type'] === MovementType.TRANSFER_OUT));
      const into = asRecord(rows.find((row) => row['type'] === MovementType.TRANSFER_IN));

      // Both legs are real ledger entries and both are reported.
      expect(num(out, 'units')).toBe(10);
      expect(num(out, 'netUnits')).toBe(-10);
      expect(num(into, 'units')).toBe(10);
      expect(num(into, 'netUnits')).toBe(10);
      // But the total counts the shoes once, not at both ends of the yard.
      expect(num(summary, 'unitsTransferred')).toBe(10);
      // And there is no grand total that would have added them together.
      expect('totalUnitsMoved' in summary).toBe(false);
    });
  });

  /* ======================================================================= */
  /* Rankings                                                                */
  /* ======================================================================= */

  describe('top-selling products', () => {
    it('ranks variants by units with a deterministic tiebreak', async () => {
      const { tenant } = await scenario();
      const [v0, v1, v2] = tenant.variantIds as [string, string, string];

      const response = await authed(
        'get',
        withPeriod(ROUTES.topSelling, { groupBy: 'variant', sortBy: 'units' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const rows = asArray(asRecord(successData(response.body))['rows']);

      // v0: 3 + 1 = 4 units. v2: 4 units. v1: 2 units.
      // v0 and v2 tie on units, so the subtotal breaks it: 400000 beats 100000.
      expect(rows.map((row) => row['variantId'])).toEqual([v0, v2, v1]);
      expect(num(rows[0]!, 'unitsSold')).toBe(4);
      expect(num(rows[0]!, 'salesSubtotalPaise')).toBe(400000);
    });

    it('shows returns BESIDE the sold figure rather than netting them away', async () => {
      const { tenant } = await scenario();
      const [, , v2] = tenant.variantIds as [string, string, string];

      const response = await authed(
        'get',
        withPeriod(ROUTES.topSelling, { groupBy: 'variant' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      const rows = asArray(asRecord(successData(response.body))['rows']);
      const returned = asRecord(rows.find((row) => row['variantId'] === v2));

      // Sold four, all four came back. Both facts visible; the ranking still
      // orders on what sold.
      expect(num(returned, 'unitsSold')).toBe(4);
      expect(num(returned, 'unitsReturned')).toBe(4);
      expect(num(returned, 'netUnits')).toBe(0);
    });

    it('groups by product, collapsing its variants into one row', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.topSelling, { groupBy: 'product' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      const rows = asArray(asRecord(successData(response.body))['rows']);
      // All three variants belong to the one product created by `createTenant`.
      expect(rows).toHaveLength(1);
      expect(rows[0]!['productId']).toBe(tenant.productId);
      expect(rows[0]!['variantId']).toBeNull();
      expect(num(rows[0]!, 'unitsSold')).toBe(10);
      expect(num(rows[0]!, 'salesSubtotalPaise')).toBe(600000);
    });

    it('rejects a grouping that is not on the allowlist', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.topSelling, { groupBy: 'supplier' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('rejects a sort that is not on the allowlist', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.topSelling, { sortBy: 'createdAt' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });
  });

  describe('top customers', () => {
    it('ranks named customers and reports walk-ins separately', async () => {
      const { tenant, secondCustomerId } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.topCustomers, { sortBy: 'subtotal' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const payload = asRecord(successData(response.body));
      const rows = asArray(payload['rows']);

      expect(rows.map((row) => row['customerId'])).toEqual([tenant.customerId, secondCustomerId]);
      expect(num(rows[0]!, 'salesSubtotalPaise')).toBe(400000);
      expect(num(rows[0]!, 'unitsPurchased')).toBe(5);
      expect(num(rows[0]!, 'orders')).toBe(1);

      // The walk-in sale is NOT a row, and is not invented as one.
      expect(num(payload, 'walkInOrders')).toBe(1);
      expect(num(payload, 'walkInSubtotalPaise')).toBe(100000);
      expect(rows.every((row) => typeof row['customerId'] === 'string')).toBe(true);
    });

    it('reconciles the ranking plus walk-ins against the period total', async () => {
      const { tenant } = await scenario();

      const [ranking, summary] = await Promise.all([
        authed(
          'get',
          withPeriod(ROUTES.topCustomers, { limit: '50' }),
          tenant.manager,
          tenant.companyId,
        ).send(),
        authed('get', withPeriod(ROUTES.salesSummary), tenant.manager, tenant.companyId).send(),
      ]);

      const payload = asRecord(successData(ranking.body));
      const named = asArray(payload['rows']).reduce(
        (sum, row) => sum + num(row, 'salesSubtotalPaise'),
        0,
      );

      expect(named + num(payload, 'walkInSubtotalPaise')).toBe(
        num(asRecord(asRecord(successData(summary.body))['kpi']), 'salesSubtotalPaise'),
      );
    });
  });

  /* ======================================================================= */
  /* Products and customers                                                  */
  /* ======================================================================= */

  describe('product summary', () => {
    it('counts products and variants as separate dimensions', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.productsSummary),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const kpi = asRecord(asRecord(successData(response.body))['kpi']);

      expect(num(kpi, 'activeProducts')).toBe(1);
      expect(num(kpi, 'activeVariants')).toBe(3);
      expect(num(kpi, 'productsWithStock')).toBe(1);
      expect(num(kpi, 'productsWithoutStock')).toBe(0);
      expect(num(kpi, 'newProducts')).toBe(1);
    });

    it('counts a product whose stock has all gone as without stock', async () => {
      const tenant = await createTenant('prod-empty');
      const [v0] = tenant.variantIds as [string];

      await stockUp(tenant, v0, 5, InventoryLocation.SHOP);
      await sellAndFulfil(
        tenant,
        [{ variant: v0, quantity: 5, unitSellingPricePaise: 1000 }],
        null,
        InventoryLocation.SHOP,
      );

      const response = await authed(
        'get',
        withPeriod(ROUTES.productsSummary),
        tenant.manager,
        tenant.companyId,
      ).send();

      const kpi = asRecord(asRecord(successData(response.body))['kpi']);
      expect(num(kpi, 'productsWithStock')).toBe(0);
      expect(num(kpi, 'productsWithoutStock')).toBe(1);
    });
  });

  describe('customer summary', () => {
    it('counts customers, new customers and walk-ins', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.customersSummary),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const kpi = asRecord(asRecord(successData(response.body))['kpi']);

      expect(num(kpi, 'activeCustomers')).toBe(2);
      expect(num(kpi, 'newCustomers')).toBe(2);
      expect(num(kpi, 'customersWithPurchases')).toBe(2);
      // A sale with no customer is a real sale, not a customer record.
      expect(num(kpi, 'walkInOrders')).toBe(1);
      expect(num(kpi, 'walkInSubtotalPaise')).toBe(100000);
    });
  });

  /* ======================================================================= */
  /* Activity                                                               */
  /* ======================================================================= */

  describe('activity feed', () => {
    it('normalises three domains into one shape', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.activity, { limit: '50' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const page = asPage(successData(response.body));

      // 3 fulfilments + 1 return + 1 receipt + 3 manual stock-ins.
      expect(page.items).toHaveLength(8);
      expect(page.meta.total).toBe(8);

      for (const entry of page.items) {
        expect(typeof entry['id']).toBe('string');
        expect(typeof entry['type']).toBe('string');
        expect(typeof entry['at']).toBe('string');
        expect(typeof entry['title']).toBe('string');
        expect(typeof entry['description']).toBe('string');
        expect(typeof entry['referenceType']).toBe('string');
        // No raw document ever leaks through.
        expect('_id' in entry).toBe(false);
        expect('company' in entry).toBe(false);
        expect('requestFingerprint' in entry).toBe(false);
      }
    });

    it('shows a multi-line sale ONCE, not once per line', async () => {
      // Sale A has two lines and therefore two SALE movements. Including
      // document-raised movements would show it three times.
      const { tenant, saleIds } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.activity, { limit: '50' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      const items = asPage(successData(response.body)).items;
      const forSaleA = items.filter(
        (entry) => entry['referenceId'] === saleIds.a && entry['type'] === 'SALE_FULFILLED',
      );

      expect(forSaleA).toHaveLength(1);
      expect(String(forSaleA[0]!['title'])).toContain('fulfilled');
      expect(num(forSaleA[0]!, 'units')).toBe(-5);
    });

    it('shows one TRANSFER once, though it writes two ledger legs', async () => {
      const tenant = await createTenant('act-xfer');
      const [v0] = tenant.variantIds as [string];
      await stockUp(tenant, v0, 30, InventoryLocation.SHOP);

      await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
        variant: v0,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 10,
        idempotencyKey: newKey('act-xfer'),
      });

      const response = await authed(
        'get',
        withPeriod(ROUTES.activity, { limit: '50', kind: 'INVENTORY' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      const items = asPage(successData(response.body)).items;
      const transfers = items.filter((entry) => entry['type'] === 'STOCK_TRANSFERRED');

      // Both legs are manual movements; only the outbound one becomes a row.
      expect(transfers).toHaveLength(1);
      expect(String(transfers[0]!['description'])).toContain('Godown');
    });

    it('orders newest first and paginates', async () => {
      const { tenant } = await scenario();

      const first = await authed(
        'get',
        withPeriod(ROUTES.activity, { limit: '3', page: '1' }),
        tenant.manager,
        tenant.companyId,
      ).send();
      const second = await authed(
        'get',
        withPeriod(ROUTES.activity, { limit: '3', page: '2' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      const pageOne = asPage(successData(first.body));
      const pageTwo = asPage(successData(second.body));

      expect(pageOne.items).toHaveLength(3);
      // `total` is a real count, not a by-product of how deep the merge read.
      expect(pageOne.meta.total).toBe(8);
      expect(pageOne.meta.hasMore).toBe(true);

      const times = pageOne.items.map((entry) => new Date(String(entry['at'])).getTime());
      expect([...times].sort((a, b) => b - a)).toEqual(times);

      // No entry appears on both pages.
      const ids = new Set(pageOne.items.map((entry) => entry['id']));
      expect(pageTwo.items.some((entry) => ids.has(entry['id']))).toBe(false);
    });

    it('filters to one kind', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.activity, { kind: 'PURCHASE', limit: '50' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      const items = asPage(successData(response.body)).items;
      expect(items).toHaveLength(1);
      expect(items[0]!['type']).toBe('PURCHASE_RECEIVED');
    });

    it('rejects a kind that is not on the allowlist', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.activity, { kind: 'EVERYTHING' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('refuses a limit beyond the cap', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.activity, { limit: '5000' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });
  });

  /* ======================================================================= */
  /* Dashboard                                                               */
  /* ======================================================================= */

  describe('dashboard', () => {
    it('composes every section for a manager', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.dashboard),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const dashboard = asRecord(successData(response.body));

      for (const section of ['sales', 'purchases', 'inventory', 'products', 'customers']) {
        expect(section in dashboard).toBe(true);
      }
      expect(typeof dashboard['generatedAt']).toBe('string');

      // The dashboard's figures ARE the report's figures — same service.
      const sales = asRecord(dashboard['sales']);
      expect(num(asRecord(sales['kpi']), 'salesSubtotalPaise')).toBe(600000);
    });

    it('OMITS the commercial sections for staff rather than zeroing them', async () => {
      // A zeroed section would tell a shop-floor user the company sold nothing
      // today, which is a lie the client cannot detect. An absent key is honest.
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.dashboard),
        tenant.staff,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(200);
      const dashboard = asRecord(successData(response.body));

      expect('sales' in dashboard).toBe(false);
      expect('purchases' in dashboard).toBe(false);
      expect('products' in dashboard).toBe(false);
      expect('customers' in dashboard).toBe(false);
      // What a shop floor legitimately sees.
      expect('inventory' in dashboard).toBe(true);
    });

    it('compares against the previous period of the same length', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.dashboard),
        tenant.manager,
        tenant.companyId,
      ).send();

      const dashboard = asRecord(successData(response.body));
      const period = asRecord(dashboard['period']);
      const comparedTo = asRecord(dashboard['comparedTo']);

      const span = (block: Record<string, unknown>): number =>
        new Date(String(block['to'])).getTime() - new Date(String(block['from'])).getTime();

      expect(span(comparedTo)).toBe(span(period));
      // Abutting exactly, so nothing is counted in both.
      expect(String(comparedTo['to'])).toBe(String(period['from']));
    });

    it('returns a NULL change rather than infinity when the baseline is zero', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.dashboard),
        tenant.manager,
        tenant.companyId,
      ).send();

      const sales = asRecord(asRecord(successData(response.body))['sales']);
      const orders = asRecord(sales['orders']);

      // Nothing happened in the twelve hours before the suite ran.
      expect(num(orders, 'previous')).toBe(0);
      expect(orders['changePercent']).toBeNull();
      expect(num(orders, 'current')).toBe(3);
    });
  });

  /* ======================================================================= */
  /* Tenant isolation                                                        */
  /* ======================================================================= */

  describe('tenant isolation', () => {
    it('never lets one company see another, on any endpoint', async () => {
      const busy = await scenario();

      // A second company with its own, different data.
      const quiet = await createTenant('iso-b');
      const [qv0] = quiet.variantIds as [string];
      await stockUp(quiet, qv0, 7, InventoryLocation.SHOP);
      await sellAndFulfil(
        quiet,
        [{ variant: qv0, quantity: 2, unitSellingPricePaise: 11111 }],
        quiet.customerId,
        InventoryLocation.SHOP,
      );

      const [salesA, salesB] = await Promise.all([
        authed('get', withPeriod(ROUTES.salesSummary), busy.tenant.manager, busy.tenant.companyId).send(),
        authed('get', withPeriod(ROUTES.salesSummary), quiet.manager, quiet.companyId).send(),
      ]);

      const kpi = (body: unknown): Record<string, unknown> =>
        asRecord(asRecord(successData(body))['kpi']);

      // A's figures are untouched by B's trading, and B sees only its own.
      expect(num(kpi(salesA.body), 'salesSubtotalPaise')).toBe(600000);
      expect(num(kpi(salesB.body), 'salesSubtotalPaise')).toBe(22222);
      expect(num(kpi(salesB.body), 'fulfilledOrders')).toBe(1);

      // Every remaining endpoint, from B's side.
      const inventory = await authed(
        'get',
        ROUTES.inventorySummary,
        quiet.manager,
        quiet.companyId,
      ).send();
      expect(num(asRecord(successData(inventory.body)), 'totalUnits')).toBe(5);

      const ranking = await authed(
        'get',
        withPeriod(ROUTES.topSelling, { groupBy: 'variant', limit: '50' }),
        quiet.manager,
        quiet.companyId,
      ).send();
      const rows = asArray(asRecord(successData(ranking.body))['rows']);
      expect(rows).toHaveLength(1);
      expect(rows[0]!['variantId']).toBe(qv0);

      const activity = await authed(
        'get',
        withPeriod(ROUTES.activity, { limit: '50' }),
        quiet.manager,
        quiet.companyId,
      ).send();
      // One stock-in and one fulfilment. None of A's eight.
      expect(asPage(successData(activity.body)).items).toHaveLength(2);

      const customers = await authed(
        'get',
        withPeriod(ROUTES.topCustomers),
        quiet.manager,
        quiet.companyId,
      ).send();
      expect(asArray(asRecord(successData(customers.body))['rows'])).toHaveLength(1);

      const products = await authed(
        'get',
        withPeriod(ROUTES.productsSummary),
        quiet.manager,
        quiet.companyId,
      ).send();
      expect(num(asRecord(asRecord(successData(products.body))['kpi']), 'activeProducts')).toBe(1);
    });

    it('refuses a company the caller does not belong to', async () => {
      const busy = await scenario();
      const other = await createTenant('iso-c');

      const response = await authed(
        'get',
        withPeriod(ROUTES.salesSummary),
        other.manager,
        busy.tenant.companyId,
      ).send();

      expect(response.status).toBe(403);
    });

    it('refuses a request with no company header at all', async () => {
      const { tenant } = await scenario();

      const response = await authed('get', withPeriod(ROUTES.salesSummary), tenant.manager).send();

      expect(response.status).toBe(403);
    });
  });

  /* ======================================================================= */
  /* Permissions                                                             */
  /* ======================================================================= */

  describe('permissions', () => {
    it('lets STAFF read the operational reports and refuses the commercial ones', async () => {
      const { tenant } = await scenario();

      const allowed = [ROUTES.inventorySummary];
      for (const route of allowed) {
        const response = await authed('get', route, tenant.staff, tenant.companyId).send();
        expect(response.status).toBe(200);
      }

      for (const route of [ROUTES.movementsSummary, ROUTES.activity]) {
        const response = await authed(
          'get',
          withPeriod(route),
          tenant.staff,
          tenant.companyId,
        ).send();
        expect(response.status).toBe(200);
      }

      for (const route of [
        ROUTES.salesSummary,
        ROUTES.salesTrend,
        ROUTES.purchasesSummary,
        ROUTES.purchasesTrend,
        ROUTES.overviewTrend,
        ROUTES.topSelling,
        ROUTES.topCustomers,
        ROUTES.productsSummary,
        ROUTES.customersSummary,
      ]) {
        const response = await authed(
          'get',
          withPeriod(route),
          tenant.staff,
          tenant.companyId,
        ).send();
        expect(response.status).toBe(403);
        expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
      }
    });

    it('lets MANAGER read everything', async () => {
      const { tenant } = await scenario();

      for (const route of [
        ROUTES.dashboard,
        ROUTES.salesSummary,
        ROUTES.salesTrend,
        ROUTES.purchasesSummary,
        ROUTES.purchasesTrend,
        ROUTES.overviewTrend,
        ROUTES.topSelling,
        ROUTES.topCustomers,
        ROUTES.movementsSummary,
        ROUTES.movementsTrend,
        ROUTES.productsSummary,
        ROUTES.customersSummary,
        ROUTES.activity,
      ]) {
        const response = await authed(
          'get',
          withPeriod(route),
          tenant.manager,
          tenant.companyId,
        ).send();
        expect(response.status).toBe(200);
      }
    });

    it('lets ADMIN read everything MANAGER can', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.dashboard),
        tenant.admin,
        tenant.companyId,
      ).send();
      expect(response.status).toBe(200);
      expect('sales' in asRecord(successData(response.body))).toBe(true);
    });

    it('gives a SUPER_ADMIN who is not a member NO reporting access at all', async () => {
      // There is deliberately no platform bypass. A dashboard is a tenant's
      // commercial position at its most concentrated.
      const { tenant } = await scenario();
      const outsider = await registerActor('platform-operator');
      await userModel
        .updateOne({ _id: outsider.userId }, { $set: { globalRole: GlobalRole.SUPER_ADMIN } })
        .exec();

      for (const route of [ROUTES.dashboard, ROUTES.salesSummary, ROUTES.inventorySummary]) {
        const response = await authed('get', route, outsider, tenant.companyId).send();
        expect(response.status).toBe(403);
      }
    });

    it('refuses an unauthenticated request', async () => {
      const { tenant } = await scenario();

      const response = await request(server)
        .get(ROUTES.dashboard)
        .set(COMPANY_HEADER, tenant.companyId)
        .send();

      expect(response.status).toBe(401);
    });
  });

  /* ======================================================================= */
  /* Query safety                                                            */
  /* ======================================================================= */

  describe('query safety', () => {
    it('refuses an operator smuggled into a grouping', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        `${ROUTES.topSelling}?groupBy=${encodeURIComponent('{"$ne":null}')}`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('refuses an operator smuggled into a sort', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        `${ROUTES.topCustomers}?sortBy=${encodeURIComponent('{"$where":"1"}')}`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('refuses an unknown query parameter outright', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.salesSummary, { company: 'somebody-elses-id' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      // `forbidNonWhitelisted` — a parameter the DTO does not declare cannot
      // reach a service, let alone an aggregation stage.
      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('refuses a non-numeric limit', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        withPeriod(ROUTES.topSelling, { limit: '10; drop' }),
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('refuses an out-of-range timezone offset', async () => {
      const { tenant } = await scenario();

      const response = await authed(
        'get',
        `${ROUTES.salesSummary}?preset=TODAY&tzOffsetMinutes=99999`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });
  });

  /* ======================================================================= */
  /* Index usage                                                             */
  /* ======================================================================= */

  describe('index usage', () => {
    /** Walks an explain plan for the index a stage actually chose. */
    function indexNames(plan: unknown, found: string[] = []): string[] {
      if (!isRecord(plan)) return found;
      if (typeof plan['indexName'] === 'string') found.push(plan['indexName']);
      for (const value of Object.values(plan)) {
        if (Array.isArray(value)) value.forEach((entry) => indexNames(entry, found));
        else if (isRecord(value)) indexNames(value, found);
      }
      return found;
    }

    it('serves the sales period query from the Phase 8 index', async () => {
      /*
       * The index is deliberately NOT partial. A partial index is only used when
       * the planner can prove the query satisfies its filter, and a date range
       * is a weaker guarantee than it needs — a silently declined index would
       * turn every sales report into a collection scan with no error anywhere.
       * This asserts the plan rather than trusting it.
       */
      const { tenant } = await scenario();
      const { from, to } = around();

      const explained = await saleModel
        .find({
          company: tenant.companyId,
          'fulfillment.at': { $gte: new Date(from), $lt: new Date(to) },
        })
        .explain('queryPlanner');

      expect(indexNames(explained)).toContain('company_1_fulfillment.at_1');
    });

    it('serves the returns period query from its own index', async () => {
      const { tenant } = await scenario();
      const { from, to } = around();

      const explained = await saleModel
        .find({
          company: tenant.companyId,
          'returnRecord.at': { $gte: new Date(from), $lt: new Date(to) },
        })
        .explain('queryPlanner');

      expect(indexNames(explained)).toContain('company_1_returnRecord.at_1');
    });
  });
});
