/**
 * Low stock, reorder policy and the notification centre, end to end.
 *
 * TRANSACTIONS ARE REQUIRED, because every stock mutation this suite drives
 * runs inside one and the notifications it asserts are raised from that
 * transaction's after-commit hook. Against a standalone mongod every mutation
 * would be refused, and a suite that can only assert refusals proves nothing.
 *
 * NOTHING IS SENT ANYWHERE. `PUSH_DELIVERY_PROVIDER` is bound to
 * `FakePushProvider` for the whole suite, so the delivery path — recipient
 * resolution, preference filtering, token lookup, invalid-token retirement — is
 * exercised in full without a network call, an Expo account or a device. No
 * assertion in this file claims a real push was delivered, because none was.
 */
import type { INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Connection, Model } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';

import { ErrorCode } from '@/common';
import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import { InventoryLocation } from '@/modules/inventory/enums/inventory-location.enum';
import { StockState } from '@/modules/inventory/enums/stock-state.enum';
import { Inventory, type InventoryDocument } from '@/modules/inventory/schemas/inventory.schema';
import { calculateStockState } from '@/modules/inventory/stock-state';
import { recalculateStatePipeline } from '@/modules/inventory/stock-state.pipeline';
import { TransactionService } from '@/modules/inventory/transaction.service';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';
import { dropTestDatabase, resolveTestDatabase } from '@/testing/test-database';

import { FakePushProvider } from './delivery/fake-push.provider';
import { PUSH_DELIVERY_PROVIDER } from './delivery/push-delivery';
import { NotificationType } from './enums/notification-type.enum';
import { PushPlatform } from './enums/push-platform.enum';
import { Notification, type NotificationDocument } from './schemas/notification.schema';
import { PushToken, type PushTokenDocument } from './schemas/push-token.schema';

const DEFAULT_URI = 'mongodb://127.0.0.1:27018/stocker_test_notifications?replicaSet=rstest';

/*
 * Resolved through `resolveTestDatabase`, which REFUSES any name that is not a
 * test database — `afterAll` drops whatever it connects to, so a mistyped
 * override must not be able to reach a real deployment.
 */
const TEST_TARGET = resolveTestDatabase(DEFAULT_URI, 'NOTIFICATIONS_TEST_MONGODB_URI');

function applyTestEnvironment(): void {
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = TEST_TARGET.uri;
  // SET, never deleted — a dbName from the developer's own .env would win over
  // the URI and silently redirect the database this suite drops.
  process.env.MONGODB_DB_NAME = TEST_TARGET.dbName;
  process.env.API_PREFIX = 'api/v1';
  process.env.CORS_ORIGINS = '*';
  process.env.JWT_ACCESS_SECRET = 'test-access-secret-0123456789-abcdefghijklmnop';
  process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-0123456789-abcdefghijklmnop';
  process.env.JWT_ACCESS_TTL = '15m';
  process.env.JWT_REFRESH_TTL = '30d';
  process.env.BCRYPT_ROUNDS = '10';
  // Dozens of registrations from one address, which the real limit refuses.
  // The limiter is asserted for real in `src/security/security.e2e.spec.ts`.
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
  inventory: '/api/v1/inventory',
  lowStock: '/api/v1/inventory/low-stock',
  stockIn: '/api/v1/inventory/stock-in',
  stockOut: '/api/v1/inventory/stock-out',
  transfers: '/api/v1/inventory/transfers',
  notifications: '/api/v1/notifications',
  unreadCount: '/api/v1/notifications/unread-count',
  preferences: '/api/v1/notifications/preferences',
  readAll: '/api/v1/notifications/read-all',
  pushToken: '/api/v1/notifications/push-token',
  deactivateToken: '/api/v1/notifications/push-token/deactivate',
  inventoryReport: '/api/v1/reports/inventory/summary',
} as const;

/** A syntactically valid Expo address. Registered nowhere; sends nothing. */
function fakeExpoToken(suffix: string): string {
  return `ExponentPushToken[${suffix.padEnd(22, 'x').slice(0, 22)}]`;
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

function num(source: Record<string, unknown>, key: string): number {
  const value = source[key];
  if (typeof value !== 'number') {
    throw new Error(`expected a number at "${key}", received ${describeValue(value)}`);
  }
  return value;
}

function str(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  if (typeof value !== 'string') {
    throw new Error(`expected a string at "${key}", received ${describeValue(value)}`);
  }
  return value;
}

interface Actor {
  email: string;
  userId: string;
  token: string;
}

interface Tenant {
  companyId: string;
  admin: Actor;
  manager: Actor;
  staff: Actor;
  variantId: string;
}

let keyCounter = 0;
function newKey(label = 'n'): string {
  keyCounter += 1;
  return `${label}-notify-key-${String(keyCounter).padStart(6, '0')}`;
}

describe('Low stock, reorder policy and notifications (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let inventoryModel: Model<InventoryDocument>;
  let notificationModel: Model<NotificationDocument>;
  let pushTokenModel: Model<PushTokenDocument>;
  let transactions: TransactionService;
  let push: FakePushProvider;

  beforeAll(async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppModule } = require('@/app.module') as typeof import('@/app.module');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      // THE ONLY OVERRIDE IN THIS SUITE. Everything else is the real wiring.
      .overrideProvider(PUSH_DELIVERY_PROVIDER)
      .useClass(FakePushProvider)
      .compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1', { exclude: [] });
    await app.init();

    server = app.getHttpServer() as Server;
    connection = app.get<Connection>(getConnectionToken());
    userModel = app.get(getModelToken(User.name));
    inventoryModel = app.get(getModelToken(Inventory.name));
    notificationModel = app.get(getModelToken(Notification.name));
    pushTokenModel = app.get(getModelToken(PushToken.name));
    transactions = app.get(TransactionService);
    push = app.get<FakePushProvider>(PUSH_DELIVERY_PROVIDER);

    if (!transactions.isSupported()) {
      throw new Error(
        `This suite needs a transaction-capable MongoDB. Detected: ${transactions.getCapability().topology}. ` +
          'See apps/api/docs/inventory.md.',
      );
    }

    // The deduplication index is the guarantee this suite leans on hardest, so
    // it is built explicitly rather than left to autoIndex timing.
    await Promise.all([
      inventoryModel.syncIndexes(),
      notificationModel.syncIndexes(),
      pushTokenModel.syncIndexes(),
      userModel.syncIndexes(),
    ]);
  }, 180_000);

  afterAll(async () => {
    await dropTestDatabase(connection);
    await app.close();
  });

  beforeEach(async () => {
    push.reset();

    await Promise.all([
      notificationModel.deleteMany({}).exec(),
      pushTokenModel.deleteMany({}).exec(),
      connection.collection('notification_preferences').deleteMany({}),
      connection.collection('inventory_movements').deleteMany({}),
      inventoryModel.deleteMany({}).exec(),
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
    const email = `${name}.${String(emailCounter)}@notify.test`;
    const response = await request(server)
      .post(ROUTES.register)
      .send({ name: `Notify ${name}`, email, password: PASSWORD });

    expect(response.status).toBe(201);
    const data = asRecord(successData(response.body));
    return {
      email,
      userId: str(asRecord(data['user']), 'id'),
      token: str(data, 'accessToken'),
    };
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
      name: `Notify ${prefix} ${String(emailCounter)}`,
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
      name: 'Shoes',
    });
    const brand = await authed('post', ROUTES.brands, admin, companyId).send({ name: 'Nike' });

    const product = await authed('post', ROUTES.products, admin, companyId).send({
      articleNo: `NTF-${prefix.toUpperCase()}-1`,
      articleName: `${prefix} Air Max`,
      category: str(asRecord(successData(category.body)), 'id'),
      brand: str(asRecord(successData(brand.body)), 'id'),
      basePurchasePricePaise: 300000,
      baseSellingPricePaise: 499900,
      unit: 'PAIR',
      variants: [{ size: '9', color: 'Black' }],
    });
    expect(product.status).toBe(201);

    const variants = asRecord(successData(product.body))['variants'];
    if (!Array.isArray(variants) || variants.length === 0) {
      throw new Error('product has no variant');
    }

    return { companyId, admin, manager, staff, variantId: str(asRecord(variants[0]), 'id') };
  }

  /** Stocks a position and returns its inventory id. */
  async function stockIn(
    tenant: Tenant,
    quantity: number,
    location: InventoryLocation = InventoryLocation.SHOP,
  ): Promise<string> {
    const response = await authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
      variant: tenant.variantId,
      location,
      quantity,
      idempotencyKey: newKey('in'),
    });
    expect(response.status).toBe(200);

    const inventory = asRecord(successData(response.body))['inventory'];
    if (!Array.isArray(inventory) || inventory.length === 0) {
      throw new Error('stock-in returned no position');
    }
    return str(asRecord(inventory[0]), 'id');
  }

  async function stockOut(
    tenant: Tenant,
    quantity: number,
    location: InventoryLocation = InventoryLocation.SHOP,
  ): Promise<Record<string, unknown>> {
    const response = await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
      variant: tenant.variantId,
      location,
      quantity,
      idempotencyKey: newKey('out'),
    });
    expect(response.status).toBe(200);

    const inventory = asRecord(successData(response.body))['inventory'];
    if (!Array.isArray(inventory) || inventory.length === 0) {
      throw new Error('stock-out returned no position');
    }
    return asRecord(inventory[0]);
  }

  async function setReorder(
    tenant: Tenant,
    inventoryId: string,
    body: Record<string, unknown>,
    actor: Actor = tenant.manager,
  ) {
    return authed(
      'patch',
      `${ROUTES.inventory}/${inventoryId}/reorder-settings`,
      actor,
      tenant.companyId,
    ).send(body);
  }

  /** Every notification held for one user, newest first. */
  async function inboxOf(actor: Actor): Promise<NotificationDocument[]> {
    return notificationModel
      .find({ recipient: actor.userId })
      .sort({ createdAt: -1, _id: -1 })
      .exec();
  }

  /* ======================================================================== */
  /* The rule, as the database implements it                                  */
  /* ======================================================================== */

  describe('stock-state derivation', () => {
    /*
     * THE PARITY TEST.
     *
     * `calculateStockState` (TypeScript) and `stateExpression` (MongoDB) are
     * two implementations of one rule. That duplication is deliberate — the
     * pipeline version is what makes the quantity change and the state
     * derivation atomic — and this is the test that stops them drifting.
     */
    const TABLE: { quantity: number; reorderPoint: number | null }[] = [
      { quantity: 0, reorderPoint: null },
      { quantity: 0, reorderPoint: 0 },
      { quantity: 0, reorderPoint: 5 },
      { quantity: 1, reorderPoint: null },
      { quantity: 1, reorderPoint: 0 },
      { quantity: 1, reorderPoint: 1 },
      { quantity: 4, reorderPoint: 5 },
      { quantity: 5, reorderPoint: 5 },
      { quantity: 6, reorderPoint: 5 },
      { quantity: 999, reorderPoint: 1000 },
      { quantity: 1000, reorderPoint: 1000 },
      { quantity: 1001, reorderPoint: 1000 },
    ];

    it.each(TABLE)(
      'agrees with the TypeScript rule for quantity $quantity / point $reorderPoint',
      async ({ quantity, reorderPoint }) => {
        const tenant = await createTenant('parity');
        const inventoryId = await stockIn(tenant, Math.max(quantity, 1));

        // The quantity and the policy are written directly, then the SAME
        // pipeline the write path uses re-derives the state from them. This
        // isolates the derivation from the arithmetic that normally precedes it.
        await inventoryModel
          .updateOne({ _id: inventoryId }, { $set: { quantity, reorderPoint } })
          .exec();
        await inventoryModel
          .updateOne({ _id: inventoryId }, recalculateStatePipeline(), { updatePipeline: true })
          .exec();

        const stored = await inventoryModel.findById(inventoryId).exec();
        expect(stored?.stockState).toBe(calculateStockState(quantity, reorderPoint));
      },
    );

    it('sets NORMAL on a first stock-in, with no policy configured', async () => {
      const tenant = await createTenant('first');
      const inventoryId = await stockIn(tenant, 10);

      const stored = await inventoryModel.findById(inventoryId).exec();
      expect(stored?.stockState).toBe(StockState.NORMAL);
      expect(stored?.previousStockState).toBe(StockState.NORMAL);
      expect(stored?.reorderPoint).toBeNull();
      expect(stored?.isReorderEnabled).toBe(true);
    });

    it('bumps stateVersion only when the state actually changes', async () => {
      const tenant = await createTenant('version');
      const inventoryId = await stockIn(tenant, 10);
      await setReorder(tenant, inventoryId, { reorderPoint: 5 });

      const before = await inventoryModel.findById(inventoryId).exec();
      const versionAtNormal = before?.stateVersion ?? -1;

      // Still NORMAL: 10 -> 8, both above the point of 5.
      await stockOut(tenant, 2);
      const unchanged = await inventoryModel.findById(inventoryId).exec();
      expect(unchanged?.stockState).toBe(StockState.NORMAL);
      expect(unchanged?.stateVersion).toBe(versionAtNormal);

      // Crosses: 8 -> 4, below the point.
      await stockOut(tenant, 4);
      const crossed = await inventoryModel.findById(inventoryId).exec();
      expect(crossed?.stockState).toBe(StockState.LOW);
      expect(crossed?.stateVersion).toBe(versionAtNormal + 1);
    });

    it('reports OUT_OF_STOCK at zero even with no reorder policy', async () => {
      const tenant = await createTenant('empty');
      const inventoryId = await stockIn(tenant, 3);
      await stockOut(tenant, 3);

      const stored = await inventoryModel.findById(inventoryId).exec();
      expect(stored?.stockState).toBe(StockState.OUT_OF_STOCK);
    });

    it('re-derives across a transfer, on both sides', async () => {
      const tenant = await createTenant('transfer');
      const shopId = await stockIn(tenant, 10, InventoryLocation.SHOP);
      await setReorder(tenant, shopId, { reorderPoint: 8 });

      const moved = await authed('post', ROUTES.transfers, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 4,
        idempotencyKey: newKey('xfer'),
      });
      expect(moved.status).toBe(200);

      const shop = await inventoryModel.findById(shopId).exec();
      const godown = await inventoryModel
        .findOne({ variant: tenant.variantId, location: InventoryLocation.GODOWN })
        .exec();

      expect(shop?.quantity).toBe(6);
      expect(shop?.stockState).toBe(StockState.LOW);
      // The destination is a fresh upsert: no policy, positive quantity.
      expect(godown?.quantity).toBe(4);
      expect(godown?.stockState).toBe(StockState.NORMAL);
    });
  });

  /* ======================================================================== */
  /* Reorder settings                                                         */
  /* ======================================================================== */

  describe('reorder settings', () => {
    it('lets a MANAGER set a point and a target', async () => {
      const tenant = await createTenant('set');
      const inventoryId = await stockIn(tenant, 50);

      const response = await setReorder(tenant, inventoryId, {
        reorderPoint: 10,
        reorderTarget: 40,
      });
      expect(response.status).toBe(200);

      const position = asRecord(asRecord(successData(response.body))['inventory']);
      expect(num(position, 'reorderPoint')).toBe(10);
      expect(num(position, 'reorderTarget')).toBe(40);
      expect(str(position, 'stockState')).toBe(StockState.NORMAL);
      // 40 - 50, floored at zero. Above the target, nothing to order.
      expect(num(position, 'suggestedReplenishment')).toBe(0);
    });

    it('refuses STAFF — reading alerts is not the same as setting them', async () => {
      const tenant = await createTenant('staff');
      const inventoryId = await stockIn(tenant, 50);

      const response = await setReorder(tenant, inventoryId, { reorderPoint: 10 }, tenant.staff);
      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });

    it('lets an ADMIN set them too', async () => {
      const tenant = await createTenant('admin');
      const inventoryId = await stockIn(tenant, 50);

      const response = await setReorder(tenant, inventoryId, { reorderPoint: 10 }, tenant.admin);
      expect(response.status).toBe(200);
    });

    it('refuses a target below the point', async () => {
      const tenant = await createTenant('invert');
      const inventoryId = await stockIn(tenant, 50);

      const response = await setReorder(tenant, inventoryId, {
        reorderPoint: 20,
        reorderTarget: 10,
      });
      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('refuses a point raised above the STORED target', async () => {
      // The comparison a DTO cannot make: only one of the two is in the body.
      const tenant = await createTenant('stored');
      const inventoryId = await stockIn(tenant, 50);
      expect(
        (await setReorder(tenant, inventoryId, { reorderPoint: 5, reorderTarget: 20 })).status,
      ).toBe(200);

      const response = await setReorder(tenant, inventoryId, { reorderPoint: 30 });
      expect(response.status).toBe(400);
    });

    it('refuses a negative point and a non-integer point', async () => {
      const tenant = await createTenant('bounds');
      const inventoryId = await stockIn(tenant, 50);

      for (const value of [-1, 2.5]) {
        const response = await setReorder(tenant, inventoryId, { reorderPoint: value });
        expect(response.status).toBe(400);
      }
    });

    it('refuses a point beyond the storable maximum', async () => {
      const tenant = await createTenant('ceiling');
      const inventoryId = await stockIn(tenant, 50);

      const response = await setReorder(tenant, inventoryId, { reorderPoint: 10_000_001 });
      expect(response.status).toBe(400);
    });

    it('treats an omitted field as "leave alone" and null as "clear"', async () => {
      const tenant = await createTenant('patch');
      const inventoryId = await stockIn(tenant, 50);

      expect(
        (await setReorder(tenant, inventoryId, { reorderPoint: 10, reorderTarget: 40 })).status,
      ).toBe(200);

      // Only the target is named. The point must survive.
      const cleared = await setReorder(tenant, inventoryId, { reorderTarget: null });
      expect(cleared.status).toBe(200);

      const position = asRecord(asRecord(successData(cleared.body))['inventory']);
      expect(num(position, 'reorderPoint')).toBe(10);
      expect(position['reorderTarget']).toBeNull();
      expect(position['suggestedReplenishment']).toBeNull();
    });

    it('clearing the point returns the position to NORMAL', async () => {
      const tenant = await createTenant('unset');
      const inventoryId = await stockIn(tenant, 3);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);

      const stored = await inventoryModel.findById(inventoryId).exec();
      expect(stored?.stockState).toBe(StockState.LOW);

      const cleared = await setReorder(tenant, inventoryId, { reorderPoint: null });
      expect(cleared.status).toBe(200);
      expect(str(asRecord(asRecord(successData(cleared.body))['inventory']), 'stockState')).toBe(
        StockState.NORMAL,
      );
    });

    it('recalculates immediately when the policy alone changes', async () => {
      const tenant = await createTenant('recalc');
      const inventoryId = await stockIn(tenant, 20);

      const response = await setReorder(tenant, inventoryId, { reorderPoint: 100 });
      expect(response.status).toBe(200);

      // Not a single unit moved, and the position is low.
      const position = asRecord(asRecord(successData(response.body))['inventory']);
      expect(num(position, 'quantity')).toBe(20);
      expect(str(position, 'stockState')).toBe(StockState.LOW);
    });

    it('404s for an unknown id and for a well-formed id that is not one', async () => {
      const tenant = await createTenant('missing');

      const malformed = await setReorder(tenant, 'not-an-id', { reorderPoint: 1 });
      expect(malformed.status).toBe(404);

      const absent = await setReorder(tenant, '507f1f77bcf86cd799439011', { reorderPoint: 1 });
      expect(absent.status).toBe(404);
    });

    it('404s for another company position — not 403, which would confirm it exists', async () => {
      // Sequentially, not in parallel: each `createTenant` drives a dozen
      // requests, and two fixtures racing overwhelms the test server.
      const a = await createTenant('own');
      const b = await createTenant('other');
      const foreignId = await stockIn(b, 10);

      const response = await setReorder(a, foreignId, { reorderPoint: 5 });
      expect(response.status).toBe(404);

      // And it really is untouched.
      const stored = await inventoryModel.findById(foreignId).exec();
      expect(stored?.reorderPoint).toBeNull();
    });
  });

  /* ======================================================================== */
  /* Notifications from stock movement                                        */
  /* ======================================================================== */

  describe('alerting on transitions', () => {
    it('notifies ADMIN and MANAGER, but not STAFF, on NORMAL -> LOW', async () => {
      const tenant = await createTenant('low');
      const inventoryId = await stockIn(tenant, 20);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 5 })).status).toBe(200);

      await stockOut(tenant, 16);

      const [admin, manager, staff] = await Promise.all([
        inboxOf(tenant.admin),
        inboxOf(tenant.manager),
        inboxOf(tenant.staff),
      ]);

      expect(admin).toHaveLength(1);
      expect(manager).toHaveLength(1);
      // Section 21: alerts go to people who can act on them.
      expect(staff).toHaveLength(0);
      expect(admin[0]?.type).toBe(NotificationType.LOW_STOCK);
      expect(admin[0]?.title).toContain('Low stock');
      expect(admin[0]?.title).toContain('Air Max');
    });

    it('does NOT notify again while the position stays LOW — the anti-spam rule', async () => {
      const tenant = await createTenant('spam');
      const inventoryId = await stockIn(tenant, 20);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);

      await stockOut(tenant, 12); // 20 -> 8. NORMAL -> LOW. One notification.
      expect(await inboxOf(tenant.admin)).toHaveLength(1);

      // Four more sales, every one of them leaving the position LOW.
      await stockOut(tenant, 1);
      await stockOut(tenant, 1);
      await stockOut(tenant, 1);
      await stockOut(tenant, 1);

      const inbox = await inboxOf(tenant.admin);
      expect(inbox).toHaveLength(1);

      const stored = await inventoryModel.findById(inventoryId).exec();
      expect(stored?.quantity).toBe(4);
      expect(stored?.stockState).toBe(StockState.LOW);
    });

    it('notifies on LOW -> OUT_OF_STOCK, as a second, different alert', async () => {
      const tenant = await createTenant('empty2');
      const inventoryId = await stockIn(tenant, 20);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);

      await stockOut(tenant, 12); // LOW
      await stockOut(tenant, 8); // OUT_OF_STOCK

      const inbox = await inboxOf(tenant.admin);
      expect(inbox).toHaveLength(2);
      expect(inbox[0]?.type).toBe(NotificationType.OUT_OF_STOCK);
      expect(inbox[1]?.type).toBe(NotificationType.LOW_STOCK);
      expect(inbox[0]?.title).toContain('Out of stock');
    });

    it('notifies on NORMAL -> OUT_OF_STOCK once, not twice', async () => {
      const tenant = await createTenant('straight');
      const inventoryId = await stockIn(tenant, 20);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);

      await stockOut(tenant, 20); // Crosses both boundaries in one movement.

      const inbox = await inboxOf(tenant.admin);
      expect(inbox).toHaveLength(1);
      expect(inbox[0]?.type).toBe(NotificationType.OUT_OF_STOCK);
    });

    it('stays silent when stock arrives back — OUT_OF_STOCK -> LOW is good news', async () => {
      const tenant = await createTenant('back');
      const inventoryId = await stockIn(tenant, 5);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);
      await stockOut(tenant, 5); // OUT_OF_STOCK.

      const before = await inboxOf(tenant.admin);
      await stockIn(tenant, 3); // Back to LOW.

      expect(await inboxOf(tenant.admin)).toHaveLength(before.length);
      const stored = await inventoryModel.findById(inventoryId).exec();
      expect(stored?.stockState).toBe(StockState.LOW);
    });

    it('stays silent on recovery to NORMAL', async () => {
      const tenant = await createTenant('recover');
      const inventoryId = await stockIn(tenant, 20);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);
      await stockOut(tenant, 12);

      const afterLow = await inboxOf(tenant.admin);
      await stockIn(tenant, 50);

      expect(await inboxOf(tenant.admin)).toHaveLength(afterLow.length);
      const stored = await inventoryModel.findById(inventoryId).exec();
      expect(stored?.stockState).toBe(StockState.NORMAL);
    });

    it('re-alerts after a genuine round trip: LOW -> NORMAL -> LOW', async () => {
      // The counterpart to the anti-spam test. Suppression must not become
      // permanent silence — a position that recovers and falls again is a new
      // event, and the `stateVersion` bump is what distinguishes the two.
      const tenant = await createTenant('cycle');
      const inventoryId = await stockIn(tenant, 20);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);

      await stockOut(tenant, 12); // -> LOW     (1)
      await stockIn(tenant, 20); // -> NORMAL  (silent)
      await stockOut(tenant, 20); // -> LOW     (2)

      expect(await inboxOf(tenant.admin)).toHaveLength(2);
      const stored = await inventoryModel.findById(inventoryId).exec();
      expect(stored?.stockState).toBe(StockState.LOW);
    });

    it('stays silent for a muted position, while still tracking its state', async () => {
      const tenant = await createTenant('muted');
      const inventoryId = await stockIn(tenant, 20);
      expect(
        (await setReorder(tenant, inventoryId, { reorderPoint: 10, isReorderEnabled: false }))
          .status,
      ).toBe(200);

      await stockOut(tenant, 15);

      expect(await inboxOf(tenant.admin)).toHaveLength(0);
      // The state is still correct — muting suppresses the alert, not the truth.
      const stored = await inventoryModel.findById(inventoryId).exec();
      expect(stored?.stockState).toBe(StockState.LOW);
    });

    it('notifies when a policy change alone creates the condition', async () => {
      const tenant = await createTenant('policy');
      const inventoryId = await stockIn(tenant, 20);

      expect((await setReorder(tenant, inventoryId, { reorderPoint: 100 })).status).toBe(200);

      const inbox = await inboxOf(tenant.admin);
      expect(inbox).toHaveLength(1);
      expect(inbox[0]?.type).toBe(NotificationType.LOW_STOCK);
    });

    it('never notifies a member of another company', async () => {
      // Sequentially, not in parallel: each `createTenant` drives a dozen
      // requests, and two fixtures racing overwhelms the test server.
      const a = await createTenant('tenant-a');
      const b = await createTenant('tenant-b');
      const inventoryId = await stockIn(a, 20);
      expect((await setReorder(a, inventoryId, { reorderPoint: 10 })).status).toBe(200);

      await stockOut(a, 12);

      expect(await inboxOf(a.admin)).toHaveLength(1);
      expect(await inboxOf(b.admin)).toHaveLength(0);
      expect(await inboxOf(b.manager)).toHaveLength(0);
    });

    it('carries the operational detail a person needs, and no ids in the text', async () => {
      const tenant = await createTenant('detail');
      const inventoryId = await stockIn(tenant, 20);
      expect(
        (await setReorder(tenant, inventoryId, { reorderPoint: 10, reorderTarget: 50 })).status,
      ).toBe(200);

      await stockOut(tenant, 12); // 20 -> 8

      const [notification] = await inboxOf(tenant.admin);
      expect(notification?.body).toContain('Shop');
      expect(notification?.body).toContain('8 available');
      expect(notification?.body).toContain('reorder at 10');
      expect(notification?.body).toContain('suggested +42');

      expect(notification?.metadata?.quantity).toBe(8);
      expect(notification?.metadata?.reorderPoint).toBe(10);
      expect(notification?.metadata?.suggestedReplenishment).toBe(42);
      // The reference is a stable id, resolved by the client through the API.
      expect(notification?.referenceId?.toString()).toBe(inventoryId);
    });

    it('does not create a stock movement of its own', async () => {
      // Section 14: a notification is a consequence of a movement, never one.
      const tenant = await createTenant('nomove');
      const inventoryId = await stockIn(tenant, 20);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 100 })).status).toBe(200);

      // One: the stock-in. The policy change wrote nothing to the ledger.
      expect(await connection.collection('inventory_movements').countDocuments({})).toBe(1);
    });
  });

  /* ======================================================================== */
  /* The notification centre                                                  */
  /* ======================================================================== */

  describe('notification centre', () => {
    /** Produces `count` distinct alerts for the tenant's admin and manager. */
    async function raiseAlerts(tenant: Tenant, count: number): Promise<void> {
      const inventoryId = await stockIn(tenant, 1000);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);

      for (let index = 0; index < count; index += 1) {
        // Down into LOW, then back up to NORMAL: one alert per round trip.
        await stockOut(tenant, 995);
        await stockIn(tenant, 995);
      }
    }

    it('lists the caller own notifications, newest first', async () => {
      const tenant = await createTenant('list');
      await raiseAlerts(tenant, 3);

      const response = await authed('get', ROUTES.notifications, tenant.admin, tenant.companyId);
      expect(response.status).toBe(200);

      const page = items(successData(response.body));
      expect(page).toHaveLength(3);

      const timestamps = page.map((entry) => Date.parse(str(entry, 'createdAt')));
      expect([...timestamps].sort((a, b) => b - a)).toEqual(timestamps);
    });

    it('never publishes the recipient or the deduplication key', async () => {
      const tenant = await createTenant('shape');
      await raiseAlerts(tenant, 1);

      const response = await authed('get', ROUTES.notifications, tenant.admin, tenant.companyId);
      const [entry] = items(successData(response.body));

      expect(entry).toBeDefined();
      expect('recipient' in (entry ?? {})).toBe(false);
      expect('stateVersion' in (entry ?? {})).toBe(false);
      expect('company' in (entry ?? {})).toBe(false);
    });

    it('paginates', async () => {
      const tenant = await createTenant('page');
      await raiseAlerts(tenant, 3);

      const response = await authed(
        'get',
        `${ROUTES.notifications}?page=1&limit=2`,
        tenant.admin,
        tenant.companyId,
      );
      expect(response.status).toBe(200);

      expect(items(successData(response.body))).toHaveLength(2);
      const page = meta(successData(response.body));
      expect(num(page, 'total')).toBe(3);
      expect(page['hasMore']).toBe(true);
    });

    it('filters to unread only', async () => {
      const tenant = await createTenant('unread');
      await raiseAlerts(tenant, 2);

      const listed = await authed('get', ROUTES.notifications, tenant.admin, tenant.companyId);
      const first = str(items(successData(listed.body))[0] ?? {}, 'id');

      const read = await authed(
        'patch',
        `${ROUTES.notifications}/${first}/read`,
        tenant.admin,
        tenant.companyId,
      );
      expect(read.status).toBe(200);

      const filtered = await authed(
        'get',
        `${ROUTES.notifications}?unreadOnly=true`,
        tenant.admin,
        tenant.companyId,
      );
      expect(items(successData(filtered.body))).toHaveLength(1);
    });

    it('counts unread without loading anything', async () => {
      const tenant = await createTenant('count');
      await raiseAlerts(tenant, 2);

      const before = await authed('get', ROUTES.unreadCount, tenant.admin, tenant.companyId);
      expect(before.status).toBe(200);
      expect(num(asRecord(successData(before.body)), 'count')).toBe(2);

      const listed = await authed('get', ROUTES.notifications, tenant.admin, tenant.companyId);
      const first = str(items(successData(listed.body))[0] ?? {}, 'id');
      await authed('patch', `${ROUTES.notifications}/${first}/read`, tenant.admin, tenant.companyId);

      const after = await authed('get', ROUTES.unreadCount, tenant.admin, tenant.companyId);
      expect(num(asRecord(successData(after.body)), 'count')).toBe(1);
    });

    it('marks read idempotently, keeping the first readAt', async () => {
      const tenant = await createTenant('idem');
      await raiseAlerts(tenant, 1);

      const listed = await authed('get', ROUTES.notifications, tenant.admin, tenant.companyId);
      const id = str(items(successData(listed.body))[0] ?? {}, 'id');

      const first = await authed(
        'patch',
        `${ROUTES.notifications}/${id}/read`,
        tenant.admin,
        tenant.companyId,
      );
      expect(first.status).toBe(200);
      const readAt = str(asRecord(successData(first.body)), 'readAt');

      const second = await authed(
        'patch',
        `${ROUTES.notifications}/${id}/read`,
        tenant.admin,
        tenant.companyId,
      );
      expect(second.status).toBe(200);
      expect(str(asRecord(successData(second.body)), 'readAt')).toBe(readAt);
    });

    it('marks every unread one read', async () => {
      const tenant = await createTenant('readall');
      await raiseAlerts(tenant, 3);

      const response = await authed('patch', ROUTES.readAll, tenant.admin, tenant.companyId);
      expect(response.status).toBe(200);
      expect(num(asRecord(successData(response.body)), 'updated')).toBe(3);

      const count = await authed('get', ROUTES.unreadCount, tenant.admin, tenant.companyId);
      expect(num(asRecord(successData(count.body)), 'count')).toBe(0);

      // The MANAGER's copies are untouched: these are per-recipient documents.
      const managerCount = await authed(
        'get',
        ROUTES.unreadCount,
        tenant.manager,
        tenant.companyId,
      );
      expect(num(asRecord(successData(managerCount.body)), 'count')).toBe(3);
    });

    it('404s when marking somebody else notification read', async () => {
      const tenant = await createTenant('other-user');
      await raiseAlerts(tenant, 1);

      const [managerNotification] = await inboxOf(tenant.manager);
      expect(managerNotification).toBeDefined();

      const response = await authed(
        'patch',
        `${ROUTES.notifications}/${String(managerNotification?._id)}/read`,
        tenant.admin,
        tenant.companyId,
      );
      // 404, not 403: confirming that another user's notification exists would
      // be a disclosure for no benefit.
      expect(response.status).toBe(404);
    });

    it('hides notifications raised in another company', async () => {
      // Sequentially, not in parallel: each `createTenant` drives a dozen
      // requests, and two fixtures racing overwhelms the test server.
      const a = await createTenant('scope-a');
      const b = await createTenant('scope-b');
      await raiseAlerts(a, 2);

      // `b.admin` is a member of B only; asking for A's company is refused
      // before the handler ever runs.
      const foreign = await authed('get', ROUTES.notifications, b.admin, a.companyId);
      expect(foreign.status).toBe(403);

      const own = await authed('get', ROUTES.notifications, b.admin, b.companyId);
      expect(items(successData(own.body))).toHaveLength(0);
    });

    it('refuses a request with no company context', async () => {
      // 403 from `CompanyContextGuard`, which runs before the handler and
      // before any permission check — these routes declare none.
      const tenant = await createTenant('nocontext');
      const response = await authed('get', ROUTES.notifications, tenant.admin);
      expect(response.status).toBe(403);
    });
  });

  /* ======================================================================== */
  /* Preferences                                                              */
  /* ======================================================================== */

  describe('push preferences', () => {
    it('defaults to everything on, without a stored row', async () => {
      const tenant = await createTenant('prefs');

      const response = await authed('get', ROUTES.preferences, tenant.admin, tenant.companyId);
      expect(response.status).toBe(200);

      const preferences = asRecord(successData(response.body));
      expect(preferences['pushEnabled']).toBe(true);
      expect(preferences['lowStockPushEnabled']).toBe(true);
      expect(preferences['outOfStockPushEnabled']).toBe(true);
    });

    it('updates and reads back', async () => {
      const tenant = await createTenant('prefs2');

      const updated = await authed('patch', ROUTES.preferences, tenant.admin, tenant.companyId).send(
        { lowStockPushEnabled: false },
      );
      expect(updated.status).toBe(200);
      expect(asRecord(successData(updated.body))['lowStockPushEnabled']).toBe(false);
      // Untouched fields keep their value.
      expect(asRecord(successData(updated.body))['outOfStockPushEnabled']).toBe(true);

      const read = await authed('get', ROUTES.preferences, tenant.admin, tenant.companyId);
      expect(asRecord(successData(read.body))['lowStockPushEnabled']).toBe(false);
    });

    it('is per user, not per company', async () => {
      const tenant = await createTenant('prefs3');
      await authed('patch', ROUTES.preferences, tenant.admin, tenant.companyId).send({
        pushEnabled: false,
      });

      const manager = await authed('get', ROUTES.preferences, tenant.manager, tenant.companyId);
      expect(asRecord(successData(manager.body))['pushEnabled']).toBe(true);
    });
  });

  /* ======================================================================== */
  /* Push tokens                                                              */
  /* ======================================================================== */

  describe('push tokens', () => {
    const TOKEN = fakeExpoToken('registered');

    it('registers a device and never echoes the token back', async () => {
      const tenant = await createTenant('token');

      const response = await authed('post', ROUTES.pushToken, tenant.admin, tenant.companyId).send({
        token: TOKEN,
        platform: PushPlatform.ANDROID,
      });
      expect(response.status).toBe(200);
      // Section 48: the raw address is never returned, and never logged.
      expect(JSON.stringify(response.body)).not.toContain(TOKEN);

      const stored = await pushTokenModel.find({ user: tenant.admin.userId }).exec();
      expect(stored).toHaveLength(1);
      expect(stored[0]?.isActive).toBe(true);
      // `select: false` on the schema: the field is absent unless asked for.
      expect(stored[0]?.token).toBeUndefined();
    });

    it('upserts rather than accumulating rows', async () => {
      const tenant = await createTenant('token2');

      for (let index = 0; index < 4; index += 1) {
        const response = await authed(
          'post',
          ROUTES.pushToken,
          tenant.admin,
          tenant.companyId,
        ).send({ token: TOKEN, platform: PushPlatform.IOS });
        expect(response.status).toBe(200);
      }

      expect(await pushTokenModel.countDocuments({ user: tenant.admin.userId })).toBe(1);
    });

    it('refuses a token that is not an Expo address', async () => {
      const tenant = await createTenant('token3');

      for (const token of ['', 'not-a-token', 'ExponentPushToken[]', `a${'x'.repeat(600)}`]) {
        const response = await authed(
          'post',
          ROUTES.pushToken,
          tenant.admin,
          tenant.companyId,
        ).send({ token, platform: PushPlatform.ANDROID });
        expect(response.status).toBe(400);
      }
    });

    it('deactivates on sign-out, and succeeds for an address it does not know', async () => {
      const tenant = await createTenant('token4');
      await authed('post', ROUTES.pushToken, tenant.admin, tenant.companyId).send({
        token: TOKEN,
        platform: PushPlatform.ANDROID,
      });

      const response = await authed(
        'post',
        ROUTES.deactivateToken,
        tenant.admin,
        tenant.companyId,
      ).send({ token: TOKEN });
      expect(response.status).toBe(200);

      const stored = await pushTokenModel.findOne({ user: tenant.admin.userId }).exec();
      // Deactivated, not deleted: the row explains why a phone went quiet.
      expect(stored?.isActive).toBe(false);

      const unknown = await authed(
        'post',
        ROUTES.deactivateToken,
        tenant.admin,
        tenant.companyId,
      ).send({ token: fakeExpoToken('never-seen') });
      expect(unknown.status).toBe(200);
    });

    it('reactivates the same address on re-registration — a reinstall', async () => {
      const tenant = await createTenant('token5');
      await authed('post', ROUTES.pushToken, tenant.admin, tenant.companyId).send({
        token: TOKEN,
        platform: PushPlatform.ANDROID,
      });
      await authed('post', ROUTES.deactivateToken, tenant.admin, tenant.companyId).send({
        token: TOKEN,
      });

      await authed('post', ROUTES.pushToken, tenant.admin, tenant.companyId).send({
        token: TOKEN,
        platform: PushPlatform.ANDROID,
      });

      const stored = await pushTokenModel.findOne({ user: tenant.admin.userId }).exec();
      expect(stored?.isActive).toBe(true);
      expect(await pushTokenModel.countDocuments({ user: tenant.admin.userId })).toBe(1);
    });
  });

  /* ======================================================================== */
  /* Delivery — against the FAKE provider. Nothing leaves this process.        */
  /* ======================================================================== */

  describe('delivery', () => {
    async function registerDevice(tenant: Tenant, actor: Actor, token: string): Promise<void> {
      const response = await authed('post', ROUTES.pushToken, actor, tenant.companyId).send({
        token,
        platform: PushPlatform.ANDROID,
      });
      expect(response.status).toBe(200);
    }

    it('hands one message per registered device to the provider', async () => {
      const tenant = await createTenant('deliver');
      await registerDevice(tenant, tenant.admin, fakeExpoToken('admin-1'));
      await registerDevice(tenant, tenant.manager, fakeExpoToken('manager-1'));

      const inventoryId = await stockIn(tenant, 20);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);
      push.reset();

      await stockOut(tenant, 15);

      expect(push.sentMessages).toHaveLength(2);
      expect(push.sentMessages[0]?.title).toContain('Low stock');
      expect(push.sentMessages[0]?.reference?.type).toBe('INVENTORY');
    });

    it('writes the record but sends nothing when push is switched off', async () => {
      const tenant = await createTenant('optout');
      await registerDevice(tenant, tenant.admin, fakeExpoToken('admin-2'));
      await authed('patch', ROUTES.preferences, tenant.admin, tenant.companyId).send({
        pushEnabled: false,
      });

      const inventoryId = await stockIn(tenant, 20);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);
      push.reset();

      await stockOut(tenant, 15);

      // The preference gates DELIVERY only. The notification centre still has it.
      expect(await inboxOf(tenant.admin)).toHaveLength(1);
      expect(push.sentMessages).toHaveLength(0);
    });

    it('honours the per-type preferences independently', async () => {
      const tenant = await createTenant('bytype');
      await registerDevice(tenant, tenant.admin, fakeExpoToken('admin-3'));
      await authed('patch', ROUTES.preferences, tenant.admin, tenant.companyId).send({
        lowStockPushEnabled: false,
      });

      const inventoryId = await stockIn(tenant, 20);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);
      push.reset();

      await stockOut(tenant, 15); // LOW — suppressed for this user.
      expect(push.sentMessages).toHaveLength(0);

      await stockOut(tenant, 5); // OUT_OF_STOCK — still wanted.
      expect(push.sentMessages).toHaveLength(1);
      expect(push.sentMessages[0]?.title).toContain('Out of stock');
    });

    it('retires an address the provider reports as no longer registered', async () => {
      const tenant = await createTenant('dead');
      const dead = fakeExpoToken('dead-device');
      await registerDevice(tenant, tenant.admin, dead);
      push.invalidate(dead);

      const inventoryId = await stockIn(tenant, 20);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);
      await stockOut(tenant, 15);

      const stored = await pushTokenModel.findOne({ user: tenant.admin.userId }).exec();
      expect(stored?.isActive).toBe(false);
    });

    it('keeps the stock change and the record when delivery fails outright', async () => {
      const tenant = await createTenant('failsend');
      await registerDevice(tenant, tenant.admin, fakeExpoToken('admin-4'));

      const inventoryId = await stockIn(tenant, 20);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);
      push.failNextSend = true;

      const position = await stockOut(tenant, 15);

      // THE POINT OF THE WHOLE DESIGN: the sale happened.
      expect(num(position, 'quantity')).toBe(5);
      expect(await inboxOf(tenant.admin)).toHaveLength(1);
    });

    it('sends nothing to a user with no registered device', async () => {
      const tenant = await createTenant('nodevice');
      const inventoryId = await stockIn(tenant, 20);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);
      push.reset();

      await stockOut(tenant, 15);

      expect(push.sentMessages).toHaveLength(0);
      expect(await inboxOf(tenant.admin)).toHaveLength(1);
    });
  });

  /* ======================================================================== */
  /* The low-stock screen and the dashboard counts                            */
  /* ======================================================================== */

  describe('low-stock listing', () => {
    it('returns only positions needing attention', async () => {
      const tenant = await createTenant('screen');

      const shopId = await stockIn(tenant, 20, InventoryLocation.SHOP);
      const godownId = await stockIn(tenant, 100, InventoryLocation.GODOWN);
      expect((await setReorder(tenant, shopId, { reorderPoint: 50 })).status).toBe(200);
      expect((await setReorder(tenant, godownId, { reorderPoint: 10 })).status).toBe(200);

      const response = await authed('get', ROUTES.lowStock, tenant.staff, tenant.companyId);
      expect(response.status).toBe(200);

      const rows = items(successData(response.body));
      expect(rows).toHaveLength(1);
      expect(str(rows[0] ?? {}, 'id')).toBe(shopId);
      expect(str(rows[0] ?? {}, 'stockState')).toBe(StockState.LOW);
    });

    it('is readable by STAFF — acting on alerts is everybody job', async () => {
      const tenant = await createTenant('staffread');
      const response = await authed('get', ROUTES.lowStock, tenant.staff, tenant.companyId);
      expect(response.status).toBe(200);
    });

    it('orders the emptiest first', async () => {
      const tenant = await createTenant('order');
      const shopId = await stockIn(tenant, 9, InventoryLocation.SHOP);
      const godownId = await stockIn(tenant, 2, InventoryLocation.GODOWN);
      expect((await setReorder(tenant, shopId, { reorderPoint: 50 })).status).toBe(200);
      expect((await setReorder(tenant, godownId, { reorderPoint: 50 })).status).toBe(200);

      const response = await authed('get', ROUTES.lowStock, tenant.admin, tenant.companyId);
      const rows = items(successData(response.body));
      expect(rows.map((row) => num(row, 'quantity'))).toEqual([2, 9]);
    });

    it('narrows to one state on request', async () => {
      const tenant = await createTenant('narrow');
      const shopId = await stockIn(tenant, 9, InventoryLocation.SHOP);
      const godownId = await stockIn(tenant, 5, InventoryLocation.GODOWN);
      expect((await setReorder(tenant, shopId, { reorderPoint: 50 })).status).toBe(200);
      await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.GODOWN,
        quantity: 5,
        idempotencyKey: newKey('drain'),
      });

      const low = await authed(
        'get',
        `${ROUTES.lowStock}?state=${StockState.LOW}`,
        tenant.admin,
        tenant.companyId,
      );
      expect(items(successData(low.body)).map((row) => str(row, 'id'))).toEqual([shopId]);

      const out = await authed(
        'get',
        `${ROUTES.lowStock}?state=${StockState.OUT_OF_STOCK}`,
        tenant.admin,
        tenant.companyId,
      );
      expect(items(successData(out.body)).map((row) => str(row, 'id'))).toEqual([godownId]);
    });

    it('refuses to be widened back to healthy stock', async () => {
      const tenant = await createTenant('widen');
      const response = await authed(
        'get',
        `${ROUTES.lowStock}?state=normal`,
        tenant.admin,
        tenant.companyId,
      );
      expect(response.status).toBe(400);
    });

    it('filters by location', async () => {
      const tenant = await createTenant('where');
      const shopId = await stockIn(tenant, 9, InventoryLocation.SHOP);
      const godownId = await stockIn(tenant, 9, InventoryLocation.GODOWN);
      expect((await setReorder(tenant, shopId, { reorderPoint: 50 })).status).toBe(200);
      expect((await setReorder(tenant, godownId, { reorderPoint: 50 })).status).toBe(200);

      const response = await authed(
        'get',
        `${ROUTES.lowStock}?location=${InventoryLocation.SHOP}`,
        tenant.admin,
        tenant.companyId,
      );
      expect(items(successData(response.body)).map((row) => str(row, 'id'))).toEqual([shopId]);
    });

    it('hides another company positions', async () => {
      // Sequentially, not in parallel: each `createTenant` drives a dozen
      // requests, and two fixtures racing overwhelms the test server.
      const a = await createTenant('iso-a');
      const b = await createTenant('iso-b');
      const foreignId = await stockIn(b, 9);
      expect((await setReorder(b, foreignId, { reorderPoint: 50 })).status).toBe(200);

      const response = await authed('get', ROUTES.lowStock, a.admin, a.companyId);
      expect(items(successData(response.body))).toHaveLength(0);
    });

    it('is filterable from the ordinary inventory list too', async () => {
      const tenant = await createTenant('filter');
      const shopId = await stockIn(tenant, 9, InventoryLocation.SHOP);
      await stockIn(tenant, 900, InventoryLocation.GODOWN);
      expect((await setReorder(tenant, shopId, { reorderPoint: 50 })).status).toBe(200);

      const attention = await authed(
        'get',
        `${ROUTES.inventory}?stockState=attention`,
        tenant.admin,
        tenant.companyId,
      );
      expect(items(successData(attention.body)).map((row) => str(row, 'id'))).toEqual([shopId]);

      // `in_stock` keeps its pre-Phase-12 meaning: any positive quantity,
      // whether or not a reorder policy says it is low.
      const inStock = await authed(
        'get',
        `${ROUTES.inventory}?stockState=in_stock`,
        tenant.admin,
        tenant.companyId,
      );
      expect(items(successData(inStock.body))).toHaveLength(2);
    });
  });

  describe('dashboard counts', () => {
    it('counts low and out-of-stock positions from the stored state', async () => {
      const tenant = await createTenant('counts');
      const shopId = await stockIn(tenant, 9, InventoryLocation.SHOP);
      await stockIn(tenant, 5, InventoryLocation.GODOWN);
      expect((await setReorder(tenant, shopId, { reorderPoint: 50 })).status).toBe(200);
      await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.GODOWN,
        quantity: 5,
        idempotencyKey: newKey('drain2'),
      });

      const response = await authed('get', ROUTES.inventoryReport, tenant.admin, tenant.companyId);
      expect(response.status).toBe(200);

      const summary = asRecord(successData(response.body));
      expect(num(summary, 'lowStockPositions')).toBe(1);
      expect(num(summary, 'outOfStockPositions')).toBe(1);
      // Only the shop position has a threshold.
      expect(num(summary, 'reorderPolicyPositions')).toBe(1);
    });

    it('reports zeros, and zero configured policies, for a shop that has set none', async () => {
      const tenant = await createTenant('nopolicy');
      await stockIn(tenant, 100);

      const response = await authed('get', ROUTES.inventoryReport, tenant.admin, tenant.companyId);
      const summary = asRecord(successData(response.body));

      expect(num(summary, 'lowStockPositions')).toBe(0);
      // The number that stops the zero above being read as reassurance.
      expect(num(summary, 'reorderPolicyPositions')).toBe(0);
    });
  });

  /* ======================================================================== */
  /* Concurrency                                                              */
  /* ======================================================================== */

  describe('concurrent crossings', () => {
    it('raises exactly one notification when two sales cross together', async () => {
      /*
       * THE RACE THIS PHASE EXISTS TO SURVIVE.
       *
       * Two stock-outs against a position sitting one unit above its reorder
       * point. Both commit; one of them causes the crossing. Because the state
       * is derived inside the same atomic update as the quantity, only one of
       * them observes `NORMAL -> LOW`, and the unique index on
       * `(company, recipient, referenceId, stateVersion, type)` catches the
       * pathological case where both somehow did.
       */
      const tenant = await createTenant('race');
      const inventoryId = await stockIn(tenant, 12);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);

      const fire = () =>
        authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
          variant: tenant.variantId,
          location: InventoryLocation.SHOP,
          quantity: 1,
          idempotencyKey: newKey('race'),
        });

      const [first, second] = await Promise.all([fire(), fire()]);
      expect(first.status).toBe(200);
      expect(second.status).toBe(200);

      const stored = await inventoryModel.findById(inventoryId).exec();
      expect(stored?.quantity).toBe(10);
      expect(stored?.stockState).toBe(StockState.LOW);

      expect(await inboxOf(tenant.admin)).toHaveLength(1);
    });

    it('refuses a duplicate notification for one crossing, even written directly', async () => {
      // The index is the guarantee, not the code path above it. Asserted by
      // going around the service entirely.
      const tenant = await createTenant('dupe');
      const inventoryId = await stockIn(tenant, 12);
      expect((await setReorder(tenant, inventoryId, { reorderPoint: 10 })).status).toBe(200);
      await stockOut(tenant, 4);

      const [existing] = await inboxOf(tenant.admin);
      expect(existing).toBeDefined();

      await expect(
        notificationModel.create({
          company: existing?.company,
          recipient: existing?.recipient,
          type: existing?.type,
          title: 'a duplicate',
          body: 'written straight to the collection',
          referenceType: existing?.referenceType,
          referenceId: existing?.referenceId,
          stateVersion: existing?.stateVersion,
        }),
      ).rejects.toMatchObject({ code: 11000 });
    });
  });
});
