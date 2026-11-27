import type { INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { type Connection, type Model, Types } from 'mongoose';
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
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';

import { PurchaseOrderStatus } from './enums/purchase-order-status.enum';
import {
  PurchaseOrder,
  type PurchaseOrderDocument,
} from './schemas/purchase-order.schema';
import {
  PurchaseReceipt,
  type PurchaseReceiptDocument,
} from './schemas/purchase-receipt.schema';
import { Supplier, type SupplierDocument } from './schemas/supplier.schema';
import { createTestCompany, type TestCompanyMember } from '@/testing/test-identity';
import { resolveTestDatabase, dropTestDatabase } from '@/testing/test-database';

/**
 * RECEIVING IS TRANSACTIONAL, so this suite needs a replica set — the same
 * requirement, and the same reasoning, as the Phase 5 inventory suite. Against
 * a standalone mongod every receive would refuse, and a suite that can only
 * assert refusals proves nothing about the engine.
 */
const DEFAULT_URI = 'mongodb://127.0.0.1:27018/stocker_test_purchasing?replicaSet=rstest';
/*
 * The database this suite drops on the way out is resolved through
 * `resolveTestDatabase`, which REFUSES any name that is not a test database.
 * Without that check, pointing the override below at a development or
 * production cluster would delete it. See `src/testing/test-database.ts`.
 */
const TEST_TARGET = resolveTestDatabase(DEFAULT_URI, 'PURCHASING_TEST_MONGODB_URI');
const MONGODB_URI = TEST_TARGET.uri;

function applyTestEnvironment(): void {
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = MONGODB_URI;
  // SET, never deleted. Deleting it lets the developer's own .env supply a value
  // — and a dbName override wins over the URI, so the suite would silently run
  // against whatever database that names. `afterAll` drops the database it
  // connects to, so that is not a cosmetic difference: pointed at a real
  // deployment it would destroy live data. Pinning it to the URI's own database
  // makes the target impossible to redirect.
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

const COMPANY_HEADER = 'X-Company-Id';

const ROUTES = {
  companies: '/api/v1/companies',
  categories: '/api/v1/categories',
  brands: '/api/v1/brands',
  products: '/api/v1/products',
  suppliers: '/api/v1/suppliers',
  orders: '/api/v1/purchase-orders',
  inventory: '/api/v1/inventory',
  movements: '/api/v1/inventory/movements',
  stockIn: '/api/v1/inventory/stock-in',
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

interface OrderItemPayload {
  id: string;
  variant: { variantId: string; sku: string; articleName: string } | null;
  orderedQuantity: number;
  receivedQuantity: number;
  remainingQuantity: number;
  unitPurchasePricePaise: number;
  lineTotalPaise: number;
}

interface OrderPayload {
  id: string;
  purchaseOrderNumber: string;
  status: string;
  supplier: { id: string; name: string; isActive: boolean } | null;
  items: OrderItemPayload[];
  itemCount: number;
  subtotalPaise: number;
  totalOrderedQuantity: number;
  totalReceivedQuantity: number;
  orderDate: string;
  expectedDate?: string;
  supplierReference?: string;
  notes?: string;
}

function asOrder(data: unknown): OrderPayload {
  if (!isRecord(data) || typeof data['purchaseOrderNumber'] !== 'string') {
    throw new Error(`not a purchase order: ${describeValue(data)}`);
  }
  return data as unknown as OrderPayload;
}

interface ReceivingPayload {
  receipt: {
    id: string;
    purchaseOrderNumber: string;
    location: string;
    lines: {
      id: string;
      purchaseOrderItem: string;
      quantity: number;
      unitPurchasePricePaise: number;
      movementId: string;
      variant: { variantId: string } | null;
    }[];
    receivedBy: { id: string; name: string } | null;
    receivedAt: string;
    totalQuantity: number;
    totalValuePaise: number;
    idempotencyKey: string;
    notes?: string;
  };
  order: OrderPayload;
  inventory: { id: string; variantId: string; location: string; quantity: number }[];
  movementIds: string[];
  replayed: boolean;
}

function asReceiving(data: unknown): ReceivingPayload {
  if (!isRecord(data) || !isRecord(data['receipt']) || !isRecord(data['order'])) {
    throw new Error(`not a receiving result: ${describeValue(data)}`);
  }
  return data as unknown as ReceivingPayload;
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
  supplierId: string;
  /** Three usable variants, so multi-line orders are natural to write. */
  variantIds: string[];
  productId: string;
}

let keyCounter = 0;
function newKey(label = 'k'): string {
  keyCounter += 1;
  return `${label}-po-key-${String(keyCounter).padStart(6, '0')}`;
}

describe('Purchasing: suppliers, orders and receiving (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let supplierModel: Model<SupplierDocument>;
  let orderModel: Model<PurchaseOrderDocument>;
  let receiptModel: Model<PurchaseReceiptDocument>;
  let inventoryModel: Model<InventoryDocument>;
  let movementModel: Model<InventoryMovementDocument>;
  let transactions: TransactionService;

  beforeAll(async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppModule } = require('@/app.module') as typeof import('@/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1', { exclude: [] });
    // `init` runs onApplicationBootstrap, where TransactionService probes the
    // deployment — without it every receive would refuse.
    await app.init();

    server = app.getHttpServer() as Server;
    connection = app.get<Connection>(getConnectionToken());
    userModel = app.get(getModelToken(User.name));
    supplierModel = app.get(getModelToken(Supplier.name));
    orderModel = app.get(getModelToken(PurchaseOrder.name));
    receiptModel = app.get(getModelToken(PurchaseReceipt.name));
    inventoryModel = app.get(getModelToken(Inventory.name));
    movementModel = app.get(getModelToken(InventoryMovement.name));
    transactions = app.get(TransactionService);

    if (!transactions.isSupported()) {
      throw new Error(
        `This suite needs a transaction-capable MongoDB. Detected: ${transactions.getCapability().topology}. ` +
          'See apps/api/docs/purchasing.md.',
      );
    }

    await Promise.all([
      supplierModel.syncIndexes(),
      orderModel.syncIndexes(),
      receiptModel.syncIndexes(),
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
      receiptModel.deleteMany({}).exec(),
      connection.collection('purchase_returns').deleteMany({}),
      orderModel.deleteMany({}).exec(),
      supplierModel.deleteMany({}).exec(),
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

  function authed(
    method: 'get' | 'post' | 'patch' | 'delete',
    path: string,
    actor: Actor,
    companyId?: string,
  ) {
    const call = request(server)[method](path).set('Authorization', `Bearer ${actor.token}`);
    return companyId === undefined ? call : call.set(COMPANY_HEADER, companyId);
  }

  /** A company with all three roles, a supplier and three variants. */
  async function createTenant(prefix: string): Promise<Tenant> {
    emailCounter += 1;
    const tenantCompany = await createTestCompany(app, {
      name: `Buy ${prefix} ${String(emailCounter)}`,
      roles: [CompanyRole.MANAGER, CompanyRole.STAFF],
      adminName: `Buy ${prefix}-admin`,
      memberNames: [`Buy ${prefix}-manager`, `Buy ${prefix}-staff`],
    });
    const companyId = tenantCompany.companyId;
    const admin = tenantCompany.admin;
    const [manager, staff] = tenantCompany.members as [TestCompanyMember, TestCompanyMember];

    const category = await authed('post', ROUTES.categories, admin, companyId).send({
      name: 'Shoes',
    });
    const brand = await authed('post', ROUTES.brands, admin, companyId).send({ name: 'Nike' });

    const product = await authed('post', ROUTES.products, admin, companyId).send({
      articleNo: `PO-${prefix.toUpperCase()}-1`,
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

    const supplier = await authed('post', ROUTES.suppliers, admin, companyId).send({
      name: `${prefix} Footwear Supply`,
      contactPerson: 'Asha Rao',
      phone: '+91 98200 12345',
      email: `orders@${prefix}-supply.test`,
    });
    expect(supplier.status).toBe(201);

    return {
      companyId,
      admin,
      manager,
      staff,
      supplierId: asNamedId(successData(supplier.body)),
      variantIds,
      productId: String(productData['id']),
    };
  }

  /** A DRAFT order with the given lines. Defaults to one line of 100 @ ₹3,000. */
  async function createOrder(
    tenant: Tenant,
    lines?: { variant: string; orderedQuantity: number; unitPurchasePricePaise: number }[],
  ): Promise<OrderPayload> {
    const response = await authed('post', ROUTES.orders, tenant.manager, tenant.companyId).send({
      supplier: tenant.supplierId,
      items: lines ?? [
        {
          variant: tenant.variantIds[0]!,
          orderedQuantity: 100,
          unitPurchasePricePaise: 300000,
        },
      ],
    });
    expect(response.status).toBe(201);
    return asOrder(successData(response.body));
  }

  /** A submitted (PENDING) order, ready to receive against. */
  async function createSubmittedOrder(
    tenant: Tenant,
    lines?: { variant: string; orderedQuantity: number; unitPurchasePricePaise: number }[],
  ): Promise<OrderPayload> {
    const draft = await createOrder(tenant, lines);
    const submitted = await authed(
      'post',
      `${ROUTES.orders}/${draft.id}/submit`,
      tenant.manager,
      tenant.companyId,
    ).send();
    expect(submitted.status).toBe(200);
    return asOrder(successData(submitted.body));
  }

  function receive(
    tenant: Tenant,
    orderId: string,
    body: {
      location: InventoryLocation;
      lines: { purchaseOrderItem: string; quantity: number }[];
      idempotencyKey: string;
      notes?: string;
    },
    actor: Actor = tenant.manager,
  ) {
    return authed('post', `${ROUTES.orders}/${orderId}/receive`, actor, tenant.companyId).send(body);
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
  /* Suppliers                                                               */
  /* ======================================================================= */

  describe('suppliers', () => {
    it('creates a supplier with contacts', async () => {
      const tenant = await createTenant('sup-create');

      const response = await authed(
        'post',
        ROUTES.suppliers,
        tenant.manager,
        tenant.companyId,
      ).send({
        name: 'ABC Footwear',
        contactPerson: 'Ravi',
        phone: '022-1234-5678',
        email: 'Sales@ABC.test',
        address: '12 Mill Road, Mumbai',
        contacts: [{ name: 'Priya', phone: '9820011111', designation: 'Accounts' }],
      });

      expect(response.status).toBe(201);
      const supplier = successData(response.body) as Record<string, unknown>;
      expect(supplier['name']).toBe('ABC Footwear');
      // Normalised by the schema, so a lookup by email never depends on casing.
      expect(supplier['email']).toBe('sales@abc.test');
      expect(supplier['isActive']).toBe(true);
      expect(Array.isArray(supplier['contacts'])).toBe(true);
      expect((supplier['contacts'] as unknown[]).length).toBe(1);
    });

    it('rejects a duplicate name in the same company, case-insensitively', async () => {
      const tenant = await createTenant('sup-dupe');

      const first = await authed('post', ROUTES.suppliers, tenant.manager, tenant.companyId).send({
        name: 'Duplicate Traders',
      });
      expect(first.status).toBe(201);

      const second = await authed('post', ROUTES.suppliers, tenant.manager, tenant.companyId).send({
        name: 'duplicate traders',
      });
      expect(second.status).toBe(409);
      expect(errorCode(second.body)).toBe(ErrorCode.SUPPLIER_ALREADY_EXISTS);
    });

    it('allows two companies to use the same supplier name', async () => {
      // Unique PER COMPANY, never globally.
      const a = await createTenant('sup-iso-a');
      const b = await createTenant('sup-iso-b');

      for (const tenant of [a, b]) {
        const response = await authed(
          'post',
          ROUTES.suppliers,
          tenant.manager,
          tenant.companyId,
        ).send({ name: 'Shared Name Supply' });
        expect(response.status).toBe(201);
      }
    });

    it('searches by name and filters by status', async () => {
      const tenant = await createTenant('sup-search');

      await authed('post', ROUTES.suppliers, tenant.manager, tenant.companyId).send({
        name: 'Kolhapur Leather',
      });
      const retired = await authed(
        'post',
        ROUTES.suppliers,
        tenant.manager,
        tenant.companyId,
      ).send({ name: 'Retired Supply Co' });
      await authed(
        'delete',
        `${ROUTES.suppliers}/${asNamedId(successData(retired.body))}`,
        tenant.admin,
        tenant.companyId,
      ).send();

      const searched = await authed(
        'get',
        `${ROUTES.suppliers}?search=kolhapur`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(searched.status).toBe(200);
      expect(asPage(successData(searched.body)).items.length).toBe(1);

      // `?isActive=false` must mean inactive. Phase 4 shipped the opposite once,
      // because implicit conversion truthy-casts the string 'false'.
      const inactive = await authed(
        'get',
        `${ROUTES.suppliers}?isActive=false`,
        tenant.staff,
        tenant.companyId,
      ).send();
      const inactivePage = asPage(successData(inactive.body));
      expect(inactivePage.items.length).toBe(1);
      expect((inactivePage.items[0] as Record<string, unknown>)['name']).toBe('Retired Supply Co');
    });

    it('deactivates rather than deleting, and keeps resolving afterwards', async () => {
      const tenant = await createTenant('sup-deact');

      const deleted = await authed(
        'delete',
        `${ROUTES.suppliers}/${tenant.supplierId}`,
        tenant.admin,
        tenant.companyId,
      ).send();
      expect(deleted.status).toBe(200);

      // Still there, still readable — a supplier named on an old order has to
      // keep resolving or that order becomes unreadable.
      const stored = await supplierModel.findById(tenant.supplierId).exec();
      expect(stored).not.toBeNull();
      expect(stored?.isActive).toBe(false);

      const fetched = await authed(
        'get',
        `${ROUTES.suppliers}/${tenant.supplierId}`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(fetched.status).toBe(200);
    });

    it('will not place a new order against an inactive supplier', async () => {
      const tenant = await createTenant('sup-inactive');
      await authed(
        'delete',
        `${ROUTES.suppliers}/${tenant.supplierId}`,
        tenant.admin,
        tenant.companyId,
      ).send();

      const response = await authed('post', ROUTES.orders, tenant.manager, tenant.companyId).send({
        supplier: tenant.supplierId,
        items: [
          { variant: tenant.variantIds[0]!, orderedQuantity: 5, unitPurchasePricePaise: 1000 },
        ],
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.SUPPLIER_INACTIVE);
    });

    it('hides another company’s supplier behind NOT_FOUND', async () => {
      const a = await createTenant('sup-x-a');
      const b = await createTenant('sup-x-b');

      const response = await authed(
        'get',
        `${ROUTES.suppliers}/${b.supplierId}`,
        a.manager,
        a.companyId,
      ).send();

      // NOT_FOUND rather than FORBIDDEN: distinguishing them would confirm that
      // another tenant holds that id.
      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.SUPPLIER_NOT_FOUND);
    });

    it('enforces permissions per role', async () => {
      const tenant = await createTenant('sup-rbac');

      // STAFF may read.
      const read = await authed('get', ROUTES.suppliers, tenant.staff, tenant.companyId).send();
      expect(read.status).toBe(200);

      // STAFF may not create.
      const created = await authed(
        'post',
        ROUTES.suppliers,
        tenant.staff,
        tenant.companyId,
      ).send({ name: 'Staff Attempt' });
      expect(created.status).toBe(403);

      // MANAGER may create and update but NOT delete.
      const managerCreated = await authed(
        'post',
        ROUTES.suppliers,
        tenant.manager,
        tenant.companyId,
      ).send({ name: 'Manager Supply' });
      expect(managerCreated.status).toBe(201);

      const managerDeleted = await authed(
        'delete',
        `${ROUTES.suppliers}/${asNamedId(successData(managerCreated.body))}`,
        tenant.manager,
        tenant.companyId,
      ).send();
      expect(managerDeleted.status).toBe(403);
    });
  });

  /* ======================================================================= */
  /* Purchase orders                                                         */
  /* ======================================================================= */

  describe('purchase orders', () => {
    it('creates a draft with a server-computed subtotal and a PO number', async () => {
      const tenant = await createTenant('po-create');

      const order = await createOrder(tenant, [
        { variant: tenant.variantIds[0]!, orderedQuantity: 10, unitPurchasePricePaise: 250000 },
        { variant: tenant.variantIds[1]!, orderedQuantity: 4, unitPurchasePricePaise: 125050 },
      ]);

      expect(order.status).toBe(PurchaseOrderStatus.DRAFT);
      expect(order.purchaseOrderNumber).toMatch(/^PO-\d{4}-\d{6}$/);
      // 10 × 250000 + 4 × 125050 = 2,500,000 + 500,200
      expect(order.subtotalPaise).toBe(3_000_200);
      expect(order.items[0]!.lineTotalPaise).toBe(2_500_000);
      expect(order.items[0]!.receivedQuantity).toBe(0);
      expect(order.items[0]!.remainingQuantity).toBe(10);
      expect(order.items[0]!.variant?.sku).toBeTruthy();
    });

    it('ignores a client-supplied subtotal and status', async () => {
      const tenant = await createTenant('po-notrust');

      const response = await authed('post', ROUTES.orders, tenant.manager, tenant.companyId).send({
        supplier: tenant.supplierId,
        items: [
          { variant: tenant.variantIds[0]!, orderedQuantity: 2, unitPurchasePricePaise: 100 },
        ],
        subtotalPaise: 999_999,
        status: PurchaseOrderStatus.RECEIVED,
      });

      // `forbidNonWhitelisted` rejects fields the DTO does not declare, which is
      // exactly the point: there is no way to write a status or a total.
      expect(response.status).toBe(400);
    });

    it('numbers orders sequentially per company and year', async () => {
      const tenant = await createTenant('po-number');

      const first = await createOrder(tenant);
      const second = await createOrder(tenant);

      const year = new Date().getUTCFullYear();
      expect(first.purchaseOrderNumber).toBe(`PO-${String(year)}-000001`);
      expect(second.purchaseOrderNumber).toBe(`PO-${String(year)}-000002`);
    });

    it('numbers each company independently', async () => {
      const a = await createTenant('po-num-a');
      const b = await createTenant('po-num-b');

      const orderA = await createOrder(a);
      const orderB = await createOrder(b);

      // Both start at 1 — the counter is per company, and two tenants holding
      // PO-2026-000001 is correct.
      expect(orderA.purchaseOrderNumber).toBe(orderB.purchaseOrderNumber);
    });

    it('rejects an empty order', async () => {
      const tenant = await createTenant('po-empty');

      const response = await authed('post', ROUTES.orders, tenant.manager, tenant.companyId).send({
        supplier: tenant.supplierId,
        items: [],
      });
      expect(response.status).toBe(400);
    });

    it('rejects the same variant twice on one order', async () => {
      const tenant = await createTenant('po-dupe-item');

      const response = await authed('post', ROUTES.orders, tenant.manager, tenant.companyId).send({
        supplier: tenant.supplierId,
        items: [
          { variant: tenant.variantIds[0]!, orderedQuantity: 5, unitPurchasePricePaise: 100 },
          { variant: tenant.variantIds[0]!, orderedQuantity: 3, unitPurchasePricePaise: 100 },
        ],
      });

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.PURCHASE_ITEM_DUPLICATE);
    });

    it('rejects a foreign supplier and a foreign variant', async () => {
      const a = await createTenant('po-x-a');
      const b = await createTenant('po-x-b');

      const foreignSupplier = await authed(
        'post',
        ROUTES.orders,
        a.manager,
        a.companyId,
      ).send({
        supplier: b.supplierId,
        items: [{ variant: a.variantIds[0]!, orderedQuantity: 1, unitPurchasePricePaise: 100 }],
      });
      expect(foreignSupplier.status).toBe(404);
      expect(errorCode(foreignSupplier.body)).toBe(ErrorCode.SUPPLIER_NOT_FOUND);

      const foreignVariant = await authed('post', ROUTES.orders, a.manager, a.companyId).send({
        supplier: a.supplierId,
        items: [{ variant: b.variantIds[0]!, orderedQuantity: 1, unitPurchasePricePaise: 100 }],
      });
      expect(foreignVariant.status).toBe(404);
      expect(errorCode(foreignVariant.body)).toBe(ErrorCode.VARIANT_NOT_FOUND);
    });

    it('rejects an order date in the future but allows back-dating', async () => {
      const tenant = await createTenant('po-dates');

      const future = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      const rejected = await authed('post', ROUTES.orders, tenant.manager, tenant.companyId).send({
        supplier: tenant.supplierId,
        items: [{ variant: tenant.variantIds[0]!, orderedQuantity: 1, unitPurchasePricePaise: 1 }],
        orderDate: future,
      });
      expect(rejected.status).toBe(400);

      // Back-dating a paper order somebody is entering a week later is exactly
      // what the field is for.
      const past = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString();
      const accepted = await authed('post', ROUTES.orders, tenant.manager, tenant.companyId).send({
        supplier: tenant.supplierId,
        items: [{ variant: tenant.variantIds[0]!, orderedQuantity: 1, unitPurchasePricePaise: 1 }],
        orderDate: past,
        expectedDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      });
      expect(accepted.status).toBe(201);
    });

    it('rejects an expected date before the order date', async () => {
      const tenant = await createTenant('po-expected');

      const response = await authed('post', ROUTES.orders, tenant.manager, tenant.companyId).send({
        supplier: tenant.supplierId,
        items: [{ variant: tenant.variantIds[0]!, orderedQuantity: 1, unitPurchasePricePaise: 1 }],
        orderDate: new Date().toISOString(),
        expectedDate: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString(),
      });
      expect(response.status).toBe(400);
    });

    it('edits a draft and recomputes the subtotal', async () => {
      const tenant = await createTenant('po-edit');
      const draft = await createOrder(tenant);

      const updated = await authed(
        'patch',
        `${ROUTES.orders}/${draft.id}`,
        tenant.manager,
        tenant.companyId,
      ).send({
        items: [
          { variant: tenant.variantIds[1]!, orderedQuantity: 7, unitPurchasePricePaise: 200000 },
        ],
        notes: 'Revised after a call',
      });

      expect(updated.status).toBe(200);
      const order = asOrder(successData(updated.body));
      expect(order.subtotalPaise).toBe(1_400_000);
      expect(order.items.length).toBe(1);
      expect(order.notes).toBe('Revised after a call');
      // The number never changes — it is what people say to each other.
      expect(order.purchaseOrderNumber).toBe(draft.purchaseOrderNumber);
    });

    it('submits a draft', async () => {
      const tenant = await createTenant('po-submit');
      const order = await createSubmittedOrder(tenant);

      expect(order.status).toBe(PurchaseOrderStatus.PENDING);
      const stored = await orderModel.findById(order.id).exec();
      expect(stored?.submittedAt).toBeInstanceOf(Date);
      expect(stored?.submittedBy?.toString()).toBe(tenant.manager.userId);
    });

    it('refuses to submit twice', async () => {
      const tenant = await createTenant('po-resubmit');
      const order = await createSubmittedOrder(tenant);

      const again = await authed(
        'post',
        `${ROUTES.orders}/${order.id}/submit`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(again.status).toBe(409);
      expect(errorCode(again.body)).toBe(ErrorCode.PURCHASE_ORDER_INVALID_STATUS);
    });

    it('locks an order commercially once submitted', async () => {
      const tenant = await createTenant('po-locked');
      const order = await createSubmittedOrder(tenant);

      const edit = await authed(
        'patch',
        `${ROUTES.orders}/${order.id}`,
        tenant.manager,
        tenant.companyId,
      ).send({
        items: [
          { variant: tenant.variantIds[0]!, orderedQuantity: 999, unitPurchasePricePaise: 1 },
        ],
      });

      expect(edit.status).toBe(409);
      expect(errorCode(edit.body)).toBe(ErrorCode.PURCHASE_ORDER_INVALID_STATUS);

      // And nothing changed.
      const stored = await orderModel.findById(order.id).exec();
      expect(stored?.items[0]?.orderedQuantity).toBe(100);
    });

    it('refuses to submit an order whose supplier was deactivated meanwhile', async () => {
      const tenant = await createTenant('po-sup-gone');
      const draft = await createOrder(tenant);

      await authed(
        'delete',
        `${ROUTES.suppliers}/${tenant.supplierId}`,
        tenant.admin,
        tenant.companyId,
      ).send();

      const submitted = await authed(
        'post',
        `${ROUTES.orders}/${draft.id}/submit`,
        tenant.manager,
        tenant.companyId,
      ).send();

      expect(submitted.status).toBe(409);
      expect(errorCode(submitted.body)).toBe(ErrorCode.SUPPLIER_INACTIVE);
    });

    it('cancels from DRAFT and from PENDING, but not after receiving', async () => {
      const tenant = await createTenant('po-cancel');

      const draft = await createOrder(tenant);
      const cancelledDraft = await authed(
        'post',
        `${ROUTES.orders}/${draft.id}/cancel`,
        tenant.manager,
        tenant.companyId,
      ).send();
      expect(cancelledDraft.status).toBe(200);
      expect(asOrder(successData(cancelledDraft.body)).status).toBe(PurchaseOrderStatus.CANCELLED);

      const ordered = await createSubmittedOrder(tenant);
      const cancelledOrdered = await authed(
        'post',
        `${ROUTES.orders}/${ordered.id}/cancel`,
        tenant.manager,
        tenant.companyId,
      ).send();
      expect(cancelledOrdered.status).toBe(200);

      // Partially received cannot be cancelled: some of those goods are on a
      // shelf and their movements are already in the ledger.
      const receiving = await createSubmittedOrder(tenant);
      await receive(tenant, receiving.id, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: receiving.items[0]!.id, quantity: 10 }],
        idempotencyKey: newKey('cancel-partial'),
      });

      const cancelPartial = await authed(
        'post',
        `${ROUTES.orders}/${receiving.id}/cancel`,
        tenant.manager,
        tenant.companyId,
      ).send();
      expect(cancelPartial.status).toBe(409);
      expect(errorCode(cancelPartial.body)).toBe(ErrorCode.PURCHASE_ORDER_INVALID_STATUS);
    });

    it('lists, searches by number and supplier name, and filters by status', async () => {
      const tenant = await createTenant('po-list');
      const draft = await createOrder(tenant);
      const ordered = await createSubmittedOrder(tenant);

      const byNumber = await authed(
        'get',
        `${ROUTES.orders}?search=${draft.purchaseOrderNumber}`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(asPage(successData(byNumber.body)).items.length).toBe(1);

      // The supplier's NAME lives on another collection; the service resolves it
      // to ids first and feeds them in as an `$in`.
      const bySupplier = await authed(
        'get',
        `${ROUTES.orders}?search=Footwear`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(asPage(successData(bySupplier.body)).items.length).toBe(2);

      const byStatus = await authed(
        'get',
        `${ROUTES.orders}?status=${PurchaseOrderStatus.PENDING}`,
        tenant.staff,
        tenant.companyId,
      ).send();
      const statusPage = asPage(successData(byStatus.body));
      expect(statusPage.items.length).toBe(1);
      expect((statusPage.items[0] as Record<string, unknown>)['id']).toBe(ordered.id);
    });

    it('rejects an arbitrary sort value', async () => {
      const tenant = await createTenant('po-sort');
      const response = await authed(
        'get',
        `${ROUTES.orders}?sort=${encodeURIComponent('{"$where":"1"}')}`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(response.status).toBe(400);
    });

    it('caps the page size', async () => {
      const tenant = await createTenant('po-limit');
      const response = await authed(
        'get',
        `${ROUTES.orders}?limit=5000`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(response.status).toBe(400);
    });

    it('hides another company’s order behind NOT_FOUND', async () => {
      const a = await createTenant('po-iso-a');
      const b = await createTenant('po-iso-b');
      const order = await createOrder(b);

      const fetched = await authed(
        'get',
        `${ROUTES.orders}/${order.id}`,
        a.manager,
        a.companyId,
      ).send();
      expect(fetched.status).toBe(404);
      expect(errorCode(fetched.body)).toBe(ErrorCode.PURCHASE_ORDER_NOT_FOUND);

      const listed = await authed('get', ROUTES.orders, a.manager, a.companyId).send();
      expect(asPage(successData(listed.body)).items.length).toBe(0);
    });

    it('enforces permissions per operation', async () => {
      const tenant = await createTenant('po-rbac');
      const order = await createOrder(tenant);

      // STAFF reads but cannot create, submit or cancel.
      expect(
        (await authed('get', ROUTES.orders, tenant.staff, tenant.companyId).send()).status,
      ).toBe(200);

      const created = await authed('post', ROUTES.orders, tenant.staff, tenant.companyId).send({
        supplier: tenant.supplierId,
        items: [{ variant: tenant.variantIds[0]!, orderedQuantity: 1, unitPurchasePricePaise: 1 }],
      });
      expect(created.status).toBe(403);

      const submitted = await authed(
        'post',
        `${ROUTES.orders}/${order.id}/submit`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(submitted.status).toBe(403);

      const cancelled = await authed(
        'post',
        `${ROUTES.orders}/${order.id}/cancel`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(cancelled.status).toBe(403);
    });
  });

  /* ======================================================================= */
  /* Receiving                                                               */
  /* ======================================================================= */

  describe('receiving', () => {
    it('receives in full, moves stock, and writes a PURCHASE movement', async () => {
      const tenant = await createTenant('rcv-full');
      const order = await createSubmittedOrder(tenant);
      const line = order.items[0]!;

      const response = await receive(tenant, order.id, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: line.id, quantity: 100 }],
        idempotencyKey: newKey('full'),
        notes: 'Delivered by the driver',
      });

      expect(response.status).toBe(200);
      const result = asReceiving(successData(response.body));

      expect(result.replayed).toBe(false);
      expect(result.order.status).toBe(PurchaseOrderStatus.RECEIVED);
      expect(result.order.items[0]!.receivedQuantity).toBe(100);
      expect(result.order.items[0]!.remainingQuantity).toBe(0);
      expect(result.receipt.totalQuantity).toBe(100);
      expect(result.receipt.location).toBe(InventoryLocation.GODOWN);
      expect(result.receipt.receivedBy?.id).toBe(tenant.manager.userId);

      // Stock actually moved.
      expect(await quantityAt(tenant.companyId, line.variant!.variantId, InventoryLocation.GODOWN))
        .toBe(100);

      // And the ledger explains it, pointing back at the order.
      const movements = await movementModel.find({ company: tenant.companyId }).exec();
      expect(movements.length).toBe(1);
      expect(movements[0]!.type).toBe(MovementType.PURCHASE);
      expect(movements[0]!.referenceType).toBe('PURCHASE_ORDER');
      expect(movements[0]!.referenceId?.toString()).toBe(order.id);
      expect(movements[0]!.inventoryBefore).toBe(0);
      expect(movements[0]!.inventoryAfter).toBe(100);
      // The agreed cost is captured for future valuation.
      expect(movements[0]!.unitCostPaise).toBe(300000);
      // And the receipt links to it directly.
      expect(result.receipt.lines[0]!.movementId).toBe(movements[0]!._id.toString());
    });

    it('receives partially, then completes — the section 21 walkthrough', async () => {
      const tenant = await createTenant('rcv-partial');
      const order = await createSubmittedOrder(tenant);
      const line = order.items[0]!;

      const first = await receive(tenant, order.id, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: line.id, quantity: 30 }],
        idempotencyKey: newKey('p1'),
      });
      expect(first.status).toBe(200);
      const afterFirst = asReceiving(successData(first.body));
      expect(afterFirst.order.status).toBe(PurchaseOrderStatus.PARTIAL);
      expect(afterFirst.order.items[0]!.receivedQuantity).toBe(30);
      expect(afterFirst.order.items[0]!.remainingQuantity).toBe(70);

      // Pending quantity is COMPUTED (ordered - received) for the response and
      // never stored: the persisted line carries only the two inputs.
      const storedLine = (
        await orderModel.collection.findOne({ _id: new Types.ObjectId(order.id) })
      )?.['items']?.[0] as Record<string, unknown> | undefined;
      expect(storedLine?.['orderedQuantity']).toBe(100);
      expect(storedLine?.['receivedQuantity']).toBe(30);
      for (const field of ['remainingQuantity', 'pendingQuantity', 'pendingQty']) {
        expect(storedLine).not.toHaveProperty(field);
      }

      const second = await receive(tenant, order.id, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: line.id, quantity: 70 }],
        idempotencyKey: newKey('p2'),
      });
      expect(second.status).toBe(200);
      const afterSecond = asReceiving(successData(second.body));
      expect(afterSecond.order.status).toBe(PurchaseOrderStatus.RECEIVED);
      expect(afterSecond.order.items[0]!.remainingQuantity).toBe(0);

      expect(await quantityAt(tenant.companyId, line.variant!.variantId, InventoryLocation.GODOWN))
        .toBe(100);

      // Two deliveries, two ledger entries, two receipts — the history is intact.
      expect(await movementModel.countDocuments({ company: tenant.companyId })).toBe(2);
      expect(await receiptModel.countDocuments({ purchaseOrder: order.id })).toBe(2);
    });

    it('receives a MULTI-LINE delivery, one movement per line', async () => {
      // The case a single shared idempotency key would have broken: every line
      // writes a movement of type PURCHASE, and the ledger's unique index is
      // (company, idempotencyKey, type).
      const tenant = await createTenant('rcv-multi');
      const order = await createSubmittedOrder(tenant, [
        { variant: tenant.variantIds[0]!, orderedQuantity: 10, unitPurchasePricePaise: 100 },
        { variant: tenant.variantIds[1]!, orderedQuantity: 20, unitPurchasePricePaise: 200 },
        { variant: tenant.variantIds[2]!, orderedQuantity: 30, unitPurchasePricePaise: 300 },
      ]);

      const response = await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines: order.items.map((item) => ({
          purchaseOrderItem: item.id,
          quantity: item.orderedQuantity,
        })),
        idempotencyKey: newKey('multi'),
      });

      expect(response.status).toBe(200);
      const result = asReceiving(successData(response.body));
      expect(result.order.status).toBe(PurchaseOrderStatus.RECEIVED);
      expect(result.receipt.lines.length).toBe(3);
      expect(result.receipt.totalQuantity).toBe(60);

      const movements = await movementModel.find({ company: tenant.companyId }).exec();
      expect(movements.length).toBe(3);
      // Every line got its OWN key, all distinct.
      expect(new Set(movements.map((m) => m.idempotencyKey)).size).toBe(3);
      for (const movement of movements) {
        expect(movement.idempotencyKey.startsWith('rcpt_')).toBe(true);
      }

      for (const item of order.items) {
        expect(
          await quantityAt(tenant.companyId, item.variant!.variantId, InventoryLocation.SHOP),
        ).toBe(item.orderedQuantity);
      }
    });

    it('receives into SHOP and GODOWN through separate receipts', async () => {
      const tenant = await createTenant('rcv-locations');
      const order = await createSubmittedOrder(tenant);
      const line = order.items[0]!;

      await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: line.id, quantity: 40 }],
        idempotencyKey: newKey('loc-shop'),
      });
      const final = await receive(tenant, order.id, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: line.id, quantity: 60 }],
        idempotencyKey: newKey('loc-godown'),
      });

      expect(asReceiving(successData(final.body)).order.status).toBe(
        PurchaseOrderStatus.RECEIVED,
      );
      expect(await quantityAt(tenant.companyId, line.variant!.variantId, InventoryLocation.SHOP))
        .toBe(40);
      expect(await quantityAt(tenant.companyId, line.variant!.variantId, InventoryLocation.GODOWN))
        .toBe(60);
    });

    it('rejects over-receiving and changes nothing', async () => {
      const tenant = await createTenant('rcv-over');
      const order = await createSubmittedOrder(tenant, [
        { variant: tenant.variantIds[0]!, orderedQuantity: 10, unitPurchasePricePaise: 100 },
      ]);
      const line = order.items[0]!;

      await receive(tenant, order.id, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: line.id, quantity: 7 }],
        idempotencyKey: newKey('over-1'),
      });

      // 7 received, 3 remaining, asking for 5. The section 86 failure flow.
      const rejected = await receive(tenant, order.id, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: line.id, quantity: 5 }],
        idempotencyKey: newKey('over-2'),
      });

      expect(rejected.status).toBe(409);
      expect(errorCode(rejected.body)).toBe(ErrorCode.RECEIVING_EXCEEDS_ORDERED);
      expect(errorMessage(rejected.body)).toContain('3');

      // Nothing moved on the failed request.
      expect(await quantityAt(tenant.companyId, line.variant!.variantId, InventoryLocation.GODOWN))
        .toBe(7);
      const stored = await orderModel.findById(order.id).exec();
      expect(stored?.items[0]?.receivedQuantity).toBe(7);
      expect(stored?.status).toBe(PurchaseOrderStatus.PARTIAL);
      expect(await receiptModel.countDocuments({ purchaseOrder: order.id })).toBe(1);
      expect(await movementModel.countDocuments({ company: tenant.companyId })).toBe(1);
    });

    it('rejects receiving against a DRAFT, a CANCELLED and a fully RECEIVED order', async () => {
      const tenant = await createTenant('rcv-status');

      const draft = await createOrder(tenant);
      const onDraft = await receive(tenant, draft.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: draft.items[0]!.id, quantity: 1 }],
        idempotencyKey: newKey('on-draft'),
      });
      expect(onDraft.status).toBe(409);
      expect(errorCode(onDraft.body)).toBe(ErrorCode.RECEIVING_NOT_ALLOWED);

      const cancelled = await createSubmittedOrder(tenant);
      await authed(
        'post',
        `${ROUTES.orders}/${cancelled.id}/cancel`,
        tenant.manager,
        tenant.companyId,
      ).send();
      const onCancelled = await receive(tenant, cancelled.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: cancelled.items[0]!.id, quantity: 1 }],
        idempotencyKey: newKey('on-cancelled'),
      });
      expect(onCancelled.status).toBe(409);
      expect(errorCode(onCancelled.body)).toBe(ErrorCode.RECEIVING_NOT_ALLOWED);

      const complete = await createSubmittedOrder(tenant);
      await receive(tenant, complete.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: complete.items[0]!.id, quantity: 100 }],
        idempotencyKey: newKey('on-complete-1'),
      });
      const onComplete = await receive(tenant, complete.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: complete.items[0]!.id, quantity: 1 }],
        idempotencyKey: newKey('on-complete-2'),
      });
      expect(onComplete.status).toBe(409);
      expect(errorCode(onComplete.body)).toBe(ErrorCode.RECEIVING_NOT_ALLOWED);
    });

    it('rejects a line that is not on the order', async () => {
      const a = await createTenant('rcv-line-a');
      const b = await createTenant('rcv-line-b');
      const mine = await createSubmittedOrder(a);
      const theirs = await createSubmittedOrder(b);

      const response = await receive(a, mine.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: theirs.items[0]!.id, quantity: 1 }],
        idempotencyKey: newKey('foreign-line'),
      });

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.PURCHASE_ITEM_NOT_FOUND);
      expect(await movementModel.countDocuments({ company: a.companyId })).toBe(0);
    });

    it('rejects the same line twice in one receipt', async () => {
      const tenant = await createTenant('rcv-dupe-line');
      const order = await createSubmittedOrder(tenant);

      const response = await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines: [
          { purchaseOrderItem: order.items[0]!.id, quantity: 30 },
          { purchaseOrderItem: order.items[0]!.id, quantity: 30 },
        ],
        idempotencyKey: newKey('dupe-line'),
      });

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.PURCHASE_ITEM_DUPLICATE);
    });

    it('rejects a zero, negative or fractional quantity', async () => {
      const tenant = await createTenant('rcv-qty');
      const order = await createSubmittedOrder(tenant);

      for (const quantity of [0, -5, 2.5]) {
        const response = await receive(tenant, order.id, {
          location: InventoryLocation.SHOP,
          lines: [{ purchaseOrderItem: order.items[0]!.id, quantity }],
          idempotencyKey: newKey('bad-qty'),
        });
        expect(response.status).toBe(400);
      }
    });

    it('refuses to receive a variant that was retired after ordering', async () => {
      const tenant = await createTenant('rcv-variant-off');
      const order = await createSubmittedOrder(tenant);
      const variantId = order.items[0]!.variant!.variantId;

      await authed(
        'delete',
        `${ROUTES.products}/${tenant.productId}/variants/${variantId}`,
        tenant.admin,
        tenant.companyId,
      ).send();

      const response = await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 5 }],
        idempotencyKey: newKey('retired'),
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.VARIANT_INACTIVE);
      // Nothing half-applied: the receipt did not survive the aborted transaction.
      expect(await receiptModel.countDocuments({ purchaseOrder: order.id })).toBe(0);
      expect(await movementModel.countDocuments({ company: tenant.companyId })).toBe(0);
      const stored = await orderModel.findById(order.id).exec();
      expect(stored?.items[0]?.receivedQuantity).toBe(0);
    });

    it('takes the variant and price from the ORDER, not the request body', async () => {
      const tenant = await createTenant('rcv-authority');
      const order = await createSubmittedOrder(tenant, [
        { variant: tenant.variantIds[0]!, orderedQuantity: 10, unitPurchasePricePaise: 555 },
      ]);

      // A body carrying a variant or a price is rejected outright — the DTO does
      // not declare them, so there is no way to smuggle either in.
      const response = await authed(
        'post',
        `${ROUTES.orders}/${order.id}/receive`,
        tenant.manager,
        tenant.companyId,
      ).send({
        location: InventoryLocation.SHOP,
        lines: [
          {
            purchaseOrderItem: order.items[0]!.id,
            quantity: 5,
            variant: tenant.variantIds[2]!,
            unitPurchasePricePaise: 1,
          },
        ],
        idempotencyKey: newKey('authority'),
      });
      expect(response.status).toBe(400);

      // And a clean request records the ORDER's price, not anything else.
      const clean = await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 5 }],
        idempotencyKey: newKey('authority-ok'),
      });
      expect(clean.status).toBe(200);
      const movement = await movementModel.findOne({ company: tenant.companyId }).exec();
      expect(movement?.unitCostPaise).toBe(555);
      expect(movement?.variant.toString()).toBe(tenant.variantIds[0]!);
    });

    it('never writes back to the product’s default purchase price', async () => {
      const tenant = await createTenant('rcv-no-writeback');
      const order = await createSubmittedOrder(tenant, [
        { variant: tenant.variantIds[0]!, orderedQuantity: 5, unitPurchasePricePaise: 999_999 },
      ]);

      await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 5 }],
        idempotencyKey: newKey('writeback'),
      });

      const product = await connection
        .collection('products')
        .findOne({ _id: { $eq: (await orderModel.findById(order.id).exec())!.items[0]!.variant } });
      // The catalog is untouched; the order remains the commercial source.
      const stored = await connection
        .collection('products')
        .findOne({ articleNo: `PO-RCV-NO-WRITEBACK-1` });
      expect(stored?.['basePurchasePricePaise'] ?? 300000).toBe(300000);
      expect(product).toBeNull();
    });

    it('exposes the receiving history with who, when and how many', async () => {
      const tenant = await createTenant('rcv-history');
      const order = await createSubmittedOrder(tenant);

      await receive(tenant, order.id, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 60 }],
        idempotencyKey: newKey('h1'),
        notes: 'First truck',
      });
      await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 40 }],
        idempotencyKey: newKey('h2'),
      });

      const history = await authed(
        'get',
        `${ROUTES.orders}/${order.id}/receipts`,
        tenant.staff,
        tenant.companyId,
      ).send();

      expect(history.status).toBe(200);
      const page = asPage(successData(history.body));
      expect(page.items.length).toBe(2);

      const newest = page.items[0] as Record<string, unknown>;
      // Newest first.
      expect(newest['location']).toBe(InventoryLocation.SHOP);
      expect(newest['totalQuantity']).toBe(40);
      expect((newest['receivedBy'] as Record<string, unknown>)['name']).toBe(tenant.manager.name);
      expect(typeof newest['receivedAt']).toBe('string');
    });

    it('requires purchase:receive — STAFF cannot receive despite holding inventory:stock_in', async () => {
      const tenant = await createTenant('rcv-rbac');
      const order = await createSubmittedOrder(tenant);

      const response = await receive(
        tenant,
        order.id,
        {
          location: InventoryLocation.SHOP,
          lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 1 }],
          idempotencyKey: newKey('staff-receive'),
        },
        tenant.staff,
      );
      expect(response.status).toBe(403);

      // The point of the split: STAFF CAN still book loose stock in by hand.
      const manual = await authed(
        'post',
        ROUTES.stockIn,
        tenant.staff,
        tenant.companyId,
      ).send({
        variant: tenant.variantIds[0]!,
        location: InventoryLocation.SHOP,
        quantity: 3,
        idempotencyKey: newKey('staff-manual'),
      });
      expect(manual.status).toBe(200);
    });

    it('refuses a client key in the server’s reserved namespace', async () => {
      const tenant = await createTenant('rcv-reserved');

      const response = await authed('post', ROUTES.stockIn, tenant.staff, tenant.companyId).send({
        variant: tenant.variantIds[0]!,
        location: InventoryLocation.SHOP,
        quantity: 1,
        idempotencyKey: 'rcpt_deadbeefdeadbeefdeadbeef_cafebabecafebabecafebabe',
      });

      expect(response.status).toBe(400);
    });

    it('refuses every receive when transactions are unavailable, but keeps reads working', async () => {
      const tenant = await createTenant('rcv-notx');
      const order = await createSubmittedOrder(tenant);

      transactions.setCapabilityForTesting({ supported: false });

      const response = await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 5 }],
        idempotencyKey: newKey('notx'),
      });

      expect(response.status).toBe(503);
      expect(errorCode(response.body)).toBe(ErrorCode.TRANSACTION_UNAVAILABLE);
      // Refused, not half-applied.
      expect(await receiptModel.countDocuments({})).toBe(0);
      expect(await movementModel.countDocuments({})).toBe(0);

      // Reads still work — losing atomicity must not blind anybody to their data.
      expect(
        (await authed('get', ROUTES.orders, tenant.staff, tenant.companyId).send()).status,
      ).toBe(200);
      expect(
        (await authed('get', `${ROUTES.orders}/${order.id}`, tenant.staff, tenant.companyId).send())
          .status,
      ).toBe(200);
    });
  });

  /* ======================================================================= */
  /* Purchase returns                                                        */
  /* ======================================================================= */

  describe('purchase returns', () => {
    function returnGoods(
      tenant: Tenant,
      orderId: string,
      body: {
        location: InventoryLocation;
        lines: { purchaseOrderItem: string; quantity: number }[];
        idempotencyKey: string;
        reason?: string;
      },
      actor: Actor = tenant.manager,
    ) {
      return authed('post', `${ROUTES.orders}/${orderId}/returns`, actor, tenant.companyId).send(
        body,
      );
    }

    function record(value: unknown): Record<string, unknown> {
      if (!isRecord(value)) throw new Error(`expected an object: ${describeValue(value)}`);
      return value;
    }

    function firstItem(data: unknown): Record<string, unknown> {
      const items = record(record(data)['order'])['items'];
      if (!Array.isArray(items)) throw new Error('order has no items');
      return record(items[0]);
    }

    /** An order of 100, with 30 received at GODOWN. */
    async function partlyReceived(tenant: Tenant): Promise<{ orderId: string; itemId: string }> {
      const order = await createSubmittedOrder(tenant);
      const line = order.items[0]!;
      const received = await receive(tenant, order.id, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: line.id, quantity: 30 }],
        idempotencyKey: newKey('rcv'),
      });
      expect(received.status).toBe(200);
      return { orderId: order.id, itemId: line.id };
    }

    it('sends received goods back: stock out, PURCHASE_RETURN, status unchanged', async () => {
      const tenant = await createTenant('ret-basic');
      const { orderId, itemId } = await partlyReceived(tenant);

      const response = await returnGoods(tenant, orderId, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: itemId, quantity: 5 }],
        idempotencyKey: newKey('ret'),
        reason: 'Damaged soles',
      });

      expect(response.status).toBe(200);
      const data = record(successData(response.body));
      expect(data['replayed']).toBe(false);

      const purchaseReturn = record(data['purchaseReturn']);
      expect(purchaseReturn['totalQuantity']).toBe(5);
      expect(purchaseReturn['totalValuePaise']).toBe(5 * 300000);
      expect(purchaseReturn['reason']).toBe('Damaged soles');
      expect(purchaseReturn['location']).toBe(InventoryLocation.GODOWN);

      const order = record(data['order']);
      // A return never reopens or closes an order.
      expect(order['status']).toBe(PurchaseOrderStatus.PARTIAL);
      expect(order['totalReturnedQuantity']).toBe(5);
      const item = firstItem(data);
      expect(item['receivedQuantity']).toBe(30);
      expect(item['returnedQuantity']).toBe(5);
      expect(item['returnableQuantity']).toBe(25);
      // Pending is ordered - received; a return does not touch it.
      expect(item['remainingQuantity']).toBe(70);

      const variantId = tenant.variantIds[0]!;
      expect(await quantityAt(tenant.companyId, variantId, InventoryLocation.GODOWN)).toBe(25);

      const movement = await movementModel
        .findOne({ company: tenant.companyId, type: MovementType.PURCHASE_RETURN })
        .exec();
      expect(movement?.quantity).toBe(5);
      expect(movement?.referenceType).toBe('PURCHASE_ORDER');
      expect(movement?.inventoryBefore).toBe(30);
      expect(movement?.inventoryAfter).toBe(25);
    });

    it('caps returns at what was received, across several returns', async () => {
      const tenant = await createTenant('ret-cap');
      const { orderId, itemId } = await partlyReceived(tenant);

      const first = await returnGoods(tenant, orderId, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: itemId, quantity: 20 }],
        idempotencyKey: newKey('r1'),
      });
      expect(first.status).toBe(200);

      const tooMany = await returnGoods(tenant, orderId, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: itemId, quantity: 11 }],
        idempotencyKey: newKey('r2'),
      });
      expect(tooMany.status).toBe(409);
      expect(errorCode(tooMany.body)).toBe(ErrorCode.PURCHASE_RETURN_EXCEEDS_RECEIVED);

      const exact = await returnGoods(tenant, orderId, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: itemId, quantity: 10 }],
        idempotencyKey: newKey('r3'),
      });
      expect(exact.status).toBe(200);
      expect(firstItem(successData(exact.body))['returnableQuantity']).toBe(0);
    });

    it('refuses an order with nothing received', async () => {
      const tenant = await createTenant('ret-pending');
      const pending = await createSubmittedOrder(tenant);
      const draft = await createOrder(tenant);

      for (const order of [pending, draft]) {
        const response = await returnGoods(tenant, order.id, {
          location: InventoryLocation.GODOWN,
          lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 1 }],
          idempotencyKey: newKey('nr'),
        });
        expect(response.status).toBe(409);
        expect(errorCode(response.body)).toBe(ErrorCode.PURCHASE_RETURN_NOT_ALLOWED);
      }
    });

    it('refuses when the location does not hold the stock, and writes nothing', async () => {
      const tenant = await createTenant('ret-stock');
      const { orderId, itemId } = await partlyReceived(tenant);

      // Received at GODOWN; SHOP holds none.
      const response = await returnGoods(tenant, orderId, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: itemId, quantity: 5 }],
        idempotencyKey: newKey('shop'),
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.INSUFFICIENT_STOCK);
      expect(await connection.collection('purchase_returns').countDocuments()).toBe(0);
      const stored = await orderModel.findById(orderId).exec();
      expect(stored?.items[0]?.returnedQuantity).toBe(0);
      expect(
        await movementModel.countDocuments({ type: MovementType.PURCHASE_RETURN }).exec(),
      ).toBe(0);
    });

    it('is idempotent: same key replays, a different body is refused', async () => {
      const tenant = await createTenant('ret-idem');
      const { orderId, itemId } = await partlyReceived(tenant);
      const key = newKey('same');
      const body = {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: itemId, quantity: 4 }],
        idempotencyKey: key,
      };

      const first = await returnGoods(tenant, orderId, body);
      const again = await returnGoods(tenant, orderId, body);
      expect(first.status).toBe(200);
      expect(again.status).toBe(200);
      expect(record(successData(again.body))['replayed']).toBe(true);
      expect(
        await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.GODOWN),
      ).toBe(26);

      const different = await returnGoods(tenant, orderId, {
        ...body,
        lines: [{ purchaseOrderItem: itemId, quantity: 5 }],
      });
      expect(different.status).toBe(409);
      expect(errorCode(different.body)).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);
    });

    it('lets two concurrent returns use the headroom only once', async () => {
      const tenant = await createTenant('ret-race');
      const { orderId, itemId } = await partlyReceived(tenant);

      const results = await Promise.all(
        ['a', 'b'].map((label) =>
          returnGoods(tenant, orderId, {
            location: InventoryLocation.GODOWN,
            lines: [{ purchaseOrderItem: itemId, quantity: 20 }],
            idempotencyKey: newKey(`race-${label}`),
          }),
        ),
      );

      expect(results.map((result) => result.status).sort()).toEqual([200, 409]);
      const stored = await orderModel.findById(orderId).exec();
      expect(stored?.items[0]?.returnedQuantity).toBe(20);
      expect(
        await quantityAt(tenant.companyId, tenant.variantIds[0]!, InventoryLocation.GODOWN),
      ).toBe(10);
    });

    it('refuses a line twice in one return', async () => {
      const tenant = await createTenant('ret-dup');
      const { orderId, itemId } = await partlyReceived(tenant);

      const response = await returnGoods(tenant, orderId, {
        location: InventoryLocation.GODOWN,
        lines: [
          { purchaseOrderItem: itemId, quantity: 1 },
          { purchaseOrderItem: itemId, quantity: 1 },
        ],
        idempotencyKey: newKey('dup'),
      });
      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.PURCHASE_ITEM_DUPLICATE);
    });

    it('is ADMIN and MANAGER only; STAFF can read the history', async () => {
      const tenant = await createTenant('ret-perm');
      const { orderId, itemId } = await partlyReceived(tenant);
      const body = (label: string) => ({
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: itemId, quantity: 1 }],
        idempotencyKey: newKey(label),
      });

      const staff = await returnGoods(tenant, orderId, body('staff'), tenant.staff);
      expect(staff.status).toBe(403);
      expect(errorCode(staff.body)).toBe(ErrorCode.PERMISSION_DENIED);

      expect((await returnGoods(tenant, orderId, body('admin'), tenant.admin)).status).toBe(200);
      expect((await returnGoods(tenant, orderId, body('mgr'), tenant.manager)).status).toBe(200);

      const history = await authed(
        'get',
        `${ROUTES.orders}/${orderId}/returns`,
        tenant.staff,
        tenant.companyId,
      ).send();
      expect(history.status).toBe(200);
      const items = record(successData(history.body))['items'];
      expect(Array.isArray(items) ? items.length : -1).toBe(2);
    });
  });

  /* ======================================================================= */
  /* Idempotency                                                             */
  /* ======================================================================= */

  describe('idempotency', () => {
    it('replays the same key with the same payload without receiving twice', async () => {
      const tenant = await createTenant('idem-replay');
      const order = await createSubmittedOrder(tenant);
      const line = order.items[0]!;
      const key = newKey('replay');

      const body = {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: line.id, quantity: 25 }],
        idempotencyKey: key,
      };

      const first = await receive(tenant, order.id, body);
      expect(first.status).toBe(200);
      expect(asReceiving(successData(first.body)).replayed).toBe(false);

      const second = await receive(tenant, order.id, body);
      expect(second.status).toBe(200);
      const replay = asReceiving(successData(second.body));
      expect(replay.replayed).toBe(true);
      expect(replay.receipt.id).toBe(asReceiving(successData(first.body)).receipt.id);

      // Applied exactly once.
      expect(await quantityAt(tenant.companyId, line.variant!.variantId, InventoryLocation.GODOWN))
        .toBe(25);
      expect(await receiptModel.countDocuments({ purchaseOrder: order.id })).toBe(1);
      expect(await movementModel.countDocuments({ company: tenant.companyId })).toBe(1);

      const stored = await orderModel.findById(order.id).exec();
      expect(stored?.items[0]?.receivedQuantity).toBe(25);
    });

    it('replays when only the note changed', async () => {
      // `notes` is excluded from the fingerprint: it is a human remark, not part
      // of what the delivery did.
      const tenant = await createTenant('idem-notes');
      const order = await createSubmittedOrder(tenant);
      const key = newKey('notes');

      const first = await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 10 }],
        idempotencyKey: key,
        notes: 'first wording',
      });
      expect(first.status).toBe(200);

      const second = await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 10 }],
        idempotencyKey: key,
        notes: 'tidied up wording',
      });
      expect(second.status).toBe(200);
      expect(asReceiving(successData(second.body)).replayed).toBe(true);
      expect(await movementModel.countDocuments({ company: tenant.companyId })).toBe(1);
    });

    it('replays regardless of the order the lines arrive in', async () => {
      const tenant = await createTenant('idem-order');
      const order = await createSubmittedOrder(tenant, [
        { variant: tenant.variantIds[0]!, orderedQuantity: 5, unitPurchasePricePaise: 10 },
        { variant: tenant.variantIds[1]!, orderedQuantity: 5, unitPurchasePricePaise: 10 },
      ]);
      const key = newKey('reorder');
      const lines = order.items.map((item) => ({ purchaseOrderItem: item.id, quantity: 2 }));

      const first = await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines,
        idempotencyKey: key,
      });
      expect(first.status).toBe(200);

      const second = await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines: [...lines].reverse(),
        idempotencyKey: key,
      });
      expect(second.status).toBe(200);
      expect(asReceiving(successData(second.body)).replayed).toBe(true);
    });

    it('refuses the same key with a different payload', async () => {
      const tenant = await createTenant('idem-conflict');
      const order = await createSubmittedOrder(tenant);
      const key = newKey('conflict');

      await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 10 }],
        idempotencyKey: key,
      });

      const changedQuantity = await receive(tenant, order.id, {
        location: InventoryLocation.SHOP,
        lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 11 }],
        idempotencyKey: key,
      });
      expect(changedQuantity.status).toBe(409);
      expect(errorCode(changedQuantity.body)).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);

      const changedLocation = await receive(tenant, order.id, {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 10 }],
        idempotencyKey: key,
      });
      expect(changedLocation.status).toBe(409);
      expect(errorCode(changedLocation.body)).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);

      // Still exactly one delivery.
      expect(await receiptModel.countDocuments({ purchaseOrder: order.id })).toBe(1);
    });

    it('scopes keys per company, so two tenants may use the same one', async () => {
      const a = await createTenant('idem-t-a');
      const b = await createTenant('idem-t-b');
      const key = 'shared-tenant-key-000001';

      for (const tenant of [a, b]) {
        const order = await createSubmittedOrder(tenant);
        const response = await receive(tenant, order.id, {
          location: InventoryLocation.SHOP,
          lines: [{ purchaseOrderItem: order.items[0]!.id, quantity: 5 }],
          idempotencyKey: key,
        });
        expect(response.status).toBe(200);
        expect(asReceiving(successData(response.body)).replayed).toBe(false);
      }

      expect(await receiptModel.countDocuments({ company: a.companyId })).toBe(1);
      expect(await receiptModel.countDocuments({ company: b.companyId })).toBe(1);
    });
  });

  /* ======================================================================= */
  /* Concurrency                                                             */
  /* ======================================================================= */

  describe('concurrency', () => {
    it('five concurrent identical receives apply exactly once', async () => {
      const tenant = await createTenant('conc-same-key');
      const order = await createSubmittedOrder(tenant);
      const line = order.items[0]!;
      const key = newKey('conc-identical');

      const body = {
        location: InventoryLocation.GODOWN,
        lines: [{ purchaseOrderItem: line.id, quantity: 20 }],
        idempotencyKey: key,
      };

      const responses = await Promise.all(
        Array.from({ length: 5 }, () => receive(tenant, order.id, body)),
      );

      // Every caller succeeds — the losers of the race replay the winner's
      // result rather than receiving a conflict.
      for (const response of responses) {
        expect(response.status).toBe(200);
      }
      const applied = responses.filter(
        (response) => !asReceiving(successData(response.body)).replayed,
      );
      expect(applied.length).toBe(1);

      expect(await receiptModel.countDocuments({ purchaseOrder: order.id })).toBe(1);
      expect(await movementModel.countDocuments({ company: tenant.companyId })).toBe(1);
      expect(await quantityAt(tenant.companyId, line.variant!.variantId, InventoryLocation.GODOWN))
        .toBe(20);

      const stored = await orderModel.findById(order.id).exec();
      expect(stored?.items[0]?.receivedQuantity).toBe(20);
    });

    it('two concurrent receives of 7 against 10 ordered: one wins, no over-receipt', async () => {
      // The section 60 scenario, exactly.
      const tenant = await createTenant('conc-over');
      const order = await createSubmittedOrder(tenant, [
        { variant: tenant.variantIds[0]!, orderedQuantity: 10, unitPurchasePricePaise: 100 },
      ]);
      const line = order.items[0]!;

      const [a, b] = await Promise.all([
        receive(tenant, order.id, {
          location: InventoryLocation.SHOP,
          lines: [{ purchaseOrderItem: line.id, quantity: 7 }],
          idempotencyKey: newKey('race-a'),
        }),
        receive(tenant, order.id, {
          location: InventoryLocation.SHOP,
          lines: [{ purchaseOrderItem: line.id, quantity: 7 }],
          idempotencyKey: newKey('race-b'),
        }),
      ]);

      const statuses = [a.status, b.status].sort();
      expect(statuses).toEqual([200, 409]);

      const failed = a.status === 409 ? a : b;
      expect(errorCode(failed.body)).toBe(ErrorCode.RECEIVING_EXCEEDS_ORDERED);

      // Exactly 7 received, exactly 7 in stock, exactly one movement.
      const stored = await orderModel.findById(order.id).exec();
      expect(stored?.items[0]?.receivedQuantity).toBe(7);
      expect(stored?.status).toBe(PurchaseOrderStatus.PARTIAL);
      expect(await quantityAt(tenant.companyId, line.variant!.variantId, InventoryLocation.SHOP))
        .toBe(7);
      expect(await movementModel.countDocuments({ company: tenant.companyId })).toBe(1);
      expect(await receiptModel.countDocuments({ purchaseOrder: order.id })).toBe(1);
    });

    it('many concurrent partial receives never exceed the ordered quantity', async () => {
      const tenant = await createTenant('conc-partial');
      const order = await createSubmittedOrder(tenant, [
        { variant: tenant.variantIds[0]!, orderedQuantity: 10, unitPurchasePricePaise: 100 },
      ]);
      const line = order.items[0]!;

      // Ten requests for 3 each against 10 ordered: at most three can fit.
      const responses = await Promise.all(
        Array.from({ length: 10 }, () =>
          receive(tenant, order.id, {
            location: InventoryLocation.GODOWN,
            lines: [{ purchaseOrderItem: line.id, quantity: 3 }],
            idempotencyKey: newKey('storm'),
          }),
        ),
      );

      const succeeded = responses.filter((response) => response.status === 200);
      expect(succeeded.length).toBe(3);

      const stored = await orderModel.findById(order.id).exec();
      expect(stored?.items[0]?.receivedQuantity).toBe(9);
      expect(await quantityAt(tenant.companyId, line.variant!.variantId, InventoryLocation.GODOWN))
        .toBe(9);
      expect(await movementModel.countDocuments({ company: tenant.companyId })).toBe(3);
      expect(await receiptModel.countDocuments({ purchaseOrder: order.id })).toBe(3);
    });

    it('concurrent order creation produces distinct numbers', async () => {
      const tenant = await createTenant('conc-numbers');

      const responses = await Promise.all(
        Array.from({ length: 8 }, () =>
          authed('post', ROUTES.orders, tenant.manager, tenant.companyId).send({
            supplier: tenant.supplierId,
            items: [
              { variant: tenant.variantIds[0]!, orderedQuantity: 1, unitPurchasePricePaise: 100 },
            ],
          }),
        ),
      );

      for (const response of responses) {
        expect(response.status).toBe(201);
      }

      const numbers = responses.map(
        (response) => asOrder(successData(response.body)).purchaseOrderNumber,
      );
      // The whole reason for an atomic counter rather than count-and-add-one.
      expect(new Set(numbers).size).toBe(8);
    });

    it('keeps the ledger reconciled with the order after a receiving storm', async () => {
      const tenant = await createTenant('conc-reconcile');
      const order = await createSubmittedOrder(tenant, [
        { variant: tenant.variantIds[0]!, orderedQuantity: 50, unitPurchasePricePaise: 100 },
      ]);
      const line = order.items[0]!;

      await Promise.all(
        Array.from({ length: 12 }, () =>
          receive(tenant, order.id, {
            location: InventoryLocation.SHOP,
            lines: [{ purchaseOrderItem: line.id, quantity: 5 }],
            idempotencyKey: newKey('reconcile'),
          }),
        ),
      );

      const stored = await orderModel.findById(order.id).exec();
      const received = stored!.items[0]!.receivedQuantity;

      // Whatever interleaving occurred, three totals must agree exactly.
      const movements = await movementModel.find({ company: tenant.companyId }).exec();
      const ledgerTotal = movements.reduce((sum, movement) => sum + movement.quantity, 0);
      const onHand = await quantityAt(
        tenant.companyId,
        line.variant!.variantId,
        InventoryLocation.SHOP,
      );

      expect(received).toBe(ledgerTotal);
      expect(received).toBe(onHand);
      expect(received).toBeLessThanOrEqual(50);
      expect(stored?.status).toBe(
        received === 50 ? PurchaseOrderStatus.RECEIVED : PurchaseOrderStatus.PARTIAL,
      );
    });
  });

  /* ======================================================================= */
  /* Indexes                                                                 */
  /* ======================================================================= */

  describe('indexes', () => {
    it('declares the uniqueness rules the correctness of this module rests on', async () => {
      const supplierIndexes = await supplierModel.collection.indexes();
      const orderIndexes = await orderModel.collection.indexes();
      const receiptIndexes = await receiptModel.collection.indexes();

      const unique = (indexes: { key: Record<string, unknown>; unique?: boolean }[]) =>
        indexes.filter((index) => index.unique === true).map((index) => Object.keys(index.key).join(','));

      expect(unique(supplierIndexes)).toContain('company,nameLower');
      expect(unique(orderIndexes)).toContain('company,purchaseOrderNumber');
      expect(unique(receiptIndexes)).toContain('company,idempotencyKey');
      expect(unique(await connection.collection('purchase_returns').indexes())).toContain(
        'company,idempotencyKey',
      );
    });
  });
});
