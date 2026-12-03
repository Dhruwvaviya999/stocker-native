import type { INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { type Connection, type Model, Types } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';

import { ErrorCode } from '@/common';
import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';

import { InventoryLocation } from './enums/inventory-location.enum';
import { MovementType } from './enums/movement-type.enum';
import {
  InventoryMovement,
  type InventoryMovementDocument,
} from './schemas/inventory-movement.schema';
import { Inventory, type InventoryDocument } from './schemas/inventory.schema';
import { TransactionService } from './transaction.service';
import { createTestCompany, createTestUser, type TestCompanyMember } from '@/testing/test-identity';
import { resolveTestDatabase, dropTestDatabase } from '@/testing/test-database';

/**
 * TRANSACTIONS ARE REQUIRED, so this suite needs a replica set.
 *
 * It therefore does NOT use the standalone mongod on 27017 the other suites run
 * against — every stock mutation would be refused there, and a suite that can
 * only assert refusals proves nothing about the engine.
 *
 * Point INVENTORY_TEST_MONGODB_URI at any transaction-capable deployment. The
 * default matches the local single-node replica set described in
 * docs/inventory.md.
 */
const DEFAULT_URI = 'mongodb://127.0.0.1:27018/stocker_test_inventory?replicaSet=rstest';
/*
 * The database this suite drops on the way out is resolved through
 * `resolveTestDatabase`, which REFUSES any name that is not a test database.
 * Without that check, pointing the override below at a development or
 * production cluster would delete it. See `src/testing/test-database.ts`.
 */
const TEST_TARGET = resolveTestDatabase(DEFAULT_URI, 'INVENTORY_TEST_MONGODB_URI');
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
  inventory: '/api/v1/inventory',
  movements: '/api/v1/inventory/movements',
  stockIn: '/api/v1/inventory/stock-in',
  stockOut: '/api/v1/inventory/stock-out',
  adjustments: '/api/v1/inventory/adjustments',
  transfers: '/api/v1/inventory/transfers',
  returns: '/api/v1/inventory/returns',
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

interface MutationPayload {
  inventory: { id: string; location: string; quantity: number }[];
  movements: {
    id: string;
    type: string;
    quantity: number;
    location: string;
    counterpartLocation?: string;
    inventoryBefore: number;
    inventoryAfter: number;
    idempotencyKey: string;
    performedBy: { id: string; name: string } | null;
    createdAt: string;
    reason?: string;
  }[];
  replayed: boolean;
}

function asMutation(data: unknown): MutationPayload {
  if (!isRecord(data) || !Array.isArray(data['inventory']) || !Array.isArray(data['movements'])) {
    throw new Error(`not a StockMutationResult: ${describeValue(data)}`);
  }
  return data as unknown as MutationPayload;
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
  /** A ready-made variant with its product, for stock operations. */
  variantId: string;
  productId: string;
}

let keyCounter = 0;
/** A fresh idempotency key. Distinct per call so tests never replay by accident. */
function newKey(label = 'k'): string {
  keyCounter += 1;
  return `${label}-test-key-${String(keyCounter).padStart(6, '0')}`;
}

describe('Inventory engine (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let inventoryModel: Model<InventoryDocument>;
  let movementModel: Model<InventoryMovementDocument>;
  let transactions: TransactionService;

  beforeAll(async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppModule } = require('@/app.module') as typeof import('@/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1', { exclude: [] });
    // `init` runs onApplicationBootstrap, which is where TransactionService
    // probes the deployment — without it every mutation would refuse.
    await app.init();

    server = app.getHttpServer() as Server;
    connection = app.get<Connection>(getConnectionToken());
    userModel = app.get(getModelToken(User.name));
    inventoryModel = app.get(getModelToken(Inventory.name));
    movementModel = app.get(getModelToken(InventoryMovement.name));
    transactions = app.get(TransactionService);

    if (!transactions.isSupported()) {
      throw new Error(
        `This suite needs a transaction-capable MongoDB. Detected: ${transactions.getCapability().topology}. ` +
          'See apps/api/docs/inventory.md.',
      );
    }

    await Promise.all([
      inventoryModel.syncIndexes(),
      movementModel.syncIndexes(),
      userModel.syncIndexes(),
    ]);
  }, 120_000);

  afterAll(async () => {
    await dropTestDatabase(connection);
    await app.close();
  });

  beforeEach(async () => {
    // Capability is restored in case a test forced it off.
    transactions.setCapabilityForTesting({ supported: true });

    await Promise.all([
      movementModel.deleteMany({}).exec(),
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
    const email = `${name}.${String(emailCounter)}@inventory.test`;
    const actor = await createTestUser(app, { name: `Inv ${name}`, email });
    return actor;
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

  /** A company with all three roles, a product and one variant ready to move. */
  async function createTenant(prefix: string): Promise<Tenant> {
    emailCounter += 1;
    const tenantCompany = await createTestCompany(app, {
      name: `Inv ${prefix} ${String(emailCounter)}`,
      roles: [CompanyRole.MANAGER, CompanyRole.STAFF],
      adminName: `Inv ${prefix}-admin`,
      memberNames: [`Inv ${prefix}-manager`, `Inv ${prefix}-staff`],
    });
    const companyId = tenantCompany.companyId;
    const admin = tenantCompany.admin;
    const [manager, staff] = tenantCompany.members as [TestCompanyMember, TestCompanyMember];

    const category = await authed('post', ROUTES.categories, admin, companyId).send({
      name: 'Shoes',
    });
    const brand = await authed('post', ROUTES.brands, admin, companyId).send({ name: 'Nike' });

    const product = await authed('post', ROUTES.products, admin, companyId).send({
      articleNo: `INV-${prefix.toUpperCase()}-1`,
      articleName: `${prefix} Air Max`,
      category: asNamedId(successData(category.body)),
      brand: asNamedId(successData(brand.body)),
      basePurchasePricePaise: 300000,
      baseSellingPricePaise: 499900,
      unit: 'PAIR',
      variants: [{ size: '9', color: 'Black' }],
    });
    expect(product.status).toBe(201);

    const productData = successData(product.body);
    if (!isRecord(productData) || !Array.isArray(productData['variants'])) {
      throw new Error(`unexpected product payload: ${describeValue(productData)}`);
    }
    const firstVariant = productData['variants'][0];
    if (!isRecord(firstVariant)) {
      throw new Error('product has no variant');
    }

    return {
      companyId,
      admin,
      manager,
      staff,
      variantId: String(firstVariant['id']),
      productId: String(productData['id']),
    };
  }

  function asNamedId(data: unknown): string {
    if (!isRecord(data) || typeof data['id'] !== 'string') {
      throw new Error(`expected an entity with an id: ${describeValue(data)}`);
    }
    return data['id'];
  }

  /** Stock-in through the real endpoint. Returns the mutation payload. */
  async function stockIn(
    tenant: Tenant,
    location: InventoryLocation,
    quantity: number,
    actor: Actor = tenant.admin,
    key = newKey('in'),
  ): Promise<MutationPayload> {
    const response = await authed('post', ROUTES.stockIn, actor, tenant.companyId).send({
      variant: tenant.variantId,
      location,
      quantity,
      idempotencyKey: key,
    });
    expect(response.status).toBe(200);
    return asMutation(successData(response.body));
  }

  async function quantityAt(tenant: Tenant, location: InventoryLocation): Promise<number> {
    const position = await inventoryModel
      .findOne({ company: tenant.companyId, variant: tenant.variantId, location })
      .exec();
    return position?.quantity ?? 0;
  }

  // -------------------------------------------------------------------------
  // Inventory creation and stock-in
  // -------------------------------------------------------------------------

  describe('stock-in', () => {
    it('creates the position on the first movement and reports before/after', async () => {
      const tenant = await createTenant('alpha');

      const result = await stockIn(tenant, InventoryLocation.SHOP, 20);

      expect(result.replayed).toBe(false);
      expect(result.inventory[0]?.quantity).toBe(20);
      expect(result.movements).toHaveLength(1);
      expect(result.movements[0]).toMatchObject({
        type: MovementType.PURCHASE,
        quantity: 20,
        location: InventoryLocation.SHOP,
        inventoryBefore: 0,
        inventoryAfter: 20,
      });
    });

    it('increments the SAME position on a second movement', async () => {
      const tenant = await createTenant('alpha');

      await stockIn(tenant, InventoryLocation.SHOP, 20);
      const second = await stockIn(tenant, InventoryLocation.SHOP, 10);

      expect(second.inventory[0]?.quantity).toBe(30);
      expect(second.movements[0]).toMatchObject({ inventoryBefore: 20, inventoryAfter: 30 });

      // One row, not two — the unique index on (company, variant, location).
      await expect(
        inventoryModel.countDocuments({ company: tenant.companyId, variant: tenant.variantId }).exec(),
      ).resolves.toBe(1);
    });

    it('keeps locations separate', async () => {
      const tenant = await createTenant('alpha');

      await stockIn(tenant, InventoryLocation.SHOP, 20);
      await stockIn(tenant, InventoryLocation.GODOWN, 40);

      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(20);
      await expect(quantityAt(tenant, InventoryLocation.GODOWN)).resolves.toBe(40);
      await expect(
        inventoryModel.countDocuments({ company: tenant.companyId, variant: tenant.variantId }).exec(),
      ).resolves.toBe(2);
    });

    it('records the authenticated actor, not anything the client claimed', async () => {
      const tenant = await createTenant('alpha');

      const response = await authed('post', ROUTES.stockIn, tenant.staff, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 5,
        idempotencyKey: newKey('actor'),
        // An attempt to attribute the movement to somebody else. There is no such
        // field on the DTO, so `forbidNonWhitelisted` refuses the whole request.
        performedBy: tenant.admin.userId,
      });

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);

      // Without the smuggled field the movement is attributed to the caller.
      const clean = await stockIn(tenant, InventoryLocation.SHOP, 5, tenant.staff);
      expect(clean.movements[0]?.performedBy?.id).toBe(tenant.staff.userId);
    });

    it('assigns createdAt on the SERVER, in UTC', async () => {
      const tenant = await createTenant('alpha');
      const before = Date.now();

      const result = await stockIn(tenant, InventoryLocation.SHOP, 5);

      const created = new Date(result.movements[0]?.createdAt ?? '').getTime();
      expect(created).toBeGreaterThanOrEqual(before - 5_000);
      expect(created).toBeLessThanOrEqual(Date.now() + 5_000);
      // ISO-8601 with a Z suffix — no local offset anywhere in the payload.
      expect(result.movements[0]?.createdAt).toMatch(/Z$/);
    });
  });

  // -------------------------------------------------------------------------
  // Stock-out
  // -------------------------------------------------------------------------

  describe('stock-out', () => {
    it('decreases the position', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 30);

      const response = await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 7,
        idempotencyKey: newKey('out'),
      });

      expect(response.status).toBe(200);
      const result = asMutation(successData(response.body));
      expect(result.inventory[0]?.quantity).toBe(23);
      expect(result.movements[0]).toMatchObject({
        type: MovementType.SALE,
        // Positive, with direction carried by the type — the ledger never mixes
        // two sign conventions.
        quantity: 7,
        inventoryBefore: 30,
        inventoryAfter: 23,
      });
    });

    it('refuses to exceed available stock, and changes nothing', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 5);

      const response = await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 7,
        idempotencyKey: newKey('over'),
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.INSUFFICIENT_STOCK);
      // NOT clamped to zero — shipping five when seven were asked for would hide
      // a real shortage.
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(5);
      // And no ledger entry for something that did not happen.
      await expect(
        movementModel.countDocuments({ type: MovementType.SALE }).exec(),
      ).resolves.toBe(0);
    });

    it('reports how much is actually available', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 4);

      const response = await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 10,
        idempotencyKey: newKey('avail'),
      });

      // The figure a UI needs to say "only 4 available at Shop".
      expect(response.text).toContain('4');
      expect(response.text).toContain('Shop');
    });

    it('refuses when there is no position at all', async () => {
      const tenant = await createTenant('alpha');

      const response = await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.GODOWN,
        quantity: 1,
        idempotencyKey: newKey('none'),
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.INSUFFICIENT_STOCK);
      await expect(inventoryModel.countDocuments({}).exec()).resolves.toBe(0);
    });

    it('can take a position to exactly zero', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 5);

      const response = await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 5,
        idempotencyKey: newKey('exact'),
      });

      expect(response.status).toBe(200);
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Adjustments
  // -------------------------------------------------------------------------

  describe('adjustments', () => {
    async function adjust(
      tenant: Tenant,
      physicalQuantity: number,
      extra: Record<string, unknown> = {},
      actor: Actor = tenant.manager,
    ) {
      return authed('post', ROUTES.adjustments, actor, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        physicalQuantity,
        reason: 'Physical count',
        idempotencyKey: newKey('adj'),
        ...extra,
      });
    }

    it('applies a NEGATIVE delta when the count is lower', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 20);

      const response = await adjust(tenant, 17);

      expect(response.status).toBe(200);
      const result = asMutation(successData(response.body));
      expect(result.inventory[0]?.quantity).toBe(17);
      expect(result.movements[0]).toMatchObject({
        type: MovementType.ADJUSTMENT,
        // SIGNED — the sign is the meaning of an adjustment.
        quantity: -3,
        inventoryBefore: 20,
        inventoryAfter: 17,
        reason: 'Physical count',
      });
    });

    it('applies a POSITIVE delta when the count is higher', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 20);

      const response = await adjust(tenant, 23);

      const result = asMutation(successData(response.body));
      expect(result.inventory[0]?.quantity).toBe(23);
      expect(result.movements[0]?.quantity).toBe(3);
    });

    it('records a ZERO-delta count rather than discarding it', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 20);

      const response = await adjust(tenant, 20);

      expect(response.status).toBe(200);
      const result = asMutation(successData(response.body));
      // "Counted, and it matched" is evidence the count happened. Dropping it
      // would make a verified shelf indistinguishable from one nobody checked.
      expect(result.movements[0]?.quantity).toBe(0);
      expect(result.movements[0]).toMatchObject({ inventoryBefore: 20, inventoryAfter: 20 });
    });

    it('creates the position when counting somewhere with no record yet', async () => {
      const tenant = await createTenant('alpha');

      const response = await adjust(tenant, 12);

      expect(response.status).toBe(200);
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(12);
      expect(asMutation(successData(response.body)).movements[0]).toMatchObject({
        inventoryBefore: 0,
        inventoryAfter: 12,
        quantity: 12,
      });
    });

    it('requires a reason — an audit that cannot ask why is not an audit', async () => {
      const tenant = await createTenant('alpha');

      const response = await authed(
        'post',
        ROUTES.adjustments,
        tenant.manager,
        tenant.companyId,
      ).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        physicalQuantity: 5,
        idempotencyKey: newKey('noreason'),
      });

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('refuses when the counted figure was taken against a stale quantity', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 20);

      // The counter was shown 20, but a sale landed before they confirmed.
      await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 5,
        idempotencyKey: newKey('race'),
      });

      const response = await adjust(tenant, 17, { expectedQuantity: 20 });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.INVENTORY_CONFLICT);
      // Untouched: the count was of a shelf that has since changed.
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(15);
    });

    it('accepts a count whose expectation still matches', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 20);

      const response = await adjust(tenant, 17, { expectedQuantity: 20 });

      expect(response.status).toBe(200);
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(17);
    });

    it('refuses a negative count', async () => {
      const tenant = await createTenant('alpha');

      const response = await adjust(tenant, -5);

      expect(response.status).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // Transfers
  // -------------------------------------------------------------------------

  describe('transfers', () => {
    async function transfer(
      tenant: Tenant,
      from: InventoryLocation,
      to: InventoryLocation,
      quantity: number,
      actor: Actor = tenant.manager,
      key = newKey('tr'),
    ) {
      return authed('post', ROUTES.transfers, actor, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: from,
        toLocation: to,
        quantity,
        idempotencyKey: key,
      });
    }

    it('moves stock SHOP to GODOWN, writing both legs', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 23);

      const response = await transfer(
        tenant,
        InventoryLocation.SHOP,
        InventoryLocation.GODOWN,
        10,
      );

      expect(response.status).toBe(200);
      const result = asMutation(successData(response.body));

      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(13);
      await expect(quantityAt(tenant, InventoryLocation.GODOWN)).resolves.toBe(10);

      expect(result.movements).toHaveLength(2);
      expect(result.movements[0]).toMatchObject({
        type: MovementType.TRANSFER_OUT,
        location: InventoryLocation.SHOP,
        counterpartLocation: InventoryLocation.GODOWN,
        quantity: 10,
        inventoryBefore: 23,
        inventoryAfter: 13,
      });
      expect(result.movements[1]).toMatchObject({
        type: MovementType.TRANSFER_IN,
        location: InventoryLocation.GODOWN,
        counterpartLocation: InventoryLocation.SHOP,
        quantity: 10,
        inventoryBefore: 0,
        inventoryAfter: 10,
      });
      // One operation, one key, two entries.
      expect(result.movements[0]?.idempotencyKey).toBe(result.movements[1]?.idempotencyKey);
      // Source first, which is the order the transfer reads in.
      expect(result.inventory[0]?.location).toBe(InventoryLocation.SHOP);
    });

    it('moves stock GODOWN to SHOP, incrementing an existing destination', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 5);
      await stockIn(tenant, InventoryLocation.GODOWN, 40);

      const response = await transfer(
        tenant,
        InventoryLocation.GODOWN,
        InventoryLocation.SHOP,
        15,
      );

      expect(response.status).toBe(200);
      await expect(quantityAt(tenant, InventoryLocation.GODOWN)).resolves.toBe(25);
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(20);
    });

    it.each([InventoryLocation.SHOP, InventoryLocation.GODOWN])(
      'refuses a %s to %s transfer',
      async (location) => {
        const tenant = await createTenant('alpha');
        await stockIn(tenant, location, 10);

        const response = await transfer(tenant, location, location, 5);

        expect(response.status).toBe(400);
        expect(errorCode(response.body)).toBe(ErrorCode.SAME_LOCATION_TRANSFER);
        // No meaningless ledger entries for a move that changes nothing.
        await expect(
          movementModel.countDocuments({ type: MovementType.TRANSFER_OUT }).exec(),
        ).resolves.toBe(0);
        await expect(quantityAt(tenant, location)).resolves.toBe(10);
      },
    );

    it('refuses insufficient source stock, changing NEITHER side', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 5);
      await stockIn(tenant, InventoryLocation.GODOWN, 40);

      const response = await transfer(
        tenant,
        InventoryLocation.SHOP,
        InventoryLocation.GODOWN,
        10,
      );

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.INSUFFICIENT_STOCK);
      // The transaction rolled back BOTH sides, which is the whole reason it is
      // required for this operation.
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(5);
      await expect(quantityAt(tenant, InventoryLocation.GODOWN)).resolves.toBe(40);
      await expect(
        movementModel
          .countDocuments({ type: { $in: [MovementType.TRANSFER_OUT, MovementType.TRANSFER_IN] } })
          .exec(),
      ).resolves.toBe(0);
    });

    it('leaves no partial state when the destination write would fail', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 100);

      // Push the destination past the capacity ceiling. The source decrement has
      // ALREADY been applied inside the transaction when the check fires, so this
      // is precisely the "source down, destination failed" scenario — and the
      // rollback is what has to save it.
      await inventoryModel
        .updateOne(
          {
            company: tenant.companyId,
            variant: tenant.variantId,
            location: InventoryLocation.GODOWN,
          },
          { $set: { quantity: 10_000_000 } },
          { upsert: true },
        )
        .exec();

      const response = await transfer(
        tenant,
        InventoryLocation.SHOP,
        InventoryLocation.GODOWN,
        50,
      );

      expect(response.status).toBe(409);
      // Source untouched despite having been decremented mid-transaction.
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(100);
      await expect(quantityAt(tenant, InventoryLocation.GODOWN)).resolves.toBe(10_000_000);
      await expect(
        movementModel
          .countDocuments({ type: { $in: [MovementType.TRANSFER_OUT, MovementType.TRANSFER_IN] } })
          .exec(),
      ).resolves.toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Returns
  // -------------------------------------------------------------------------

  describe('returns', () => {
    it('increases the position and records a RETURN', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 12);

      const response = await authed('post', ROUTES.returns, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 3,
        reason: 'Customer return',
        idempotencyKey: newKey('ret'),
      });

      expect(response.status).toBe(200);
      const result = asMutation(successData(response.body));
      expect(result.inventory[0]?.quantity).toBe(15);
      expect(result.movements[0]).toMatchObject({
        type: MovementType.SALES_RETURN,
        quantity: 3,
        inventoryBefore: 12,
        inventoryAfter: 15,
        reason: 'Customer return',
      });
    });

    it('creates the position when returning somewhere with no stock', async () => {
      const tenant = await createTenant('alpha');

      const response = await authed('post', ROUTES.returns, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.GODOWN,
        quantity: 2,
        idempotencyKey: newKey('ret2'),
      });

      expect(response.status).toBe(200);
      await expect(quantityAt(tenant, InventoryLocation.GODOWN)).resolves.toBe(2);
    });

    it('carries no reference for a manual return', async () => {
      const tenant = await createTenant('alpha');
      await authed('post', ROUTES.returns, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 1,
        idempotencyKey: newKey('ret3'),
      });

      const movement = await movementModel.findOne({ type: MovementType.SALES_RETURN }).lean().exec();
      // The ABSENCE is meaningful: it marks this as keyed in by a person rather
      // than raised by a sale. Phase 7 populates it.
      expect(movement?.referenceType).toBeUndefined();
      expect(movement?.referenceId).toBeUndefined();
    });
  });

  // -------------------------------------------------------------------------
  // Idempotency
  // -------------------------------------------------------------------------

  describe('idempotency', () => {
    it('applies a repeated stock-in ONCE', async () => {
      const tenant = await createTenant('alpha');
      const key = newKey('idem');

      const first = await stockIn(tenant, InventoryLocation.SHOP, 20, tenant.admin, key);
      const second = await stockIn(tenant, InventoryLocation.SHOP, 20, tenant.admin, key);

      expect(first.replayed).toBe(false);
      expect(second.replayed).toBe(true);
      // The whole point: a retry must not book the delivery twice.
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(20);
      await expect(movementModel.countDocuments({}).exec()).resolves.toBe(1);
      // The replay returns the ORIGINAL entry.
      expect(second.movements[0]?.id).toBe(first.movements[0]?.id);
    });

    it('applies a repeated stock-out ONCE', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 20);
      const key = newKey('idem-out');

      const body = {
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 5,
        idempotencyKey: key,
      };
      const first = await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send(body);
      const second = await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send(body);

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(asMutation(successData(second.body)).replayed).toBe(true);
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(15);
    });

    it('applies a repeated transfer ONCE, replaying both legs', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 20);
      const key = newKey('idem-tr');

      const body = {
        variant: tenant.variantId,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 8,
        idempotencyKey: key,
      };
      await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send(body);
      const second = await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send(body);

      expect(second.status).toBe(200);
      const replay = asMutation(successData(second.body));
      expect(replay.replayed).toBe(true);
      expect(replay.movements).toHaveLength(2);

      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(12);
      await expect(quantityAt(tenant, InventoryLocation.GODOWN)).resolves.toBe(8);
    });

    it('REJECTS the same key with a different quantity', async () => {
      const tenant = await createTenant('alpha');
      const key = newKey('reuse');

      await stockIn(tenant, InventoryLocation.SHOP, 10, tenant.admin, key);

      const response = await authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 20,
        idempotencyKey: key,
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(10);
    });

    it('REJECTS the same key used for a different operation', async () => {
      const tenant = await createTenant('alpha');
      const key = newKey('reuse2');
      await stockIn(tenant, InventoryLocation.SHOP, 10, tenant.admin, key);

      const response = await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 10,
        idempotencyKey: key,
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(10);
    });

    it('ignores a changed reason — it is a note, not part of the operation', async () => {
      const tenant = await createTenant('alpha');
      const key = newKey('reason');

      await authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 10,
        reason: 'Delivery',
        idempotencyKey: key,
      });

      const second = await authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 10,
        reason: 'Delivery from supplier',
        idempotencyKey: key,
      });

      expect(second.status).toBe(200);
      expect(asMutation(successData(second.body)).replayed).toBe(true);
    });

    it('lets two companies use the same key independently', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      const key = newKey('shared');

      await stockIn(alpha, InventoryLocation.SHOP, 10, alpha.admin, key);
      const inBeta = await authed('post', ROUTES.stockIn, beta.admin, beta.companyId).send({
        variant: beta.variantId,
        location: InventoryLocation.SHOP,
        quantity: 7,
        idempotencyKey: key,
      });

      expect(inBeta.status).toBe(200);
      expect(asMutation(successData(inBeta.body)).replayed).toBe(false);
      await expect(quantityAt(alpha, InventoryLocation.SHOP)).resolves.toBe(10);
      await expect(quantityAt(beta, InventoryLocation.SHOP)).resolves.toBe(7);
    });

    it.each([
      ['missing', undefined],
      ['too short', 'abc'],
      ['containing a space', 'has a space'],
    ])('refuses a key that is %s', async (_label, key) => {
      const tenant = await createTenant('alpha');

      const response = await authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 5,
        ...(key === undefined ? {} : { idempotencyKey: key }),
      });

      expect(response.status).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // Concurrency — the property that cannot be checked by reading the code
  // -------------------------------------------------------------------------

  describe('concurrency', () => {
    it('lets only ONE of two competing stock-outs win', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 10);

      // 7 + 6 = 13 against 10. Both cannot succeed.
      const [a, b] = await Promise.all([
        authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
          variant: tenant.variantId,
          location: InventoryLocation.SHOP,
          quantity: 7,
          idempotencyKey: newKey('cc-a'),
        }),
        authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
          variant: tenant.variantId,
          location: InventoryLocation.SHOP,
          quantity: 6,
          idempotencyKey: newKey('cc-b'),
        }),
      ]);

      const statuses = [a.status, b.status].sort();
      expect(statuses).toEqual([200, 409]);

      const remaining = await quantityAt(tenant, InventoryLocation.SHOP);
      // 3 if the 7 won, 4 if the 6 did. Never negative, and never both.
      expect([3, 4]).toContain(remaining);

      // The ledger records exactly the operations that actually happened.
      const sales = await movementModel.countDocuments({ type: MovementType.SALE }).exec();
      expect(sales).toBe(1);
    });

    it('never oversells under heavier contention', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 10);

      // Ten simultaneous requests for 3 each: 30 wanted, 10 available, so at
      // most three can succeed.
      const attempts = Array.from({ length: 10 }, (_, index) =>
        authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
          variant: tenant.variantId,
          location: InventoryLocation.SHOP,
          quantity: 3,
          idempotencyKey: newKey(`storm-${String(index)}`),
        }),
      );

      const results = await Promise.all(attempts);
      const succeeded = results.filter((result) => result.status === 200).length;

      expect(succeeded).toBe(3);
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(1);
      await expect(
        movementModel.countDocuments({ type: MovementType.SALE }).exec(),
      ).resolves.toBe(succeeded);
    });

    it('loses no stock when concurrent stock-ins race to create the position', async () => {
      const tenant = await createTenant('alpha');

      // All five are the FIRST movement for this position, so all five try to
      // upsert it. The unique index is what makes them collapse into one row.
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, index) =>
          authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
            variant: tenant.variantId,
            location: InventoryLocation.SHOP,
            quantity: 4,
            idempotencyKey: newKey(`race-in-${String(index)}`),
          }),
        ),
      );

      expect(results.every((result) => result.status === 200)).toBe(true);
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(20);
      await expect(
        inventoryModel.countDocuments({ company: tenant.companyId, variant: tenant.variantId }).exec(),
      ).resolves.toBe(1);
    });

    it('keeps transfers consistent under contention', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 20);

      // Five transfers of 5 from a source holding 20: four can succeed.
      const results = await Promise.all(
        Array.from({ length: 5 }, (_, index) =>
          authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
            variant: tenant.variantId,
            fromLocation: InventoryLocation.SHOP,
            toLocation: InventoryLocation.GODOWN,
            quantity: 5,
            idempotencyKey: newKey(`race-tr-${String(index)}`),
          }),
        ),
      );

      const succeeded = results.filter((result) => result.status === 200).length;
      const shop = await quantityAt(tenant, InventoryLocation.SHOP);
      const godown = await quantityAt(tenant, InventoryLocation.GODOWN);

      // Whatever interleaving occurred, nothing was created or destroyed.
      expect(shop + godown).toBe(20);
      expect(godown).toBe(succeeded * 5);
      expect(shop).toBeGreaterThanOrEqual(0);
    });

    it('applies a concurrently retried key exactly once', async () => {
      const tenant = await createTenant('alpha');
      const key = newKey('cc-idem');

      // The race the unique index exists for: neither request can see the other,
      // so both pass the fingerprint pre-check.
      const results = await Promise.all(
        Array.from({ length: 4 }, () =>
          authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
            variant: tenant.variantId,
            location: InventoryLocation.SHOP,
            quantity: 10,
            idempotencyKey: key,
          }),
        ),
      );

      expect(results.every((result) => result.status === 200)).toBe(true);
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(10);
      await expect(movementModel.countDocuments({ idempotencyKey: key }).exec()).resolves.toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // Transaction requirement
  // -------------------------------------------------------------------------

  describe('transaction requirement', () => {
    it('refuses every mutation when the deployment cannot transact', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 10);

      transactions.setCapabilityForTesting({ supported: false });

      const bodies: [string, Record<string, unknown>][] = [
        [
          ROUTES.stockIn,
          { variant: tenant.variantId, location: InventoryLocation.SHOP, quantity: 1 },
        ],
        [
          ROUTES.stockOut,
          { variant: tenant.variantId, location: InventoryLocation.SHOP, quantity: 1 },
        ],
        [
          ROUTES.returns,
          { variant: tenant.variantId, location: InventoryLocation.SHOP, quantity: 1 },
        ],
        [
          ROUTES.adjustments,
          {
            variant: tenant.variantId,
            location: InventoryLocation.SHOP,
            physicalQuantity: 5,
            reason: 'count',
          },
        ],
        [
          ROUTES.transfers,
          {
            variant: tenant.variantId,
            fromLocation: InventoryLocation.SHOP,
            toLocation: InventoryLocation.GODOWN,
            quantity: 1,
          },
        ],
      ];

      for (const [route, body] of bodies) {
        const response = await authed('post', route, tenant.admin, tenant.companyId).send({
          ...body,
          idempotencyKey: newKey('notxn'),
        });

        // 503, not 400: nothing is wrong with the request. The server cannot
        // honour it safely, and it says so rather than half-applying it.
        expect(response.status).toBe(503);
        expect(errorCode(response.body)).toBe(ErrorCode.TRANSACTION_UNAVAILABLE);
      }

      // Refused means refused: not one unit moved.
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(10);
      await expect(movementModel.countDocuments({}).exec()).resolves.toBe(1);
    });

    it('still allows READS when transactions are unavailable', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 10);

      transactions.setCapabilityForTesting({ supported: false });

      // Visibility is not a write, so losing transactions must not blind anyone.
      const listed = await authed('get', ROUTES.inventory, tenant.staff, tenant.companyId);
      const history = await authed('get', ROUTES.movements, tenant.staff, tenant.companyId);

      expect(listed.status).toBe(200);
      expect(history.status).toBe(200);
    });

    it('reports the deployment it detected', async () => {
      // The suite refuses to run without transactions, so this is the real
      // topology rather than a stub.
      const capability = transactions.getCapability();
      expect(capability.supported).toBe(true);
      expect(capability.topology).toMatch(/replica set|mongos/);
    });
  });

  // -------------------------------------------------------------------------
  // Ledger integrity and immutability
  // -------------------------------------------------------------------------

  describe('ledger', () => {
    it('reconciles: the ledger sums to the current quantity', async () => {
      const tenant = await createTenant('alpha');

      await stockIn(tenant, InventoryLocation.SHOP, 20);
      await stockIn(tenant, InventoryLocation.SHOP, 10);
      await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 7,
        idempotencyKey: newKey('rec1'),
      });
      await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 10,
        idempotencyKey: newKey('rec2'),
      });
      await authed('post', ROUTES.adjustments, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        physicalQuantity: 12,
        reason: 'count',
        idempotencyKey: newKey('rec3'),
      });
      await authed('post', ROUTES.returns, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 3,
        idempotencyKey: newKey('rec4'),
      });

      // 20 +10 -7 -10 -> 13, adjusted to 12, +3 -> 15.
      const shop = await quantityAt(tenant, InventoryLocation.SHOP);
      expect(shop).toBe(15);

      // Independently derived from the ledger. The two agreeing is the one
      // invariant that would otherwise only be checked by counting a shelf.
      const derived = await deriveFromLedger(tenant, InventoryLocation.SHOP);
      expect(derived).toBe(shop);

      const godown = await quantityAt(tenant, InventoryLocation.GODOWN);
      expect(await deriveFromLedger(tenant, InventoryLocation.GODOWN)).toBe(godown);
    });

    it('exposes NO route that edits or deletes a movement', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 5);
      const movement = await movementModel.findOne({}).exec();
      const movementId = movement?._id.toString() ?? '';

      // History is immutable by construction: a mistake is corrected by
      // recording a further operation, never by rewriting the past.
      for (const method of ['patch', 'delete'] as const) {
        const response = await authed(
          method,
          `${ROUTES.movements}/${movementId}`,
          tenant.admin,
          tenant.companyId,
        ).send({ quantity: 999 });

        expect([404, 405]).toContain(response.status);
      }

      const unchanged = await movementModel.findById(movementId).exec();
      expect(unchanged?.quantity).toBe(5);
    });

    it('keeps company, variant and location consistent across the write', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 5);

      const position = await inventoryModel.findOne({}).exec();
      const movement = await movementModel.findOne({}).exec();

      expect(position?.company.toString()).toBe(tenant.companyId);
      expect(movement?.company.toString()).toBe(position?.company.toString());
      expect(movement?.variant.toString()).toBe(position?.variant.toString());
      expect(movement?.location).toBe(position?.location);
    });

    it('never stores a negative quantity on a position', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 3);

      for (const quantity of [5, 4, 10]) {
        await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
          variant: tenant.variantId,
          location: InventoryLocation.SHOP,
          quantity,
          idempotencyKey: newKey('neg'),
        });
      }

      const negatives = await inventoryModel.countDocuments({ quantity: { $lt: 0 } }).exec();
      expect(negatives).toBe(0);
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(3);
    });

    async function deriveFromLedger(
      tenant: Tenant,
      location: InventoryLocation,
    ): Promise<number> {
      const movements = await movementModel
        .find({ company: tenant.companyId, variant: tenant.variantId, location })
        .sort({ createdAt: 1, _id: 1 })
        .exec();

      return movements.reduce((running, movement) => {
        switch (movement.type) {
          case MovementType.PURCHASE:
          case MovementType.SALES_RETURN:
          case MovementType.TRANSFER_IN:
            return running + movement.quantity;
          case MovementType.SALE:
          case MovementType.TRANSFER_OUT:
            return running - movement.quantity;
          case MovementType.ADJUSTMENT:
            // Signed; the sign is carried by the value.
            return running + movement.quantity;
          default:
            return running;
        }
      }, 0);
    }
  });

  // -------------------------------------------------------------------------
  // Validation
  // -------------------------------------------------------------------------

  describe('validation', () => {
    it.each([
      ['zero', 0],
      ['negative', -5],
      ['fractional', 2.5],
      ['a string', 'ten'],
      ['absurdly large', 999_999_999],
      ['Infinity as a string', 'Infinity'],
      ['NaN as a string', 'NaN'],
    ])('refuses a %s quantity', async (_label, quantity) => {
      const tenant = await createTenant('alpha');

      const response = await authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity,
        idempotencyKey: newKey('bad'),
      });

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
      await expect(inventoryModel.countDocuments({}).exec()).resolves.toBe(0);
    });

    it('refuses an unknown location', async () => {
      const tenant = await createTenant('alpha');

      const response = await authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: 'WAREHOUSE_7',
        quantity: 5,
        idempotencyKey: newKey('loc'),
      });

      expect(response.status).toBe(400);
    });

    it('refuses a malformed variant id', async () => {
      const tenant = await createTenant('alpha');

      const response = await authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
        variant: 'not-an-object-id',
        location: InventoryLocation.SHOP,
        quantity: 5,
        idempotencyKey: newKey('var'),
      });

      expect(response.status).toBe(400);
    });

    it('refuses a variant that has been retired', async () => {
      const tenant = await createTenant('alpha');
      await connection
        .collection('product_variants')
        .updateOne({}, { $set: { isActive: false } });

      const response = await authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 5,
        idempotencyKey: newKey('inactive'),
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.VARIANT_INACTIVE);
    });

    it('refuses an abusive page size', async () => {
      const tenant = await createTenant('alpha');

      const response = await authed(
        'get',
        `${ROUTES.inventory}?limit=100000`,
        tenant.staff,
        tenant.companyId,
      );

      expect(response.status).toBe(400);
    });

    it('refuses a sort outside the allowlist', async () => {
      const tenant = await createTenant('alpha');

      const response = await authed(
        'get',
        `${ROUTES.inventory}?sort=${encodeURIComponent('{"$where":"1"}')}`,
        tenant.staff,
        tenant.companyId,
      );

      expect(response.status).toBe(400);
    });

    it('refuses an inverted date range on the history', async () => {
      const tenant = await createTenant('alpha');

      const response = await authed(
        'get',
        `${ROUTES.movements}?from=2026-06-01T00:00:00.000Z&to=2026-01-01T00:00:00.000Z`,
        tenant.staff,
        tenant.companyId,
      );

      expect(response.status).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // Reads
  // -------------------------------------------------------------------------

  describe('reads', () => {
    it('lists positions with their catalog identity', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 24);

      const response = await authed('get', ROUTES.inventory, tenant.staff, tenant.companyId);

      expect(response.status).toBe(200);
      const page = asPage(successData(response.body));
      expect(page.meta.total).toBe(1);

      const [row] = page.items;
      expect(isRecord(row) && row['quantity']).toBe(24);
      // Identity comes from the catalog rather than being copied into inventory.
      expect(isRecord(row) && isRecord(row['product']) && row['product']['size']).toBe('9');
    });

    it('filters by variant sizeType, counting a legacy variant without one as BIG', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 10);

      // A kids' (SMALL) variant of the same product, same size and colour.
      const added = await authed(
        'post',
        `${ROUTES.products}/${tenant.productId}/variants`,
        tenant.admin,
        tenant.companyId,
      ).send({ size: '9', color: 'Black', sizeType: 'SMALL' });
      expect(added.status).toBe(201);
      const addedData = successData(added.body);
      const smallVariant =
        isRecord(addedData) && Array.isArray(addedData['variants'])
          ? (addedData['variants'] as Record<string, unknown>[]).find(
              (v) => v['sizeType'] === 'SMALL',
            )
          : undefined;
      const smallId = String(smallVariant?.['id']);
      await stockIn({ ...tenant, variantId: smallId }, InventoryLocation.SHOP, 4);

      // The original variant predates size types: nothing stored.
      await connection
        .collection('product_variants')
        .updateOne({ _id: new Types.ObjectId(tenant.variantId) }, { $unset: { sizeType: '' } });

      async function list(sizeType: string): Promise<PagePayload> {
        const response = await authed(
          'get',
          `${ROUTES.inventory}?sizeType=${sizeType}`,
          tenant.staff,
          tenant.companyId,
        );
        expect(response.status).toBe(200);
        return asPage(successData(response.body));
      }

      const small = await list('SMALL');
      expect(small.meta.total).toBe(1);
      const [smallRow] = small.items;
      expect(isRecord(smallRow) && isRecord(smallRow['product']) && smallRow['product']['sizeType']).toBe(
        'SMALL',
      );
      expect(isRecord(smallRow) && smallRow['quantity']).toBe(4);

      const big = await list('BIG');
      expect(big.meta.total).toBe(1);
      const [bigRow] = big.items;
      expect(isRecord(bigRow) && isRecord(bigRow['product']) && bigRow['product']['sizeType']).toBe(
        'BIG',
      );
      expect(isRecord(bigRow) && bigRow['quantity']).toBe(10);

      const bad = await authed('get', `${ROUTES.inventory}?sizeType=HUGE`, tenant.staff, tenant.companyId);
      expect(bad.status).toBe(400);
    });

    it('filters by location and by stock state', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 10);
      await stockIn(tenant, InventoryLocation.GODOWN, 5);
      await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.GODOWN,
        quantity: 5,
        idempotencyKey: newKey('empty'),
      });

      const shop = await authed(
        'get',
        `${ROUTES.inventory}?location=SHOP`,
        tenant.staff,
        tenant.companyId,
      );
      expect(asPage(successData(shop.body)).meta.total).toBe(1);

      const out = await authed(
        'get',
        `${ROUTES.inventory}?stockState=out`,
        tenant.staff,
        tenant.companyId,
      );
      expect(asPage(successData(out.body)).meta.total).toBe(1);

      const inStock = await authed(
        'get',
        `${ROUTES.inventory}?stockState=in_stock`,
        tenant.staff,
        tenant.companyId,
      );
      expect(asPage(successData(inStock.body)).meta.total).toBe(1);
    });

    it.each([
      ['article number', 'INV-ALPHA-1'],
      ['article name', 'Air Max'],
      ['variant SKU', 'INV-ALPHA-1-9-BLACK'],
    ])('searches by %s', async (_label, term) => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 10);

      const response = await authed(
        'get',
        `${ROUTES.inventory}?search=${encodeURIComponent(term)}`,
        tenant.staff,
        tenant.companyId,
      );

      expect(asPage(successData(response.body)).meta.total).toBe(1);
    });

    it('treats a search metacharacter as literal text', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 10);

      const response = await authed(
        'get',
        `${ROUTES.inventory}?search=${encodeURIComponent('.*')}`,
        tenant.staff,
        tenant.companyId,
      );

      expect(asPage(successData(response.body)).meta.total).toBe(0);
    });

    it('sorts by quantity', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 30);
      await stockIn(tenant, InventoryLocation.GODOWN, 5);

      const ascending = await authed(
        'get',
        `${ROUTES.inventory}?sort=quantity_asc`,
        tenant.staff,
        tenant.companyId,
      );
      const quantities = asPage(successData(ascending.body)).items.map((item) =>
        isRecord(item) ? item['quantity'] : null,
      );

      expect(quantities).toEqual([5, 30]);
    });

    it('paginates', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 10);
      await stockIn(tenant, InventoryLocation.GODOWN, 10);

      const response = await authed(
        'get',
        `${ROUTES.inventory}?limit=1&page=1`,
        tenant.staff,
        tenant.companyId,
      );

      const page = asPage(successData(response.body));
      expect(page.items).toHaveLength(1);
      expect(page.meta).toMatchObject({ total: 2, totalPages: 2, hasMore: true });
    });

    it('returns a position with its recent history', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 20);
      await stockIn(tenant, InventoryLocation.SHOP, 5);

      const position = await inventoryModel.findOne({}).exec();
      const response = await authed(
        'get',
        `${ROUTES.inventory}/${position?._id.toString() ?? ''}`,
        tenant.staff,
        tenant.companyId,
      );

      expect(response.status).toBe(200);
      const detail = successData(response.body);
      if (!isRecord(detail) || !Array.isArray(detail['recentMovements'])) {
        throw new Error('expected a detail payload');
      }
      expect(detail['recentMovements']).toHaveLength(2);
      // Newest first, which is how history reads.
      const first = detail['recentMovements'][0];
      expect(isRecord(first) && first['inventoryAfter']).toBe(25);
    });

    it('lists every location a variant is held at', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 10);
      await stockIn(tenant, InventoryLocation.GODOWN, 40);

      const response = await authed(
        'get',
        `${ROUTES.inventory}/variants/${tenant.variantId}/positions`,
        tenant.staff,
        tenant.companyId,
      );

      expect(response.status).toBe(200);
      const positions = successData(response.body);
      expect(Array.isArray(positions) ? positions.length : 0).toBe(2);
    });

    it('filters history by type, location and actor', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 20, tenant.staff);
      await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 5,
        idempotencyKey: newKey('hist'),
      });

      const purchases = await authed(
        'get',
        `${ROUTES.movements}?type=PURCHASE`,
        tenant.staff,
        tenant.companyId,
      );
      expect(asPage(successData(purchases.body)).meta.total).toBe(1);

      const byActor = await authed(
        'get',
        `${ROUTES.movements}?performedBy=${tenant.staff.userId}`,
        tenant.staff,
        tenant.companyId,
      );
      expect(asPage(successData(byActor.body)).meta.total).toBe(1);

      const atShop = await authed(
        'get',
        `${ROUTES.movements}?location=SHOP`,
        tenant.staff,
        tenant.companyId,
      );
      expect(asPage(successData(atShop.body)).meta.total).toBe(2);
    });

    it('names the actor on a history entry', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 5, tenant.staff);

      const response = await authed('get', ROUTES.movements, tenant.staff, tenant.companyId);
      const [entry] = asPage(successData(response.body)).items;

      expect(isRecord(entry) && isRecord(entry['performedBy']) && entry['performedBy']['id']).toBe(
        tenant.staff.userId,
      );
      expect(isRecord(entry) && isRecord(entry['performedBy']) && entry['performedBy']['name']).toBe(
        'Inv alpha-staff',
      );
    });

    it('never publishes the internal request fingerprint', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 5);

      const response = await authed('get', ROUTES.movements, tenant.staff, tenant.companyId);

      expect(response.text).not.toContain('requestFingerprint');
    });
  });

  // -------------------------------------------------------------------------
  // Permissions
  // -------------------------------------------------------------------------

  describe('permissions', () => {
    it('lets STAFF read, stock in and stock out', async () => {
      const tenant = await createTenant('alpha');

      const listed = await authed('get', ROUTES.inventory, tenant.staff, tenant.companyId);
      const history = await authed('get', ROUTES.movements, tenant.staff, tenant.companyId);
      expect(listed.status).toBe(200);
      expect(history.status).toBe(200);

      const stockedIn = await authed('post', ROUTES.stockIn, tenant.staff, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 10,
        idempotencyKey: newKey('staff-in'),
      });
      expect(stockedIn.status).toBe(200);

      const stockedOut = await authed('post', ROUTES.stockOut, tenant.staff, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 2,
        idempotencyKey: newKey('staff-out'),
      });
      expect(stockedOut.status).toBe(200);
    });

    it.each([
      [
        'adjust',
        ROUTES.adjustments,
        { location: InventoryLocation.SHOP, physicalQuantity: 5, reason: 'count' },
      ],
      [
        'transfer',
        ROUTES.transfers,
        { fromLocation: InventoryLocation.SHOP, toLocation: InventoryLocation.GODOWN, quantity: 1 },
      ],
      ['return', ROUTES.returns, { location: InventoryLocation.SHOP, quantity: 1 }],
    ])('refuses STAFF the supervisory %s operation', async (_label, route, extra) => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 10);

      const response = await authed('post', route, tenant.staff, tenant.companyId).send({
        variant: tenant.variantId,
        idempotencyKey: newKey('staff-denied'),
        ...extra,
      });

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
      await expect(quantityAt(tenant, InventoryLocation.SHOP)).resolves.toBe(10);
    });

    it('lets MANAGER perform every operation', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 20, tenant.manager);

      // Each body carries exactly the fields its own DTO declares — a transfer
      // has fromLocation/toLocation and no , and the global
      // forbidNonWhitelisted would reject the extra field.
      const operations: [string, Record<string, unknown>][] = [
        [
          ROUTES.adjustments,
          { location: InventoryLocation.SHOP, physicalQuantity: 18, reason: 'count' },
        ],
        [
          ROUTES.transfers,
          {
            fromLocation: InventoryLocation.SHOP,
            toLocation: InventoryLocation.GODOWN,
            quantity: 2,
          },
        ],
        [ROUTES.returns, { location: InventoryLocation.SHOP, quantity: 1 }],
      ];

      for (const [route, extra] of operations) {
        const response = await authed('post', route, tenant.manager, tenant.companyId).send({
          variant: tenant.variantId,
          idempotencyKey: newKey('mgr'),
          ...extra,
        });
        expect(response.status).toBe(200);
      }
    });

    it('lets ADMIN perform every operation', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 20, tenant.admin);

      const adjusted = await authed(
        'post',
        ROUTES.adjustments,
        tenant.admin,
        tenant.companyId,
      ).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        physicalQuantity: 19,
        reason: 'count',
        idempotencyKey: newKey('admin'),
      });

      expect(adjusted.status).toBe(200);
    });

    it('refuses a SUPER_ADMIN with no membership — the platform grant is narrow', async () => {
      const tenant = await createTenant('alpha');
      const root = await registerActor('platform');
      await userModel
        .updateOne({ _id: root.userId }, { $set: { globalRole: GlobalRole.SUPER_ADMIN } })
        .exec();

      // SUPER_ADMIN_COMPANY_PERMISSIONS covers company:read and
      // company:manage_users only. A platform operator has no business moving a
      // tenant's stock, and no inventory permission reaches them.
      const response = await authed('post', ROUTES.stockIn, root, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 5,
        idempotencyKey: newKey('root'),
      });

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });

    it('refuses an inventory request with no company context', async () => {
      const tenant = await createTenant('alpha');

      const response = await authed('get', ROUTES.inventory, tenant.admin);

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });
  });

  // -------------------------------------------------------------------------
  // Tenant isolation
  // -------------------------------------------------------------------------

  describe('tenant isolation', () => {
    it('refuses to move stock for ANOTHER company variant', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');

      const response = await authed('post', ROUTES.stockIn, beta.admin, beta.companyId).send({
        // Beta's admin, acting in beta, naming alpha's variant.
        variant: alpha.variantId,
        location: InventoryLocation.SHOP,
        quantity: 10,
        idempotencyKey: newKey('cross-in'),
      });

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.VARIANT_NOT_FOUND);
      await expect(inventoryModel.countDocuments({}).exec()).resolves.toBe(0);
    });

    it.each([
      ['stock-out', ROUTES.stockOut, { quantity: 1 }],
      ['return', ROUTES.returns, { quantity: 1 }],
      ['adjustment', ROUTES.adjustments, { physicalQuantity: 1, reason: 'x' }],
    ])('refuses %s against another company variant', async (_label, route, extra) => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      await stockIn(alpha, InventoryLocation.SHOP, 20);

      const response = await authed('post', route, beta.admin, beta.companyId).send({
        variant: alpha.variantId,
        location: InventoryLocation.SHOP,
        idempotencyKey: newKey('cross'),
        ...extra,
      });

      expect(response.status).toBe(404);
      // Alpha's stock is untouched.
      await expect(quantityAt(alpha, InventoryLocation.SHOP)).resolves.toBe(20);
    });

    it('refuses a transfer of another company stock', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      await stockIn(alpha, InventoryLocation.SHOP, 20);

      const response = await authed('post', ROUTES.transfers, beta.manager, beta.companyId).send({
        variant: alpha.variantId,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 5,
        idempotencyKey: newKey('cross-tr'),
      });

      expect(response.status).toBe(404);
      await expect(quantityAt(alpha, InventoryLocation.SHOP)).resolves.toBe(20);
      await expect(quantityAt(alpha, InventoryLocation.GODOWN)).resolves.toBe(0);
    });

    it('hides another company positions from the list and search', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      await stockIn(alpha, InventoryLocation.SHOP, 24);

      const listed = await authed('get', ROUTES.inventory, beta.admin, beta.companyId);
      expect(asPage(successData(listed.body)).meta.total).toBe(0);

      const searched = await authed(
        'get',
        `${ROUTES.inventory}?search=INV-ALPHA-1`,
        beta.admin,
        beta.companyId,
      );
      const searchedPage = asPage(successData(searched.body));
      expect(searchedPage.meta.total).toBe(0);
      // Asserted on the DATA, not the raw text: the envelope echoes the request
      // path, which contains the caller's own search term. That is not a leak.
      expect(searchedPage.items).toEqual([]);
    });

    it('refuses to read another company position by id', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      await stockIn(alpha, InventoryLocation.SHOP, 24);

      const position = await inventoryModel.findOne({ company: alpha.companyId }).exec();
      const response = await authed(
        'get',
        `${ROUTES.inventory}/${position?._id.toString() ?? ''}`,
        beta.admin,
        beta.companyId,
      );

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.INVENTORY_NOT_FOUND);
    });

    it('hides another company history', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      await stockIn(alpha, InventoryLocation.SHOP, 24);

      const response = await authed('get', ROUTES.movements, beta.admin, beta.companyId);

      expect(asPage(successData(response.body)).meta.total).toBe(0);
    });

    it('refuses to read positions for another company variant', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      await stockIn(alpha, InventoryLocation.SHOP, 24);

      const response = await authed(
        'get',
        `${ROUTES.inventory}/variants/${alpha.variantId}/positions`,
        beta.admin,
        beta.companyId,
      );

      expect(response.status).toBe(404);
    });

    it('scopes history filters to the caller company', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      await stockIn(alpha, InventoryLocation.SHOP, 24, alpha.staff);

      // Beta asking about alpha's actor and alpha's variant gets nothing, rather
      // than a filtered view of somebody else's ledger.
      const byActor = await authed(
        'get',
        `${ROUTES.movements}?performedBy=${alpha.staff.userId}`,
        beta.admin,
        beta.companyId,
      );
      const byVariant = await authed(
        'get',
        `${ROUTES.movements}?variant=${alpha.variantId}`,
        beta.admin,
        beta.companyId,
      );

      expect(asPage(successData(byActor.body)).meta.total).toBe(0);
      expect(asPage(successData(byVariant.body)).meta.total).toBe(0);
    });

    it('lets each company move its own stock', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');

      await stockIn(alpha, InventoryLocation.SHOP, 10);
      await stockIn(beta, InventoryLocation.SHOP, 7);

      await expect(quantityAt(alpha, InventoryLocation.SHOP)).resolves.toBe(10);
      await expect(quantityAt(beta, InventoryLocation.SHOP)).resolves.toBe(7);
    });
  });

  // -------------------------------------------------------------------------
  // Indexes
  // -------------------------------------------------------------------------

  describe('storage', () => {
    it('enforces one position per variant per location', async () => {
      const indexes = await inventoryModel.collection.indexes();
      const unique = indexes.find(
        (index) =>
          index.key['company'] === 1 && index.key['variant'] === 1 && index.key['location'] === 1,
      );

      expect(unique?.unique).toBe(true);
    });

    it('refuses a duplicate position even when written directly', async () => {
      const tenant = await createTenant('alpha');
      await stockIn(tenant, InventoryLocation.SHOP, 5);
      const existing = await inventoryModel.findOne({}).exec();
      if (existing === null) throw new Error('expected a position');

      // The index is the real guarantee, not the upsert.
      await expect(
        inventoryModel.create({
          company: existing.company,
          variant: existing.variant,
          location: existing.location,
          quantity: 1,
        }),
      ).rejects.toMatchObject({ code: 11000 });
    });

    it('indexes the ledger for every history query it serves', async () => {
      const indexes = await movementModel.collection.indexes();
      const has = (...keys: string[]): boolean =>
        indexes.some((index) => keys.every((key) => index.key[key] !== undefined));

      expect(has('company', 'idempotencyKey', 'type')).toBe(true);
      expect(has('company', 'createdAt')).toBe(true);
      expect(has('company', 'variant', 'createdAt')).toBe(true);
      expect(has('company', 'location', 'createdAt')).toBe(true);
      expect(has('company', 'type', 'createdAt')).toBe(true);
      expect(has('company', 'performedBy', 'createdAt')).toBe(true);

      const idempotency = indexes.find(
        (index) =>
          index.key['company'] === 1 &&
          index.key['idempotencyKey'] === 1 &&
          index.key['type'] === 1,
      );
      expect(idempotency?.unique).toBe(true);
    });
  });
});
