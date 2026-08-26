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
import {
  InventoryMovement,
  type InventoryMovementDocument,
} from '@/modules/inventory/schemas/inventory-movement.schema';
import { Inventory, type InventoryDocument } from '@/modules/inventory/schemas/inventory.schema';
import { TransactionService } from '@/modules/inventory/transaction.service';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';

import { SaleStatus } from './enums/sale-status.enum';
import { Customer, type CustomerDocument } from './schemas/customer.schema';
import { Sale, type SaleDocument } from './schemas/sale.schema';
import { resolveTestDatabase, dropTestDatabase } from '@/testing/test-database';

/**
 * FULFILMENT IS TRANSACTIONAL, so this suite needs a replica set — the same
 * requirement, and the same reasoning, as Phases 5 and 6. Against a standalone
 * mongod every fulfilment would refuse, and a suite that can only assert
 * refusals proves nothing about the engine.
 */
const DEFAULT_URI = 'mongodb://127.0.0.1:27018/stocker_test_sales?replicaSet=rstest';
/*
 * The database this suite drops on the way out is resolved through
 * `resolveTestDatabase`, which REFUSES any name that is not a test database.
 * Without that check, pointing the override below at a development or
 * production cluster would delete it. See `src/testing/test-database.ts`.
 */
const TEST_TARGET = resolveTestDatabase(DEFAULT_URI, 'SALES_TEST_MONGODB_URI');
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
  stockIn: '/api/v1/inventory/stock-in',
  movements: '/api/v1/inventory/movements',
} as const;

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

function errorMessage(body: unknown): string {
  if (!isRecord(body) || !isRecord(body['error'])) return '';
  return String(body['error']['message'] ?? '');
}

interface SaleItemPayload {
  id: string;
  variant: { variantId: string; sku: string; articleName: string } | null;
  quantity: number;
  unitSellingPricePaise: number;
  lineTotalPaise: number;
}

interface SalePayload {
  id: string;
  salesOrderNumber: string;
  status: string;
  customer: { id: string; name: string; isActive: boolean } | null;
  items: SaleItemPayload[];
  itemCount: number;
  totalQuantity: number;
  subtotalPaise: number;
  orderDate: string;
  notes?: string;
  fulfillment?: {
    location: string;
    by: { id: string; name: string } | null;
    at: string;
    idempotencyKey: string;
    movementIds: string[];
    notes?: string;
  };
  returnRecord?: SalePayload['fulfillment'];
}

function asSale(data: unknown): SalePayload {
  if (!isRecord(data) || typeof data['salesOrderNumber'] !== 'string') {
    throw new Error(`not a sale: ${describeValue(data)}`);
  }
  return data as unknown as SalePayload;
}

interface StockResultPayload {
  sale: SalePayload;
  inventory: { id: string; variantId: string; location: string; quantity: number }[];
  movementIds: string[];
  replayed: boolean;
}

function asStockResult(data: unknown): StockResultPayload {
  if (!isRecord(data) || !isRecord(data['sale'])) {
    throw new Error(`not a stock result: ${describeValue(data)}`);
  }
  return data as unknown as StockResultPayload;
}

interface PagePayload {
  items: unknown[];
  meta: { page: number; limit: number; total: number; totalPages: number; hasMore: boolean };
}

function asPage(data: unknown): PagePayload {
  if (!isRecord(data) || !Array.isArray(data['items']) || !isRecord(data['meta'])) {
    throw new Error(`not a paginated payload: ${describeValue(data)}`);
  }
  return data as unknown as PagePayload;
}

function asNamedId(data: unknown): string {
  if (!isRecord(data) || typeof data['id'] !== 'string') {
    throw new Error(`expected an object with an id: ${describeValue(data)}`);
  }
  return data['id'];
}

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

let keyCounter = 0;
function newKey(label = 'k'): string {
  keyCounter += 1;
  return `${label}-sale-key-${String(keyCounter).padStart(6, '0')}`;
}

describe('Sales: customers, orders, fulfilment and returns (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let customerModel: Model<CustomerDocument>;
  let saleModel: Model<SaleDocument>;
  let inventoryModel: Model<InventoryDocument>;
  let movementModel: Model<InventoryMovementDocument>;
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
    customerModel = app.get(getModelToken(Customer.name));
    saleModel = app.get(getModelToken(Sale.name));
    inventoryModel = app.get(getModelToken(Inventory.name));
    movementModel = app.get(getModelToken(InventoryMovement.name));
    transactions = app.get(TransactionService);

    if (!transactions.isSupported()) {
      throw new Error(
        `This suite needs a transaction-capable MongoDB. Detected: ${transactions.getCapability().topology}. ` +
          'See apps/api/docs/sales.md.',
      );
    }

    await Promise.all([
      customerModel.syncIndexes(),
      saleModel.syncIndexes(),
      inventoryModel.syncIndexes(),
      movementModel.syncIndexes(),
      userModel.syncIndexes(),
    ]);
  }, 180_000);

  afterAll(async () => {
    await dropTestDatabase(connection);
    await app.close();
  });

  beforeEach(async () => {
    transactions.setCapabilityForTesting({ supported: true });

    await Promise.all([
      saleModel.deleteMany({}).exec(),
      customerModel.deleteMany({}).exec(),
      movementModel.deleteMany({}).exec(),
      inventoryModel.deleteMany({}).exec(),
      connection.collection('sequence_counters').deleteMany({}),
      connection.collection('product_variants').deleteMany({}),
      connection.collection('products').deleteMany({}),
      connection.collection('categories').deleteMany({}),
      connection.collection('brands').deleteMany({}),
      connection.collection('company_memberships').deleteMany({}),
      connection.collection('companies').deleteMany({}),
      userModel.deleteMany({}).exec(),
    ]);
  });

  // -------------------------------------------------------------------------
  // Fixtures
  // -------------------------------------------------------------------------

  let emailCounter = 0;
  async function registerActor(name: string): Promise<Actor> {
    emailCounter += 1;
    const email = `${name}.${String(emailCounter)}@sales.test`;
    const fullName = `Sell ${name}`;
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
      name: `Sell ${prefix} ${String(emailCounter)}`,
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
      articleNo: `SO-${prefix.toUpperCase()}-1`,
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
      name: `${prefix} Rajesh Kumar`,
      phone: '+91 98200 55555',
      email: `rajesh@${prefix}.test`,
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

  /** A DRAFT sale. Defaults to one line of 5 at ₹4,999. */
  async function createSale(
    tenant: Tenant,
    lines?: { variant: string; quantity: number; unitSellingPricePaise: number }[],
    customerId?: string | null,
  ): Promise<SalePayload> {
    const body: Record<string, unknown> = {
      items: lines ?? [
        { variant: tenant.variantIds[0]!, quantity: 5, unitSellingPricePaise: 499900 },
      ],
    };
    if (customerId !== null) body['customer'] = customerId ?? tenant.customerId;

    const response = await authed('post', ROUTES.sales, tenant.staff, tenant.companyId).send(body);
    expect(response.status).toBe(201);
    return asSale(successData(response.body));
  }

  /** A CONFIRMED sale, ready to fulfil. */
  async function confirmedSale(
    tenant: Tenant,
    lines?: { variant: string; quantity: number; unitSellingPricePaise: number }[],
    customerId?: string | null,
  ): Promise<SalePayload> {
    const draft = await createSale(tenant, lines, customerId);
    const confirmed = await authed(
      'post',
      `${ROUTES.sales}/${draft.id}/confirm`,
      tenant.staff,
      tenant.companyId,
    ).send();
    expect(confirmed.status).toBe(200);
    return asSale(successData(confirmed.body));
  }

  function fulfil(
    tenant: Tenant,
    saleId: string,
    body: { location: InventoryLocation; idempotencyKey: string; notes?: string },
    actor: Actor = tenant.staff,
  ) {
    return authed('post', `${ROUTES.sales}/${saleId}/fulfill`, actor, tenant.companyId).send(body);
  }

  function returnSale(
    tenant: Tenant,
    saleId: string,
    body: { location: InventoryLocation; idempotencyKey: string; notes?: string },
    actor: Actor = tenant.manager,
  ) {
    return authed('post', `${ROUTES.sales}/${saleId}/return`, actor, tenant.companyId).send(body);
  }

  async function quantityAt(
    companyId: string,
    variantId: string,
    location: InventoryLocation,
  ): Promise<number> {
    const position = await inventoryModel
      .findOne({ company: companyId, variant: variantId, location })
      .exec();
    return position?.quantity ?? 0;
  }

  /* ======================================================================= */
  /* Customers                                                               */
  /* ======================================================================= */

  describe('customers', () => {
    it('creates a customer', async () => {
      const tenant = await createTenant('cust-create');

      const response = await authed(
        'post',
        ROUTES.customers,
        tenant.staff,
        tenant.companyId,
      ).send({
        name: 'Priya Sharma',
        phone: '022-1234-5678',
        email: 'Priya@Example.test',
        address: '5 Hill Road, Bandra',
      });

      expect(response.status).toBe(201);
      const customer = successData(response.body) as Record<string, unknown>;
      expect(customer['name']).toBe('Priya Sharma');
      // Normalised by the schema, so a lookup never depends on casing.
      expect(customer['email']).toBe('priya@example.test');
      expect(customer['isActive']).toBe(true);
    });

    it('ALLOWS two customers with the same name', async () => {
      // Deliberately not unique: two real people are called the same thing, and
      // refusing the second would be wrong. This is the difference from Supplier.
      const tenant = await createTenant('cust-dupe');

      for (const _ of [1, 2]) {
        const response = await authed(
          'post',
          ROUTES.customers,
          tenant.staff,
          tenant.companyId,
        ).send({ name: 'Rajesh Kumar' });
        expect(response.status).toBe(201);
      }

      expect(await customerModel.countDocuments({ name: 'Rajesh Kumar' })).toBe(2);
    });

    it('searches by name, phone and email, and filters by status', async () => {
      const tenant = await createTenant('cust-search');

      await authed('post', ROUTES.customers, tenant.staff, tenant.companyId).send({
        name: 'Anita Desai',
        phone: '9820011111',
      });
      const retired = await authed(
        'post',
        ROUTES.customers,
        tenant.staff,
        tenant.companyId,
      ).send({ name: 'Former Buyer' });
      await authed(
        'delete',
        `${ROUTES.customers}/${asNamedId(successData(retired.body))}`,
        tenant.admin,
        tenant.companyId,
      ).send();

      const byName = await authed(
        'get',
        `${ROUTES.customers}?search=anita`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(asPage(successData(byName.body)).items.length).toBe(1);

      const byPhone = await authed(
        'get',
        `${ROUTES.customers}?search=9820011111`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(asPage(successData(byPhone.body)).items.length).toBe(1);

      // `?isActive=false` must mean inactive. Phase 4 shipped the opposite once.
      const inactive = await authed(
        'get',
        `${ROUTES.customers}?isActive=false`,
        tenant.staff,
        tenant.companyId,
      ).send();
      const page = asPage(successData(inactive.body));
      expect(page.items.length).toBe(1);
      expect((page.items[0] as Record<string, unknown>)['name']).toBe('Former Buyer');
    });

    it('deactivates rather than deleting, and keeps resolving afterwards', async () => {
      const tenant = await createTenant('cust-deact');

      const deleted = await authed(
        'delete',
        `${ROUTES.customers}/${tenant.customerId}`,
        tenant.admin,
        tenant.companyId,
      ).send();
      expect(deleted.status).toBe(200);

      const stored = await customerModel.findById(tenant.customerId).exec();
      expect(stored).not.toBeNull();
      expect(stored?.isActive).toBe(false);

      const fetched = await authed(
        'get',
        `${ROUTES.customers}/${tenant.customerId}`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(fetched.status).toBe(200);
    });

    it('will not put a new sale on an inactive customer', async () => {
      const tenant = await createTenant('cust-inactive');
      await authed(
        'delete',
        `${ROUTES.customers}/${tenant.customerId}`,
        tenant.admin,
        tenant.companyId,
      ).send();

      const response = await authed('post', ROUTES.sales, tenant.staff, tenant.companyId).send({
        customer: tenant.customerId,
        items: [{ variant: tenant.variantIds[0]!, quantity: 1, unitSellingPricePaise: 100 }],
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.CUSTOMER_INACTIVE);
    });

    it('hides another company’s customer behind NOT_FOUND', async () => {
      const a = await createTenant('cust-x-a');
      const b = await createTenant('cust-x-b');

      const response = await authed(
        'get',
        `${ROUTES.customers}/${b.customerId}`,
        a.staff,
        a.companyId,
      ).send();

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.CUSTOMER_NOT_FOUND);
    });

    it('enforces permissions per role', async () => {
      const tenant = await createTenant('cust-rbac');

      // STAFF may read, create and update — customers are shop-floor work.
      expect(
        (await authed('get', ROUTES.customers, tenant.staff, tenant.companyId).send()).status,
      ).toBe(200);
      const created = await authed(
        'post',
        ROUTES.customers,
        tenant.staff,
        tenant.companyId,
      ).send({ name: 'Staff Created' });
      expect(created.status).toBe(201);

      // But not deactivate — that stays with ADMIN.
      const deleted = await authed(
        'delete',
        `${ROUTES.customers}/${asNamedId(successData(created.body))}`,
        tenant.manager,
        tenant.companyId,
      ).send();
      expect(deleted.status).toBe(403);
    });

    it('exposes a customer’s purchase history, scoped and paginated', async () => {
      const tenant = await createTenant('cust-history');
      await createSale(tenant);
      await createSale(tenant);
      // A walk-in sale must NOT appear under any customer.
      await createSale(tenant, undefined, null);

      const history = await authed(
        'get',
        `${ROUTES.customers}/${tenant.customerId}/sales`,
        tenant.staff,
        tenant.companyId,
      ).send();

      expect(history.status).toBe(200);
      expect(asPage(successData(history.body)).meta.total).toBe(2);
    });

    it('answers NOT_FOUND for a foreign customer’s history rather than an empty page', async () => {
      // An empty page would read as "this customer has bought nothing" when the
      // truth is "no such customer here".
      const a = await createTenant('hist-x-a');
      const b = await createTenant('hist-x-b');

      const response = await authed(
        'get',
        `${ROUTES.customers}/${b.customerId}/sales`,
        a.staff,
        a.companyId,
      ).send();

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.CUSTOMER_NOT_FOUND);
    });
  });

  /* ======================================================================= */
  /* Sales: creation and the state machine                                   */
  /* ======================================================================= */

  describe('sales', () => {
    it('creates a draft with a server-computed subtotal and a sale number', async () => {
      const tenant = await createTenant('sale-create');

      const sale = await createSale(tenant, [
        { variant: tenant.variantIds[0]!, quantity: 3, unitSellingPricePaise: 149950 },
        { variant: tenant.variantIds[1]!, quantity: 2, unitSellingPricePaise: 99900 },
      ]);

      expect(sale.status).toBe(SaleStatus.DRAFT);
      expect(sale.salesOrderNumber).toMatch(/^SO-\d{4}-\d{6}$/);
      // 3 × 149950 + 2 × 99900 = 449850 + 199800
      expect(sale.subtotalPaise).toBe(649_650);
      expect(sale.items[0]!.lineTotalPaise).toBe(449_850);
      expect(sale.totalQuantity).toBe(5);
      expect(sale.customer?.id).toBe(tenant.customerId);
    });

    it('supports a walk-in sale with no customer', async () => {
      const tenant = await createTenant('sale-walkin');
      const sale = await createSale(tenant, undefined, null);

      expect(sale.customer).toBeNull();
      // Stored as ABSENT, not null, so the sparse customer index excludes it.
      const stored = await saleModel.findById(sale.id).exec();
      expect(stored?.customer).toBeUndefined();
    });

    it('computes money in integer paise without float error', async () => {
      const tenant = await createTenant('sale-money');

      // ₹19.99 × 3, ₹0.10 × 7, ₹199.50 × 2 — each a classic float trap.
      const sale = await createSale(tenant, [
        { variant: tenant.variantIds[0]!, quantity: 3, unitSellingPricePaise: 1999 },
        { variant: tenant.variantIds[1]!, quantity: 7, unitSellingPricePaise: 10 },
        { variant: tenant.variantIds[2]!, quantity: 2, unitSellingPricePaise: 19950 },
      ]);

      expect(sale.items[0]!.lineTotalPaise).toBe(5997);
      expect(sale.items[1]!.lineTotalPaise).toBe(70);
      expect(sale.items[2]!.lineTotalPaise).toBe(39900);
      expect(sale.subtotalPaise).toBe(45_967);
      // The whole point: an exact integer, not 45966.999999999996.
      expect(Number.isInteger(sale.subtotalPaise)).toBe(true);
    });

    it('ignores a client-supplied subtotal and status', async () => {
      const tenant = await createTenant('sale-notrust');

      const response = await authed('post', ROUTES.sales, tenant.staff, tenant.companyId).send({
        items: [{ variant: tenant.variantIds[0]!, quantity: 1, unitSellingPricePaise: 100 }],
        subtotalPaise: 999_999,
        status: SaleStatus.FULFILLED,
      });

      // `forbidNonWhitelisted` rejects fields the DTO does not declare, which is
      // the point: there is no way to write a status or a total.
      expect(response.status).toBe(400);
    });

    it('numbers sales sequentially per company', async () => {
      const tenant = await createTenant('sale-number');
      const first = await createSale(tenant);
      const second = await createSale(tenant);

      const year = new Date().getUTCFullYear();
      expect(first.salesOrderNumber).toBe(`SO-${String(year)}-000001`);
      expect(second.salesOrderNumber).toBe(`SO-${String(year)}-000002`);
    });

    it('rejects an empty sale and a duplicated variant', async () => {
      const tenant = await createTenant('sale-invalid');

      const empty = await authed('post', ROUTES.sales, tenant.staff, tenant.companyId).send({
        items: [],
      });
      expect(empty.status).toBe(400);

      const duplicate = await authed('post', ROUTES.sales, tenant.staff, tenant.companyId).send({
        items: [
          { variant: tenant.variantIds[0]!, quantity: 1, unitSellingPricePaise: 100 },
          { variant: tenant.variantIds[0]!, quantity: 2, unitSellingPricePaise: 100 },
        ],
      });
      expect(duplicate.status).toBe(400);
      expect(errorCode(duplicate.body)).toBe(ErrorCode.SALE_ITEM_DUPLICATE);
    });

    it('rejects a foreign customer and a foreign variant', async () => {
      const a = await createTenant('sale-x-a');
      const b = await createTenant('sale-x-b');

      const foreignCustomer = await authed('post', ROUTES.sales, a.staff, a.companyId).send({
        customer: b.customerId,
        items: [{ variant: a.variantIds[0]!, quantity: 1, unitSellingPricePaise: 100 }],
      });
      expect(foreignCustomer.status).toBe(404);
      expect(errorCode(foreignCustomer.body)).toBe(ErrorCode.CUSTOMER_NOT_FOUND);

      const foreignVariant = await authed('post', ROUTES.sales, a.staff, a.companyId).send({
        items: [{ variant: b.variantIds[0]!, quantity: 1, unitSellingPricePaise: 100 }],
      });
      expect(foreignVariant.status).toBe(404);
      expect(errorCode(foreignVariant.body)).toBe(ErrorCode.VARIANT_NOT_FOUND);
    });

    it('rejects an order date in the future but allows back-dating', async () => {
      const tenant = await createTenant('sale-dates');

      const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      const rejected = await authed('post', ROUTES.sales, tenant.staff, tenant.companyId).send({
        items: [{ variant: tenant.variantIds[0]!, quantity: 1, unitSellingPricePaise: 100 }],
        orderDate: future,
      });
      expect(rejected.status).toBe(400);

      const past = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();
      const accepted = await authed('post', ROUTES.sales, tenant.staff, tenant.companyId).send({
        items: [{ variant: tenant.variantIds[0]!, quantity: 1, unitSellingPricePaise: 100 }],
        orderDate: past,
      });
      expect(accepted.status).toBe(201);
    });

    it('edits a draft and recomputes the subtotal', async () => {
      const tenant = await createTenant('sale-edit');
      const draft = await createSale(tenant);

      const updated = await authed(
        'patch',
        `${ROUTES.sales}/${draft.id}`,
        tenant.staff,
        tenant.companyId,
      ).send({
        items: [{ variant: tenant.variantIds[1]!, quantity: 4, unitSellingPricePaise: 250000 }],
        notes: 'Customer changed their mind',
      });

      expect(updated.status).toBe(200);
      const sale = asSale(successData(updated.body));
      expect(sale.subtotalPaise).toBe(1_000_000);
      expect(sale.items.length).toBe(1);
      // The number never changes — it is what the customer was told.
      expect(sale.salesOrderNumber).toBe(draft.salesOrderNumber);
    });

    it('clears the customer when null is sent, making it a walk-in', async () => {
      const tenant = await createTenant('sale-clear-cust');
      const draft = await createSale(tenant);
      expect(draft.customer).not.toBeNull();

      const updated = await authed(
        'patch',
        `${ROUTES.sales}/${draft.id}`,
        tenant.staff,
        tenant.companyId,
      ).send({ customer: null });

      expect(updated.status).toBe(200);
      expect(asSale(successData(updated.body)).customer).toBeNull();
      const stored = await saleModel.findById(draft.id).exec();
      expect(stored?.customer).toBeUndefined();
    });

    it('confirms a draft WITHOUT touching stock', async () => {
      // The central decision of Phase 7.
      const tenant = await createTenant('sale-confirm');
      await stockUp(tenant, tenant.variantIds[0]!, 20);

      const sale = await confirmedSale(tenant);
      expect(sale.status).toBe(SaleStatus.CONFIRMED);

      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.SHOP))
        .toBe(20);
      // Only the setup stock-in, no SALE movement.
      expect(await movementModel.countDocuments({ type: MovementType.SALE })).toBe(0);
    });

    it('locks a sale commercially once confirmed', async () => {
      const tenant = await createTenant('sale-locked');
      const sale = await confirmedSale(tenant);

      const edit = await authed(
        'patch',
        `${ROUTES.sales}/${sale.id}`,
        tenant.staff,
        tenant.companyId,
      ).send({ items: [{ variant: tenant.variantIds[0]!, quantity: 99, unitSellingPricePaise: 1 }] });

      expect(edit.status).toBe(409);
      expect(errorCode(edit.body)).toBe(ErrorCode.SALE_INVALID_STATUS);

      const stored = await saleModel.findById(sale.id).exec();
      expect(stored?.items[0]?.quantity).toBe(5);
    });

    it('refuses to confirm a sale whose customer was deactivated meanwhile', async () => {
      const tenant = await createTenant('sale-cust-off');
      const draft = await createSale(tenant);

      await authed(
        'delete',
        `${ROUTES.customers}/${tenant.customerId}`,
        tenant.admin,
        tenant.companyId,
      ).send();

      const confirmed = await authed(
        'post',
        `${ROUTES.sales}/${draft.id}/confirm`,
        tenant.staff,
        tenant.companyId,
      ).send();

      expect(confirmed.status).toBe(409);
      expect(errorCode(confirmed.body)).toBe(ErrorCode.CUSTOMER_INACTIVE);
    });

    it('walks the whole state machine, and refuses every invalid transition', async () => {
      const tenant = await createTenant('sale-machine');
      await stockUp(tenant, tenant.variantIds[0]!, 100);

      // DRAFT -> FULFILLED is refused: a draft is not an agreement.
      const draft = await createSale(tenant);
      const earlyFulfil = await fulfil(tenant, draft.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('early'),
      });
      expect(earlyFulfil.status).toBe(409);
      expect(errorCode(earlyFulfil.body)).toBe(ErrorCode.SALE_INVALID_STATUS);

      // DRAFT -> CANCELLED, and then nothing further.
      const cancelled = await createSale(tenant);
      const cancelledOk = await authed(
        'post',
        `${ROUTES.sales}/${cancelled.id}/cancel`,
        tenant.manager,
        tenant.companyId,
      ).send();
      expect(cancelledOk.status).toBe(200);
      expect(asSale(successData(cancelledOk.body)).status).toBe(SaleStatus.CANCELLED);

      for (const action of ['confirm', 'fulfill', 'return'] as const) {
        const body =
          action === 'confirm'
            ? {}
            : { location: InventoryLocation.SHOP, idempotencyKey: newKey(`after-cancel-${action}`) };
        const actor = action === 'return' ? tenant.manager : tenant.staff;
        const response = await authed(
          'post',
          `${ROUTES.sales}/${cancelled.id}/${action}`,
          actor,
          tenant.companyId,
        ).send(body);
        expect(response.status).toBe(409);
      }

      // CONFIRMED -> CANCELLED is allowed.
      const confirmed = await confirmedSale(tenant);
      const cancelConfirmed = await authed(
        'post',
        `${ROUTES.sales}/${confirmed.id}/cancel`,
        tenant.manager,
        tenant.companyId,
      ).send();
      expect(cancelConfirmed.status).toBe(200);

      // FULFILLED cannot be cancelled — the goods have gone.
      const fulfilled = await confirmedSale(tenant);
      await fulfil(tenant, fulfilled.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('machine-fulfil'),
      });
      const cancelFulfilled = await authed(
        'post',
        `${ROUTES.sales}/${fulfilled.id}/cancel`,
        tenant.manager,
        tenant.companyId,
      ).send();
      expect(cancelFulfilled.status).toBe(409);

      // FULFILLED -> RETURNED, then nothing further.
      const returned = await returnSale(tenant, fulfilled.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('machine-return'),
      });
      expect(returned.status).toBe(200);

      const returnAgain = await returnSale(tenant, fulfilled.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('machine-return-2'),
      });
      expect(returnAgain.status).toBe(409);

      const fulfilAgain = await fulfil(tenant, fulfilled.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('machine-fulfil-2'),
      });
      expect(fulfilAgain.status).toBe(409);
    });

    it('lists, searches by number and customer, and filters by status', async () => {
      const tenant = await createTenant('sale-list');
      const draft = await createSale(tenant);
      const confirmed = await confirmedSale(tenant);

      const byNumber = await authed(
        'get',
        `${ROUTES.sales}?search=${draft.salesOrderNumber}`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(asPage(successData(byNumber.body)).items.length).toBe(1);

      const byCustomer = await authed(
        'get',
        `${ROUTES.sales}?search=Rajesh`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(asPage(successData(byCustomer.body)).items.length).toBe(2);

      const byStatus = await authed(
        'get',
        `${ROUTES.sales}?status=${SaleStatus.CONFIRMED}`,
        tenant.staff,
        tenant.companyId,
      ).send();
      const page = asPage(successData(byStatus.body));
      expect(page.items.length).toBe(1);
      expect((page.items[0] as Record<string, unknown>)['id']).toBe(confirmed.id);
    });

    it('rejects an arbitrary sort value and an excessive page size', async () => {
      const tenant = await createTenant('sale-guards');

      const badSort = await authed(
        'get',
        `${ROUTES.sales}?sort=${encodeURIComponent('{"$where":"1"}')}`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(badSort.status).toBe(400);

      const badLimit = await authed(
        'get',
        `${ROUTES.sales}?limit=5000`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(badLimit.status).toBe(400);
    });

    it('hides another company’s sale behind NOT_FOUND', async () => {
      const a = await createTenant('sale-iso-a');
      const b = await createTenant('sale-iso-b');
      const sale = await createSale(b);

      const fetched = await authed('get', `${ROUTES.sales}/${sale.id}`, a.staff, a.companyId).send();
      expect(fetched.status).toBe(404);
      expect(errorCode(fetched.body)).toBe(ErrorCode.SALE_NOT_FOUND);

      const listed = await authed('get', ROUTES.sales, a.staff, a.companyId).send();
      expect(asPage(successData(listed.body)).items.length).toBe(0);
    });

    it('enforces permissions per operation', async () => {
      const tenant = await createTenant('sale-rbac');
      await stockUp(tenant, tenant.variantIds[0]!, 50);
      const sale = await confirmedSale(tenant);

      // STAFF owns the sale end to end: create, confirm, fulfil.
      const fulfilled = await fulfil(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('rbac-fulfil'),
      });
      expect(fulfilled.status).toBe(200);

      // But NOT the reversals.
      const returned = await returnSale(
        tenant,
        sale.id,
        { location: InventoryLocation.SHOP, idempotencyKey: newKey('rbac-return') },
        tenant.staff,
      );
      expect(returned.status).toBe(403);

      const other = await confirmedSale(tenant);
      const cancelled = await authed(
        'post',
        `${ROUTES.sales}/${other.id}/cancel`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(cancelled.status).toBe(403);
    });
  });

  /* ======================================================================= */
  /* Fulfilment                                                              */
  /* ======================================================================= */

  describe('fulfilment', () => {
    it('issues stock, writes SALE movements and marks the sale fulfilled', async () => {
      const tenant = await createTenant('ful-basic');
      await stockUp(tenant, tenant.variantIds[0]!, 20);
      const sale = await confirmedSale(tenant);

      const response = await fulfil(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('basic'),
        notes: 'Handed over at the counter',
      });

      expect(response.status).toBe(200);
      const result = asStockResult(successData(response.body));

      expect(result.replayed).toBe(false);
      expect(result.sale.status).toBe(SaleStatus.FULFILLED);
      expect(result.sale.fulfillment?.location).toBe(InventoryLocation.SHOP);
      expect(result.sale.fulfillment?.by?.id).toBe(tenant.staff.userId);
      expect(result.movementIds.length).toBe(1);

      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.SHOP))
        .toBe(15);

      const movements = await movementModel.find({ type: MovementType.SALE }).exec();
      expect(movements.length).toBe(1);
      expect(movements[0]!.referenceType).toBe('SALE');
      expect(movements[0]!.referenceId?.toString()).toBe(sale.id);
      expect(movements[0]!.inventoryBefore).toBe(20);
      expect(movements[0]!.inventoryAfter).toBe(15);
      // A selling price must never be written to a COST field.
      expect(movements[0]!.unitCostPaise).toBeUndefined();
      expect(movements[0]!.idempotencyKey.startsWith('sof_')).toBe(true);
    });

    it('fulfils a MULTI-LINE sale, one movement per line', async () => {
      // The case a single shared idempotency key would have broken: every line
      // writes a movement of type SALE, and the ledger index is
      // (company, idempotencyKey, type).
      const tenant = await createTenant('ful-multi');
      for (const variantId of tenant.variantIds) await stockUp(tenant, variantId, 30);

      const sale = await confirmedSale(tenant, [
        { variant: tenant.variantIds[0]!, quantity: 5, unitSellingPricePaise: 100 },
        { variant: tenant.variantIds[1]!, quantity: 10, unitSellingPricePaise: 200 },
        { variant: tenant.variantIds[2]!, quantity: 2, unitSellingPricePaise: 300 },
      ]);

      const response = await fulfil(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('multi'),
      });

      expect(response.status).toBe(200);
      const result = asStockResult(successData(response.body));
      expect(result.movementIds.length).toBe(3);

      const movements = await movementModel.find({ type: MovementType.SALE }).exec();
      expect(movements.length).toBe(3);
      // Every line got its OWN key, all distinct.
      expect(new Set(movements.map((m) => m.idempotencyKey)).size).toBe(3);

      for (const [index, expected] of [25, 20, 28].entries()) {
        expect(
          await quantityAt(tenant.companyId, tenant.variantIds[index]!, InventoryLocation.SHOP),
        ).toBe(expected);
      }
    });

    it('rejects the WHOLE fulfilment when one line is short — no partial', async () => {
      const tenant = await createTenant('ful-partial');
      await stockUp(tenant, tenant.variantIds[0]!, 100);
      await stockUp(tenant, tenant.variantIds[1]!, 100);
      // The third has only 1.
      await stockUp(tenant, tenant.variantIds[2]!, 1);

      const sale = await confirmedSale(tenant, [
        { variant: tenant.variantIds[0]!, quantity: 5, unitSellingPricePaise: 100 },
        { variant: tenant.variantIds[1]!, quantity: 10, unitSellingPricePaise: 100 },
        { variant: tenant.variantIds[2]!, quantity: 8, unitSellingPricePaise: 100 },
      ]);

      const response = await fulfil(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('short'),
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.INSUFFICIENT_STOCK);
      // The message names the failing line, not just "not enough stock".
      expect(errorMessage(response.body)).toContain('8');

      // NOTHING moved — not even the two lines that would have fitted.
      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.SHOP))
        .toBe(100);
      expect(await quantityAt(tenant.companyId, tenant.variantIds[1]!, InventoryLocation.SHOP))
        .toBe(100);
      expect(await quantityAt(tenant.companyId, tenant.variantIds[2]!, InventoryLocation.SHOP))
        .toBe(1);
      expect(await movementModel.countDocuments({ type: MovementType.SALE })).toBe(0);

      const stored = await saleModel.findById(sale.id).exec();
      expect(stored?.status).toBe(SaleStatus.CONFIRMED);
      expect(stored?.fulfillment).toBeUndefined();
    });

    it('fulfils from the location asked for, not another one', async () => {
      const tenant = await createTenant('ful-location');
      await stockUp(tenant, tenant.variantIds[0]!, 3, InventoryLocation.SHOP);
      await stockUp(tenant, tenant.variantIds[0]!, 50, InventoryLocation.GODOWN);

      const sale = await confirmedSale(tenant, [
        { variant: tenant.variantIds[0]!, quantity: 10, unitSellingPricePaise: 100 },
      ]);

      // The shop has 3; the godown has 50. Asking the shop must fail.
      const fromShop = await fulfil(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('loc-shop'),
      });
      expect(fromShop.status).toBe(409);
      expect(errorCode(fromShop.body)).toBe(ErrorCode.INSUFFICIENT_STOCK);

      const fromGodown = await fulfil(tenant, sale.id, {
        location: InventoryLocation.GODOWN,
        idempotencyKey: newKey('loc-godown'),
      });
      expect(fromGodown.status).toBe(200);

      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.SHOP))
        .toBe(3);
      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.GODOWN))
        .toBe(40);
    });

    it('refuses to fulfil a variant retired after confirmation', async () => {
      const tenant = await createTenant('ful-variant-off');
      await stockUp(tenant, tenant.variantIds[0]!, 20);
      const sale = await confirmedSale(tenant);

      await authed(
        'delete',
        `${ROUTES.products}/${tenant.productId}/variants/${tenant.variantIds[0]!}`,
        tenant.admin,
        tenant.companyId,
      ).send();

      const response = await fulfil(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('retired'),
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.VARIANT_INACTIVE);
      // Nothing half-applied.
      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.SHOP))
        .toBe(20);
      const stored = await saleModel.findById(sale.id).exec();
      expect(stored?.status).toBe(SaleStatus.CONFIRMED);
    });

    it('refuses every fulfilment when transactions are unavailable, but keeps reads working', async () => {
      const tenant = await createTenant('ful-notx');
      await stockUp(tenant, tenant.variantIds[0]!, 20);
      const sale = await confirmedSale(tenant);

      transactions.setCapabilityForTesting({ supported: false });

      const response = await fulfil(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('notx'),
      });

      expect(response.status).toBe(503);
      expect(errorCode(response.body)).toBe(ErrorCode.TRANSACTION_UNAVAILABLE);
      expect(await movementModel.countDocuments({ type: MovementType.SALE })).toBe(0);
      const stored = await saleModel.findById(sale.id).exec();
      expect(stored?.status).toBe(SaleStatus.CONFIRMED);

      // Reads still work.
      expect(
        (await authed('get', ROUTES.sales, tenant.staff, tenant.companyId).send()).status,
      ).toBe(200);
      expect(
        (await authed('get', `${ROUTES.sales}/${sale.id}`, tenant.staff, tenant.companyId).send())
          .status,
      ).toBe(200);
    });
  });

  /* ======================================================================= */
  /* Returns                                                                 */
  /* ======================================================================= */

  describe('returns', () => {
    it('puts the stock back and writes RETURN movements', async () => {
      const tenant = await createTenant('ret-basic');
      await stockUp(tenant, tenant.variantIds[0]!, 20);
      const sale = await confirmedSale(tenant);

      await fulfil(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('ret-ful'),
      });
      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.SHOP))
        .toBe(15);

      const response = await returnSale(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('ret'),
        notes: 'Wrong size',
      });

      expect(response.status).toBe(200);
      const result = asStockResult(successData(response.body));
      expect(result.sale.status).toBe(SaleStatus.RETURNED);
      expect(result.sale.returnRecord?.by?.id).toBe(tenant.manager.userId);

      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.SHOP))
        .toBe(20);

      const movements = await movementModel.find({ type: MovementType.RETURN }).exec();
      expect(movements.length).toBe(1);
      expect(movements[0]!.referenceType).toBe('SALE');
      expect(movements[0]!.referenceId?.toString()).toBe(sale.id);
      expect(movements[0]!.idempotencyKey.startsWith('sor_')).toBe(true);
    });

    it('returns to a DIFFERENT location from the one it left', async () => {
      const tenant = await createTenant('ret-location');
      await stockUp(tenant, tenant.variantIds[0]!, 20, InventoryLocation.SHOP);
      const sale = await confirmedSale(tenant);

      await fulfil(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('rl-ful'),
      });
      const returned = await returnSale(tenant, sale.id, {
        location: InventoryLocation.GODOWN,
        idempotencyKey: newKey('rl-ret'),
      });

      expect(returned.status).toBe(200);
      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.SHOP))
        .toBe(15);
      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.GODOWN))
        .toBe(5);
      // Both locations are on the record, so the movement is explicable.
      const stored = await saleModel.findById(sale.id).exec();
      expect(stored?.fulfillment?.location).toBe(InventoryLocation.SHOP);
      expect(stored?.returnRecord?.location).toBe(InventoryLocation.GODOWN);
    });

    it('ACCEPTS a return of a variant retired since the sale', async () => {
      // Refusing would strand a customer holding goods this company sold them,
      // and would make RETURNED unreachable for any discontinued product.
      const tenant = await createTenant('ret-retired');
      await stockUp(tenant, tenant.variantIds[0]!, 20);
      const sale = await confirmedSale(tenant);

      await fulfil(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('rr-ful'),
      });

      await authed(
        'delete',
        `${ROUTES.products}/${tenant.productId}/variants/${tenant.variantIds[0]!}`,
        tenant.admin,
        tenant.companyId,
      ).send();

      const returned = await returnSale(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('rr-ret'),
      });

      expect(returned.status).toBe(200);
      expect(asStockResult(successData(returned.body)).sale.status).toBe(SaleStatus.RETURNED);
      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.SHOP))
        .toBe(20);
    });

    it('refuses to return a sale that was never fulfilled', async () => {
      const tenant = await createTenant('ret-unfulfilled');
      const sale = await confirmedSale(tenant);

      const response = await returnSale(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('ret-early'),
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.SALE_INVALID_STATUS);
      expect(await movementModel.countDocuments({ type: MovementType.RETURN })).toBe(0);
    });
  });

  /* ======================================================================= */
  /* Idempotency                                                             */
  /* ======================================================================= */

  describe('idempotency', () => {
    it('replays the same key with the same payload without issuing twice', async () => {
      const tenant = await createTenant('idem-replay');
      await stockUp(tenant, tenant.variantIds[0]!, 20);
      const sale = await confirmedSale(tenant);
      const key = newKey('replay');
      const body = { location: InventoryLocation.SHOP, idempotencyKey: key };

      const first = await fulfil(tenant, sale.id, body);
      expect(first.status).toBe(200);
      expect(asStockResult(successData(first.body)).replayed).toBe(false);

      const second = await fulfil(tenant, sale.id, body);
      expect(second.status).toBe(200);
      expect(asStockResult(successData(second.body)).replayed).toBe(true);

      // Applied exactly once.
      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.SHOP))
        .toBe(15);
      expect(await movementModel.countDocuments({ type: MovementType.SALE })).toBe(1);
    });

    it('replays when only the note changed', async () => {
      const tenant = await createTenant('idem-notes');
      await stockUp(tenant, tenant.variantIds[0]!, 20);
      const sale = await confirmedSale(tenant);
      const key = newKey('notes');

      const first = await fulfil(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: key,
        notes: 'first wording',
      });
      expect(first.status).toBe(200);

      const second = await fulfil(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: key,
        notes: 'tidied wording',
      });
      expect(second.status).toBe(200);
      expect(asStockResult(successData(second.body)).replayed).toBe(true);
      expect(await movementModel.countDocuments({ type: MovementType.SALE })).toBe(1);
    });

    it('refuses the same key with a different location', async () => {
      const tenant = await createTenant('idem-conflict');
      await stockUp(tenant, tenant.variantIds[0]!, 20, InventoryLocation.SHOP);
      await stockUp(tenant, tenant.variantIds[0]!, 20, InventoryLocation.GODOWN);
      const sale = await confirmedSale(tenant);
      const key = newKey('conflict');

      await fulfil(tenant, sale.id, { location: InventoryLocation.SHOP, idempotencyKey: key });

      const changed = await fulfil(tenant, sale.id, {
        location: InventoryLocation.GODOWN,
        idempotencyKey: key,
      });
      expect(changed.status).toBe(409);
      expect(errorCode(changed.body)).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);
    });

    it('refuses a key already used on a DIFFERENT sale', async () => {
      const tenant = await createTenant('idem-cross-sale');
      await stockUp(tenant, tenant.variantIds[0]!, 100);
      const first = await confirmedSale(tenant);
      const second = await confirmedSale(tenant);
      const key = newKey('cross');

      const ok = await fulfil(tenant, first.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: key,
      });
      expect(ok.status).toBe(200);

      // The same key on another sale is reuse, NOT a replay — reporting success
      // here would claim stock moved for a sale that never shipped.
      const reused = await fulfil(tenant, second.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: key,
      });
      expect(reused.status).toBe(409);
      expect(errorCode(reused.body)).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);

      const stored = await saleModel.findById(second.id).exec();
      expect(stored?.status).toBe(SaleStatus.CONFIRMED);
      expect(await movementModel.countDocuments({ type: MovementType.SALE })).toBe(1);
    });

    it('refuses a fulfilment key later reused for a return', async () => {
      const tenant = await createTenant('idem-cross-op');
      await stockUp(tenant, tenant.variantIds[0]!, 20);
      const sale = await confirmedSale(tenant);
      const key = newKey('shared-op');

      await fulfil(tenant, sale.id, { location: InventoryLocation.SHOP, idempotencyKey: key });

      const returned = await returnSale(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: key,
      });
      expect(returned.status).toBe(409);
      expect(errorCode(returned.body)).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);
    });

    it('replays a return too', async () => {
      const tenant = await createTenant('idem-return');
      await stockUp(tenant, tenant.variantIds[0]!, 20);
      const sale = await confirmedSale(tenant);
      await fulfil(tenant, sale.id, {
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('ir-ful'),
      });

      const key = newKey('ir-ret');
      const body = { location: InventoryLocation.SHOP, idempotencyKey: key };

      const first = await returnSale(tenant, sale.id, body);
      expect(first.status).toBe(200);
      const second = await returnSale(tenant, sale.id, body);
      expect(second.status).toBe(200);
      expect(asStockResult(successData(second.body)).replayed).toBe(true);

      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.SHOP))
        .toBe(20);
      expect(await movementModel.countDocuments({ type: MovementType.RETURN })).toBe(1);
    });

    it('scopes keys per company, so two tenants may use the same one', async () => {
      const a = await createTenant('idem-t-a');
      const b = await createTenant('idem-t-b');
      const key = 'shared-tenant-key-000001';

      for (const tenant of [a, b]) {
        await stockUp(tenant, tenant.variantIds[0]!, 20);
        const sale = await confirmedSale(tenant);
        const response = await fulfil(tenant, sale.id, {
          location: InventoryLocation.SHOP,
          idempotencyKey: key,
        });
        expect(response.status).toBe(200);
        expect(asStockResult(successData(response.body)).replayed).toBe(false);
      }
    });

    it('refuses a client key in the server’s reserved namespaces', async () => {
      const tenant = await createTenant('idem-reserved');

      for (const prefix of ['sof_', 'sor_', 'rcpt_']) {
        const response = await authed(
          'post',
          ROUTES.stockIn,
          tenant.staff,
          tenant.companyId,
        ).send({
          variant: tenant.variantIds[0]!,
          location: InventoryLocation.SHOP,
          quantity: 1,
          idempotencyKey: `${prefix}deadbeefdeadbeefdeadbeef_cafebabecafebabecafebabe`,
        });
        expect(response.status).toBe(400);
      }
    });
  });

  /* ======================================================================= */
  /* Concurrency                                                             */
  /* ======================================================================= */

  describe('concurrency', () => {
    it('five concurrent identical fulfilments apply exactly once, and ALL succeed', async () => {
      // The critical case: the loser of the race must REPLAY, not receive a
      // conflict. A 409 here would be indistinguishable from a real failure.
      const tenant = await createTenant('conc-same-key');
      await stockUp(tenant, tenant.variantIds[0]!, 20);
      const sale = await confirmedSale(tenant);
      const body = { location: InventoryLocation.SHOP, idempotencyKey: newKey('conc-identical') };

      const responses = await Promise.all(
        Array.from({ length: 5 }, () => fulfil(tenant, sale.id, body)),
      );

      for (const response of responses) {
        expect(response.status).toBe(200);
      }
      const applied = responses.filter(
        (response) => !asStockResult(successData(response.body)).replayed,
      );
      expect(applied.length).toBe(1);

      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.SHOP))
        .toBe(15);
      expect(await movementModel.countDocuments({ type: MovementType.SALE })).toBe(1);
    });

    it('two sales racing for limited stock: one fulfils, one fails, never negative', async () => {
      // The section 26 scenario, exactly: available 10, wanting 7 and 6.
      const tenant = await createTenant('conc-stock');
      await stockUp(tenant, tenant.variantIds[0]!, 10);

      const saleA = await confirmedSale(tenant, [
        { variant: tenant.variantIds[0]!, quantity: 7, unitSellingPricePaise: 100 },
      ]);
      const saleB = await confirmedSale(tenant, [
        { variant: tenant.variantIds[0]!, quantity: 6, unitSellingPricePaise: 100 },
      ]);

      const [a, b] = await Promise.all([
        fulfil(tenant, saleA.id, {
          location: InventoryLocation.SHOP,
          idempotencyKey: newKey('race-a'),
        }),
        fulfil(tenant, saleB.id, {
          location: InventoryLocation.SHOP,
          idempotencyKey: newKey('race-b'),
        }),
      ]);

      const statuses = [a.status, b.status].sort();
      expect(statuses).toEqual([200, 409]);

      const failed = a.status === 409 ? a : b;
      expect(errorCode(failed.body)).toBe(ErrorCode.INSUFFICIENT_STOCK);

      const remaining = await quantityAt(
        tenant.companyId,
        tenant.variantIds[0]!,
        InventoryLocation.SHOP,
      );
      // Exactly one of them went through: 10-7=3 or 10-6=4. Never negative.
      expect([3, 4]).toContain(remaining);
      expect(remaining).toBeGreaterThanOrEqual(0);
      expect(await movementModel.countDocuments({ type: MovementType.SALE })).toBe(1);
    });

    it('the same sale fulfilled concurrently with DIFFERENT keys applies once', async () => {
      const tenant = await createTenant('conc-diff-key');
      await stockUp(tenant, tenant.variantIds[0]!, 100);
      const sale = await confirmedSale(tenant);

      const responses = await Promise.all(
        Array.from({ length: 4 }, () =>
          fulfil(tenant, sale.id, {
            location: InventoryLocation.SHOP,
            idempotencyKey: newKey('diff'),
          }),
        ),
      );

      // Different keys are different intents, so only ONE may win — the rest are
      // told the sale is already fulfilled rather than replayed.
      expect(responses.filter((r) => r.status === 200).length).toBe(1);
      expect(responses.filter((r) => r.status === 409).length).toBe(3);

      expect(await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.SHOP))
        .toBe(95);
      expect(await movementModel.countDocuments({ type: MovementType.SALE })).toBe(1);
    });

    it('concurrent sale creation produces distinct numbers', async () => {
      const tenant = await createTenant('conc-numbers');

      const responses = await Promise.all(
        Array.from({ length: 8 }, () =>
          authed('post', ROUTES.sales, tenant.staff, tenant.companyId).send({
            items: [{ variant: tenant.variantIds[0]!, quantity: 1, unitSellingPricePaise: 100 }],
          }),
        ),
      );

      for (const response of responses) {
        expect(response.status).toBe(201);
      }
      const numbers = responses.map((r) => asSale(successData(r.body)).salesOrderNumber);
      // The whole reason for an atomic counter rather than count-and-add-one.
      expect(new Set(numbers).size).toBe(8);
    });

    it('keeps the ledger reconciled with stock after a fulfilment storm', async () => {
      const tenant = await createTenant('conc-reconcile');
      await stockUp(tenant, tenant.variantIds[0]!, 60);

      const sales = [];
      for (let i = 0; i < 10; i += 1) {
        sales.push(
          await confirmedSale(tenant, [
            { variant: tenant.variantIds[0]!, quantity: 5, unitSellingPricePaise: 100 },
          ]),
        );
      }

      await Promise.all(
        sales.map((sale) =>
          fulfil(tenant, sale.id, {
            location: InventoryLocation.SHOP,
            idempotencyKey: newKey('storm'),
          }),
        ),
      );

      const fulfilled = await saleModel.countDocuments({ status: SaleStatus.FULFILLED });
      const movements = await movementModel.find({ type: MovementType.SALE }).exec();
      const issued = movements.reduce((sum, movement) => sum + movement.quantity, 0);
      const onHand = await quantityAt(
        tenant.companyId,
        tenant.variantIds[0]!,
        InventoryLocation.SHOP,
      );

      // Whatever interleaving occurred, three totals must agree exactly.
      expect(movements.length).toBe(fulfilled);
      expect(issued).toBe(fulfilled * 5);
      expect(onHand).toBe(60 - issued);
      expect(onHand).toBeGreaterThanOrEqual(0);
      // 60 units, 5 per sale, so at most 12 could ever fit — and only 10 exist.
      expect(fulfilled).toBeLessThanOrEqual(10);
    });
  });

  /* ======================================================================= */
  /* Indexes                                                                 */
  /* ======================================================================= */

  describe('indexes', () => {
    it('declares the uniqueness rules the correctness of this module rests on', async () => {
      const saleIndexes = await saleModel.collection.indexes();
      const customerIndexes = await customerModel.collection.indexes();

      const unique = (indexes: { key: Record<string, unknown>; unique?: boolean }[]) =>
        indexes
          .filter((index) => index.unique === true)
          .map((index) => Object.keys(index.key).join(','));

      expect(unique(saleIndexes)).toContain('company,salesOrderNumber');
      expect(unique(saleIndexes)).toContain('company,fulfillment.idempotencyKey');
      expect(unique(saleIndexes)).toContain('company,returnRecord.idempotencyKey');

      // Customer names are deliberately NOT unique.
      expect(unique(customerIndexes)).not.toContain('company,nameLower');
    });

    it('lets many sales coexist without a fulfilment, despite the unique index', async () => {
      // The partial filter is what makes that possible; a plain unique index
      // would treat every unfulfilled sale as a duplicate of the others.
      const tenant = await createTenant('idx-partial');
      for (let i = 0; i < 3; i += 1) await createSale(tenant);

      expect(await saleModel.countDocuments({ fulfillment: { $exists: false } })).toBe(3);
    });
  });
});
