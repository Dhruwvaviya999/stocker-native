/**
 * Phase 13: the daily stock-operation workflow, end to end.
 *
 * `inventory.e2e.spec.ts` covers the engine — what each operation does to a
 * quantity and a ledger entry. This file covers the WORKFLOW the phase is
 * about: the guarantees somebody leans on while standing at a shelf.
 *
 * TRANSACTIONS ARE REQUIRED. Every mutation here runs inside one, and the
 * concurrency tests are meaningless without them.
 */
import type { INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types, type Connection, type Model } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';

import { ErrorCode } from '@/common';
import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';
import { dropTestDatabase, resolveTestDatabase } from '@/testing/test-database';

import { InventoryLocation } from './enums/inventory-location.enum';
import { MovementType } from './enums/movement-type.enum';
import { StockState } from './enums/stock-state.enum';
import {
  InventoryMovement,
  type InventoryMovementDocument,
} from './schemas/inventory-movement.schema';
import { Inventory, type InventoryDocument } from './schemas/inventory.schema';
import { TransactionService } from './transaction.service';
import { createTestCompany, type TestCompanyMember } from '@/testing/test-identity';

const DEFAULT_URI = 'mongodb://127.0.0.1:27018/stocker_test_inventory_ops?replicaSet=rstest';

const TEST_TARGET = resolveTestDatabase(DEFAULT_URI, 'INVENTORY_OPS_TEST_MONGODB_URI');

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
  openingStock: '/api/v1/inventory/opening-stock',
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

function errorBody(body: unknown): Record<string, unknown> {
  if (!isRecord(body) || body['success'] !== false || !isRecord(body['error'])) {
    throw new Error(`expected an error envelope, received ${describeValue(body)}`);
  }
  return body['error'];
}

function errorCode(body: unknown): string {
  const code = errorBody(body)['code'];
  if (typeof code !== 'string') throw new Error(`error envelope has no code`);
  return code;
}

/** The `constraints` a structured refusal carries, flattened for assertion. */
function errorConstraints(body: unknown, field: string): string[] {
  const details = errorBody(body)['details'];
  if (!Array.isArray(details)) return [];

  for (const detail of details) {
    if (!isRecord(detail) || detail['field'] !== field) continue;
    const constraints = detail['constraints'];
    if (Array.isArray(constraints)) return constraints.map(String);
  }
  return [];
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

interface MutationPayload {
  inventory: { id: string; location: string; quantity: number; stockState: string }[];
  movements: { id: string; type: string; quantity: number; idempotencyKey: string }[];
  replayed: boolean;
}

function asMutation(data: unknown): MutationPayload {
  const record = asRecord(data);
  if (!Array.isArray(record['inventory']) || !Array.isArray(record['movements'])) {
    throw new Error(`not a StockMutationResult: ${describeValue(data)}`);
  }
  return record as unknown as MutationPayload;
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
function newKey(label = 'k'): string {
  keyCounter += 1;
  return `${label}-ops-key-${String(keyCounter).padStart(6, '0')}`;
}

describe('Inventory operations workflow (e2e)', () => {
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
  }, 180_000);

  afterAll(async () => {
    await dropTestDatabase(connection);
    await app.close();
  });

  beforeEach(async () => {
    await Promise.all([
      movementModel.deleteMany({}).exec(),
      inventoryModel.deleteMany({}).exec(),
      connection.collection('notifications').deleteMany({}),
      connection.collection('stock_transfers').deleteMany({}),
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

  async function createTenant(prefix: string): Promise<Tenant> {
    emailCounter += 1;
    const tenantCompany = await createTestCompany(app, {
      name: `Ops ${prefix} ${String(emailCounter)}`,
      roles: [CompanyRole.MANAGER, CompanyRole.STAFF],
      adminName: `Ops ${prefix}-admin`,
      memberNames: [`Ops ${prefix}-manager`, `Ops ${prefix}-staff`],
    });
    const companyId = tenantCompany.companyId;
    const admin = tenantCompany.admin;
    const [manager, staff] = tenantCompany.members as [TestCompanyMember, TestCompanyMember];

    const category = await authed('post', ROUTES.categories, admin, companyId).send({
      name: 'Shoes',
    });
    const brand = await authed('post', ROUTES.brands, admin, companyId).send({ name: 'Nike' });

    const product = await authed('post', ROUTES.products, admin, companyId).send({
      articleNo: `OPS-${prefix.toUpperCase()}-1`,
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

  async function stockIn(
    tenant: Tenant,
    quantity: number,
    location: InventoryLocation = InventoryLocation.SHOP,
    actor: Actor = tenant.admin,
  ): Promise<MutationPayload> {
    const response = await authed('post', ROUTES.stockIn, actor, tenant.companyId).send({
      variant: tenant.variantId,
      location,
      quantity,
      idempotencyKey: newKey('in'),
    });
    expect(response.status).toBe(200);
    return asMutation(successData(response.body));
  }

  async function positionAt(
    tenant: Tenant,
    location: InventoryLocation,
  ): Promise<InventoryDocument | null> {
    return inventoryModel
      .findOne({ company: tenant.companyId, variant: tenant.variantId, location })
      .exec();
  }

  /* ======================================================================== */
  /* Transfers                                                                */
  /* ======================================================================== */

  describe('transfers', () => {
    it('moves stock and records both legs under one idempotency key', async () => {
      const tenant = await createTenant('xfer');
      await stockIn(tenant, 12, InventoryLocation.SHOP);
      await stockIn(tenant, 36, InventoryLocation.GODOWN);

      const key = newKey('xfer');
      const response = await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send(
        {
          variant: tenant.variantId,
          fromLocation: InventoryLocation.SHOP,
          toLocation: InventoryLocation.GODOWN,
          quantity: 5,
          idempotencyKey: key,
        },
      );
      expect(response.status).toBe(200);

      const result = asMutation(successData(response.body));
      expect(result.movements).toHaveLength(2);

      /*
       * THE GROUPING KEY THE UI NEEDS.
       *
       * Both legs carry the SAME idempotency key and differ only by type. That
       * is what lets the movement history show one transfer instead of two
       * unrelated events — without a second ledger, and without inventing a
       * field. The unique index is `(company, idempotencyKey, type)`, so the
       * pair is exactly representable and cannot be extended to a third leg.
       */
      const keys = new Set(result.movements.map((movement) => movement.idempotencyKey));
      expect(keys).toEqual(new Set([key]));

      const types = result.movements.map((movement) => movement.type).sort();
      expect(types).toEqual([MovementType.TRANSFER_IN, MovementType.TRANSFER_OUT].sort());

      const [shop, godown] = await Promise.all([
        positionAt(tenant, InventoryLocation.SHOP),
        positionAt(tenant, InventoryLocation.GODOWN),
      ]);
      expect(shop?.quantity).toBe(7);
      expect(godown?.quantity).toBe(41);
    });

    it('records the counterpart location on each leg', async () => {
      // What the history needs to render "Shop → Godown" without joining the
      // two rows first.
      const tenant = await createTenant('counter');
      await stockIn(tenant, 10, InventoryLocation.SHOP);

      await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 4,
        idempotencyKey: newKey('xfer'),
      });

      const out = await movementModel.findOne({ type: MovementType.TRANSFER_OUT }).exec();
      const into = await movementModel.findOne({ type: MovementType.TRANSFER_IN }).exec();

      expect(out?.location).toBe(InventoryLocation.SHOP);
      expect(out?.counterpartLocation).toBe(InventoryLocation.GODOWN);
      expect(into?.location).toBe(InventoryLocation.GODOWN);
      expect(into?.counterpartLocation).toBe(InventoryLocation.SHOP);
    });

    it('refuses a transfer to the same location', async () => {
      const tenant = await createTenant('same');
      await stockIn(tenant, 10, InventoryLocation.SHOP);

      const response = await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send(
        {
          variant: tenant.variantId,
          fromLocation: InventoryLocation.SHOP,
          toLocation: InventoryLocation.SHOP,
          quantity: 4,
          idempotencyKey: newKey('same'),
        },
      );

      // The backend refuses it regardless of what the client checked first.
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);

      const shop = await positionAt(tenant, InventoryLocation.SHOP);
      expect(shop?.quantity).toBe(10);
      expect(await movementModel.countDocuments({ type: MovementType.TRANSFER_OUT })).toBe(0);
    });

    it('refuses a transfer larger than the source holds, and moves nothing', async () => {
      const tenant = await createTenant('short');
      await stockIn(tenant, 4, InventoryLocation.SHOP);

      const response = await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send(
        {
          variant: tenant.variantId,
          fromLocation: InventoryLocation.SHOP,
          toLocation: InventoryLocation.GODOWN,
          quantity: 30,
          idempotencyKey: newKey('short'),
        },
      );
      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.INSUFFICIENT_STOCK);

      // The figures a person at a shelf needs, carried on the refusal.
      const constraints = errorConstraints(response.body, 'quantity');
      expect(constraints).toContain('requested 30');
      expect(constraints).toContain('available 4');
      expect(constraints).toContain('location SHOP');

      // ALL OR NOTHING. The source is untouched and no destination was created.
      const shop = await positionAt(tenant, InventoryLocation.SHOP);
      expect(shop?.quantity).toBe(4);
      expect(await positionAt(tenant, InventoryLocation.GODOWN)).toBeNull();
      expect(await movementModel.countDocuments({})).toBe(1); // the stock-in only
    });

    it('survives two concurrent transfers that cannot both succeed', async () => {
      /*
       * SHOP = 10. Two transfers of 7 fire together.
       *
       * Exactly one must win. The guard is `quantity: { $gte: n }` in the
       * update FILTER, so the database decides — not a read-then-write in this
       * process, which is what would let both pass and leave the source at -4.
       */
      const tenant = await createTenant('race');
      await stockIn(tenant, 10, InventoryLocation.SHOP);

      const fire = () =>
        authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
          variant: tenant.variantId,
          fromLocation: InventoryLocation.SHOP,
          toLocation: InventoryLocation.GODOWN,
          quantity: 7,
          idempotencyKey: newKey('race'),
        });

      const [a, b] = await Promise.all([fire(), fire()]);
      const statuses = [a.status, b.status].sort();

      expect(statuses).toEqual([200, 409]);

      const [shop, godown] = await Promise.all([
        positionAt(tenant, InventoryLocation.SHOP),
        positionAt(tenant, InventoryLocation.GODOWN),
      ]);
      expect(shop?.quantity).toBe(3);
      expect(godown?.quantity).toBe(7);
      // Never negative. The whole point.
      expect(shop?.quantity).toBeGreaterThanOrEqual(0);
    });

    it('replays a retried transfer instead of moving stock twice', async () => {
      const tenant = await createTenant('replay');
      await stockIn(tenant, 10, InventoryLocation.SHOP);

      const payload = {
        variant: tenant.variantId,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 3,
        idempotencyKey: newKey('replay'),
      };

      const first = await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send(
        payload,
      );
      const second = await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send(
        payload,
      );

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(asMutation(successData(first.body)).replayed).toBe(false);
      expect(asMutation(successData(second.body)).replayed).toBe(true);

      const shop = await positionAt(tenant, InventoryLocation.SHOP);
      expect(shop?.quantity).toBe(7);
      // Two legs, not four.
      expect(
        await movementModel.countDocuments({
          type: { $in: [MovementType.TRANSFER_OUT, MovementType.TRANSFER_IN] },
        }),
      ).toBe(2);
    });

    it('rejects a reused key carrying a different request', async () => {
      const tenant = await createTenant('fingerprint');
      await stockIn(tenant, 20, InventoryLocation.SHOP);

      const key = newKey('fp');
      const first = await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 3,
        idempotencyKey: key,
      });
      expect(first.status).toBe(200);

      const second = await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        // Different quantity, same key: a bug or an attack, never a retry.
        quantity: 9,
        idempotencyKey: key,
      });
      expect(second.status).toBe(409);

      const shop = await positionAt(tenant, InventoryLocation.SHOP);
      expect(shop?.quantity).toBe(17);
    });

    it('refuses STAFF, who may not move stock between locations', async () => {
      const tenant = await createTenant('staffxfer');
      await stockIn(tenant, 10, InventoryLocation.SHOP);

      const response = await authed('post', ROUTES.transfers, tenant.staff, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 4,
        idempotencyKey: newKey('staff'),
      });
      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });
  });

  /* ======================================================================== */
  /* Transfer records                                                         */
  /* ======================================================================== */

  describe('transfer records', () => {
    const transfersCollection = () => connection.collection('stock_transfers');
    const year = new Date().getUTCFullYear();

    async function transfer(
      tenant: Tenant,
      quantity: number,
      overrides: Record<string, unknown> = {},
    ) {
      return authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: InventoryLocation.GODOWN,
        toLocation: InventoryLocation.SHOP,
        quantity,
        idempotencyKey: newKey('rec'),
        ...overrides,
      });
    }

    function transferOf(body: unknown): Record<string, unknown> {
      return asRecord(asRecord(successData(body))['transfer']);
    }

    it('writes a numbered record that both legs point at', async () => {
      const tenant = await createTenant('record');
      await stockIn(tenant, 20, InventoryLocation.GODOWN);

      const response = await transfer(tenant, 6, { reason: 'Weekend display' });
      expect(response.status).toBe(200);

      const record = transferOf(response.body);
      expect(record['transferNumber']).toBe(`TR-${String(year)}-000001`);
      expect(record).toMatchObject({
        fromLocation: InventoryLocation.GODOWN,
        toLocation: InventoryLocation.SHOP,
        totalQuantity: 6,
        reason: 'Weekend display',
      });
      expect(asRecord(record['transferredBy'])['id']).toBe(tenant.manager.userId);
      const [line] = record['lines'] as Record<string, unknown>[];
      expect(line?.['quantity']).toBe(6);
      expect(asRecord(line?.['product'])['variantId']).toBe(tenant.variantId);

      const legs = asMutation(successData(response.body)).movements as unknown as Record<
        string,
        unknown
      >[];
      for (const leg of legs) {
        expect(leg['referenceType']).toBe('TRANSFER');
        expect(leg['referenceId']).toBe(record['id']);
      }

      const stored = await transfersCollection().findOne({});
      const storedLine = (stored?.['lines'] as Record<string, unknown>[] | undefined)?.[0];
      expect(String(storedLine?.['outMovement'])).toBe(
        legs.find((leg) => leg['type'] === MovementType.TRANSFER_OUT)?.['id'],
      );
      expect(String(storedLine?.['inMovement'])).toBe(
        legs.find((leg) => leg['type'] === MovementType.TRANSFER_IN)?.['id'],
      );
    });

    it('numbers transfers in order, separately for each company', async () => {
      const alpha = await createTenant('numa');
      const beta = await createTenant('numb');
      await stockIn(alpha, 20, InventoryLocation.GODOWN);
      await stockIn(beta, 20, InventoryLocation.GODOWN);

      const a1 = transferOf((await transfer(alpha, 1)).body)['transferNumber'];
      const a2 = transferOf((await transfer(alpha, 1)).body)['transferNumber'];
      const b1 = transferOf((await transfer(beta, 1)).body)['transferNumber'];

      expect([a1, a2, b1]).toEqual([
        `TR-${String(year)}-000001`,
        `TR-${String(year)}-000002`,
        `TR-${String(year)}-000001`,
      ]);
    });

    it('returns the same record on a replay and writes only one', async () => {
      const tenant = await createTenant('recreplay');
      await stockIn(tenant, 10, InventoryLocation.GODOWN);
      const key = newKey('recreplay');

      const first = await transfer(tenant, 2, { idempotencyKey: key });
      const second = await transfer(tenant, 2, { idempotencyKey: key });

      expect(asMutation(successData(second.body)).replayed).toBe(true);
      expect(transferOf(second.body)['id']).toBe(transferOf(first.body)['id']);
      expect(await transfersCollection().countDocuments({})).toBe(1);
    });

    it('writes no record, and spends no number, when the source is short', async () => {
      const tenant = await createTenant('recshort');
      await stockIn(tenant, 3, InventoryLocation.GODOWN);

      const refused = await transfer(tenant, 5);
      expect(refused.status).toBe(409);
      expect(errorCode(refused.body)).toBe(ErrorCode.INSUFFICIENT_STOCK);
      expect(await transfersCollection().countDocuments({})).toBe(0);

      // The early check refused it before a number was allocated.
      const next = await transfer(tenant, 3);
      expect(transferOf(next.body)['transferNumber']).toBe(`TR-${String(year)}-000001`);
    });

    it('keeps exactly one record when two transfers race for the same stock', async () => {
      const tenant = await createTenant('recrace');
      await stockIn(tenant, 10, InventoryLocation.GODOWN);

      const [a, b] = await Promise.all([transfer(tenant, 7), transfer(tenant, 7)]);

      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect(await transfersCollection().countDocuments({})).toBe(1);
    });

    it('lists records newest first, filters by variant, and reads one', async () => {
      const tenant = await createTenant('reclist');
      await stockIn(tenant, 20, InventoryLocation.GODOWN);
      await transfer(tenant, 1);
      await transfer(tenant, 2);

      // STAFF cannot transfer, but may read the history it summarises.
      const list = await authed(
        'get',
        `${ROUTES.transfers}?variant=${tenant.variantId}`,
        tenant.staff,
        tenant.companyId,
      );
      expect(list.status).toBe(200);
      const rows = items(successData(list.body));
      expect(rows.map((row) => row['totalQuantity'])).toEqual([2, 1]);

      const other = await authed(
        'get',
        `${ROUTES.transfers}?variant=${new Types.ObjectId().toHexString()}`,
        tenant.staff,
        tenant.companyId,
      );
      expect(items(successData(other.body))).toHaveLength(0);

      const first = rows[0];
      if (first === undefined) throw new Error('no transfer listed');
      const one = await authed(
        'get',
        `${ROUTES.transfers}/${str(first, 'id')}`,
        tenant.staff,
        tenant.companyId,
      );
      expect(one.status).toBe(200);
      expect(asRecord(successData(one.body))['transferNumber']).toBe(first['transferNumber']);
    });

    /* ------------------------------ Batches ------------------------------ */

    /** A second variant on the tenant's product, stocked at the godown. */
    async function secondVariant(tenant: Tenant, godownQuantity: number): Promise<string> {
      const product = await authed('get', `${ROUTES.inventory}?limit=1`, tenant.admin, tenant.companyId);
      const productId = str(asRecord(items(successData(product.body))[0]?.['product']), 'productId');
      const added = await authed(
        'post',
        `${ROUTES.products}/${productId}/variants`,
        tenant.admin,
        tenant.companyId,
      ).send({ size: '10', color: 'Black' });
      expect(added.status).toBe(201);
      const variants = asRecord(successData(added.body))['variants'] as Record<string, unknown>[];
      const id = str(variants.find((variant) => variant['size'] === '10') ?? {}, 'id');
      await authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
        variant: id,
        location: InventoryLocation.GODOWN,
        quantity: godownQuantity,
        idempotencyKey: newKey('in2'),
      });
      return id;
    }

    function batch(tenant: Tenant, lines: { variant: string; quantity: number }[], extra = {}) {
      return authed('post', `${ROUTES.transfers}/batch`, tenant.manager, tenant.companyId).send({
        fromLocation: InventoryLocation.GODOWN,
        toLocation: InventoryLocation.SHOP,
        lines,
        idempotencyKey: newKey('batch'),
        ...extra,
      });
    }

    it('moves several variants as ONE numbered transfer', async () => {
      const tenant = await createTenant('batch');
      await stockIn(tenant, 10, InventoryLocation.GODOWN);
      const other = await secondVariant(tenant, 8);

      const response = await batch(tenant, [
        { variant: tenant.variantId, quantity: 4 },
        { variant: other, quantity: 3 },
      ]);
      expect(response.status).toBe(200);

      const record = transferOf(response.body);
      expect(record['transferNumber']).toBe(`TR-${String(year)}-000001`);
      expect(record['totalQuantity']).toBe(7);
      expect((record['lines'] as unknown[]).length).toBe(2);

      // Two legs per line, each line under its own key, all pointing at the record.
      const result = asMutation(successData(response.body));
      expect(result.movements.map((movement) => movement.type)).toEqual([
        MovementType.TRANSFER_OUT,
        MovementType.TRANSFER_IN,
        MovementType.TRANSFER_OUT,
        MovementType.TRANSFER_IN,
      ]);
      const keys = result.movements.map((movement) => movement.idempotencyKey);
      expect(keys[0]).toBe(keys[1]);
      expect(keys[2]).toBe(keys[3]);
      expect(keys[0]).not.toBe(keys[2]);
      expect(keys[0]?.startsWith('trf_')).toBe(true);

      // Per line, source then destination.
      expect(result.inventory.map((position) => [position.location, position.quantity])).toEqual([
        [InventoryLocation.GODOWN, 6],
        [InventoryLocation.SHOP, 4],
        [InventoryLocation.GODOWN, 5],
        [InventoryLocation.SHOP, 3],
      ]);
    });

    it('moves nothing when any line is short, and says which line', async () => {
      const tenant = await createTenant('batchshort');
      await stockIn(tenant, 10, InventoryLocation.GODOWN);
      const other = await secondVariant(tenant, 2);

      const response = await batch(tenant, [
        { variant: tenant.variantId, quantity: 4 },
        { variant: other, quantity: 5 },
      ]);
      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.INSUFFICIENT_STOCK);
      const constraints = errorConstraints(response.body, 'quantity');
      expect(constraints).toEqual(
        expect.arrayContaining(['requested 5', 'available 2', 'line 1', `variant ${other}`]),
      );

      expect((await positionAt(tenant, InventoryLocation.GODOWN))?.quantity).toBe(10);
      expect(await transfersCollection().countDocuments({})).toBe(0);
      expect(
        await movementModel.countDocuments({
          type: { $in: [MovementType.TRANSFER_OUT, MovementType.TRANSFER_IN] },
        }),
      ).toBe(0);
    });

    it('names the line of a short ONE-line batch, but not of a single transfer', async () => {
      const tenant = await createTenant('batchone');
      await stockIn(tenant, 3, InventoryLocation.GODOWN);

      // The batch endpoint promises the line for every shortfall, however
      // many lines the batch happens to hold.
      const short = await batch(tenant, [{ variant: tenant.variantId, quantity: 5 }]);
      expect(short.status).toBe(409);
      expect(errorCode(short.body)).toBe(ErrorCode.INSUFFICIENT_STOCK);
      expect(errorConstraints(short.body, 'quantity')).toEqual(
        expect.arrayContaining([
          'requested 5',
          'available 3',
          'line 0',
          `variant ${tenant.variantId}`,
        ]),
      );

      // `POST /inventory/transfers` keeps exactly the constraints it always had.
      const single = await transfer(tenant, 5);
      expect(single.status).toBe(409);
      expect(errorCode(single.body)).toBe(ErrorCode.INSUFFICIENT_STOCK);
      expect(errorConstraints(single.body, 'quantity')).toEqual([
        'requested 5',
        'available 3',
        `location ${InventoryLocation.GODOWN}`,
      ]);
    });

    it('refuses the same variant on two lines', async () => {
      const tenant = await createTenant('batchdup');
      await stockIn(tenant, 10, InventoryLocation.GODOWN);

      const response = await batch(tenant, [
        { variant: tenant.variantId, quantity: 1 },
        { variant: tenant.variantId, quantity: 2 },
      ]);
      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
      expect(await transfersCollection().countDocuments({})).toBe(0);
    });

    it('refuses the same variant on two lines spelled in different letter case', async () => {
      const tenant = await createTenant('batchcase');
      await stockIn(tenant, 10, InventoryLocation.GODOWN);

      // An ObjectId's hex is case-insensitive: both spellings name one variant.
      const upper = tenant.variantId.toUpperCase();
      expect(upper).not.toBe(tenant.variantId);

      const response = await batch(tenant, [
        { variant: tenant.variantId, quantity: 1 },
        { variant: upper, quantity: 2 },
      ]);
      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
      expect(errorConstraints(response.body, 'lines')).toEqual([
        `variant ${tenant.variantId} appears more than once`,
      ]);
      expect(await transfersCollection().countDocuments({})).toBe(0);
      expect((await positionAt(tenant, InventoryLocation.GODOWN))?.quantity).toBe(10);
    });

    it('refuses an empty batch and a same-location batch', async () => {
      const tenant = await createTenant('batchbad');
      await stockIn(tenant, 10, InventoryLocation.GODOWN);

      expect((await batch(tenant, [])).status).toBe(400);
      const same = await batch(tenant, [{ variant: tenant.variantId, quantity: 1 }], {
        toLocation: InventoryLocation.GODOWN,
      });
      expect(same.status).toBe(400);
      expect(errorCode(same.body)).toBe(ErrorCode.SAME_LOCATION_TRANSFER);
    });

    it('replays a retried batch, and refuses its key with different lines', async () => {
      const tenant = await createTenant('batchreplay');
      await stockIn(tenant, 10, InventoryLocation.GODOWN);
      const other = await secondVariant(tenant, 10);
      const key = newKey('batchreplay');
      const lines = [
        { variant: tenant.variantId, quantity: 2 },
        { variant: other, quantity: 2 },
      ];

      const first = await batch(tenant, lines, { idempotencyKey: key });
      const second = await batch(tenant, lines, { idempotencyKey: key });
      expect(asMutation(successData(second.body)).replayed).toBe(true);
      expect(transferOf(second.body)['id']).toBe(transferOf(first.body)['id']);
      expect(asMutation(successData(second.body)).movements).toHaveLength(4);
      expect((await positionAt(tenant, InventoryLocation.GODOWN))?.quantity).toBe(8);

      const changed = await batch(tenant, [{ variant: other, quantity: 9 }], { idempotencyKey: key });
      expect(changed.status).toBe(409);
      expect(errorCode(changed.body)).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);
      expect(await transfersCollection().countDocuments({})).toBe(1);
    });

    it('refuses a key spent on a multi-line batch for a stock-out or an adjustment', async () => {
      const tenant = await createTenant('batchreuse');
      await stockIn(tenant, 10, InventoryLocation.GODOWN);
      const other = await secondVariant(tenant, 10);
      const key = newKey('batchreuse');

      const spent = await batch(
        tenant,
        [
          { variant: tenant.variantId, quantity: 2 },
          { variant: other, quantity: 2 },
        ],
        { idempotencyKey: key },
      );
      expect(spent.status).toBe(200);

      // The legs carry derived `trf_` keys, so only the record holds this one.
      const stockOut = await authed('post', ROUTES.stockOut, tenant.manager, tenant.companyId).send(
        {
          variant: tenant.variantId,
          location: InventoryLocation.SHOP,
          quantity: 1,
          idempotencyKey: key,
        },
      );
      expect(stockOut.status).toBe(409);
      expect(errorCode(stockOut.body)).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);

      const adjustment = await authed(
        'post',
        ROUTES.adjustments,
        tenant.manager,
        tenant.companyId,
      ).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        physicalQuantity: 0,
        reason: 'Recount',
        idempotencyKey: key,
      });
      expect(adjustment.status).toBe(409);
      expect(errorCode(adjustment.body)).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);

      // Nothing moved after the batch, and nothing was written under the key.
      expect((await positionAt(tenant, InventoryLocation.SHOP))?.quantity).toBe(2);
      expect((await positionAt(tenant, InventoryLocation.GODOWN))?.quantity).toBe(8);
      expect(await movementModel.countDocuments({ idempotencyKey: key })).toBe(0);
    });

    it('refuses a client key in the reserved trf_ namespace', async () => {
      const tenant = await createTenant('batchkey');
      await stockIn(tenant, 10, InventoryLocation.GODOWN);

      const response = await batch(tenant, [{ variant: tenant.variantId, quantity: 1 }], {
        idempotencyKey: 'trf_000000000000000000000000_0',
      });
      expect(response.status).toBe(400);
    });

    it('takes a null reason as no reason, and publishes none', async () => {
      const tenant = await createTenant('batchnull');
      await stockIn(tenant, 10, InventoryLocation.GODOWN);

      const response = await batch(tenant, [{ variant: tenant.variantId, quantity: 1 }], {
        reason: null,
      });
      expect(response.status).toBe(200);

      // Absent, not null: on the wire `reason` is a string or nothing.
      expect(transferOf(response.body)).not.toHaveProperty('reason');
      for (const movement of asMutation(successData(response.body)).movements) {
        expect(movement).not.toHaveProperty('reason');
      }
      expect(await transfersCollection().findOne({})).not.toHaveProperty('reason');
    });

    it('refuses STAFF', async () => {
      const tenant = await createTenant('batchstaff');
      await stockIn(tenant, 10, InventoryLocation.GODOWN);

      const response = await authed(
        'post',
        `${ROUTES.transfers}/batch`,
        tenant.staff,
        tenant.companyId,
      ).send({
        fromLocation: InventoryLocation.GODOWN,
        toLocation: InventoryLocation.SHOP,
        lines: [{ variant: tenant.variantId, quantity: 1 }],
        idempotencyKey: newKey('batchstaff'),
      });
      expect(response.status).toBe(403);
    });

    it('lists a batch under each of its variants', async () => {
      const tenant = await createTenant('batchlist');
      await stockIn(tenant, 10, InventoryLocation.GODOWN);
      const other = await secondVariant(tenant, 10);
      await batch(tenant, [
        { variant: tenant.variantId, quantity: 1 },
        { variant: other, quantity: 1 },
      ]);

      for (const variant of [tenant.variantId, other]) {
        const list = await authed(
          'get',
          `${ROUTES.transfers}?variant=${variant}`,
          tenant.staff,
          tenant.companyId,
        );
        expect(items(successData(list.body))).toHaveLength(1);
      }
    });

    it('does not show one company the transfers of another', async () => {
      const owner = await createTenant('recown');
      const other = await createTenant('recother');
      await stockIn(owner, 5, InventoryLocation.GODOWN);
      const id = str(transferOf((await transfer(owner, 1)).body), 'id');

      const response = await authed(
        'get',
        `${ROUTES.transfers}/${id}`,
        other.admin,
        other.companyId,
      );
      expect(response.status).toBe(404);

      const list = await authed('get', ROUTES.transfers, other.admin, other.companyId);
      expect(items(successData(list.body))).toHaveLength(0);
    });
  });

  /* ======================================================================== */
  /* Adjustments                                                              */
  /* ======================================================================== */

  /* ======================================================================== */
  /* Opening stock                                                            */
  /* ======================================================================== */

  describe('opening stock', () => {
    interface OpeningLine {
      variant: string;
      location: InventoryLocation;
      quantity: number;
    }

    /** Another size on the tenant's product, with no stock anywhere yet. */
    async function addSize(tenant: Tenant, size: string): Promise<string> {
      const list = await authed(
        'get',
        `${ROUTES.products}?limit=1`,
        tenant.admin,
        tenant.companyId,
      );
      const productId = str(items(successData(list.body))[0] ?? {}, 'id');
      const added = await authed(
        'post',
        `${ROUTES.products}/${productId}/variants`,
        tenant.admin,
        tenant.companyId,
      ).send({ size, color: 'Black' });
      expect(added.status).toBe(201);
      const variants = asRecord(successData(added.body))['variants'] as Record<string, unknown>[];
      return str(variants.find((variant) => variant['size'] === size) ?? {}, 'id');
    }

    function opening(
      tenant: Tenant,
      lines: OpeningLine[],
      extra: Record<string, unknown> = {},
      actor: Actor = tenant.manager,
    ) {
      return authed('post', ROUTES.openingStock, actor, tenant.companyId).send({
        lines,
        idempotencyKey: newKey('open'),
        ...extra,
      });
    }

    it('enters several positions at once, as counts rather than purchases', async () => {
      const tenant = await createTenant('open');
      const ten = await addSize(tenant, '10');

      const response = await opening(
        tenant,
        [
          { variant: tenant.variantId, location: InventoryLocation.SHOP, quantity: 4 },
          { variant: tenant.variantId, location: InventoryLocation.GODOWN, quantity: 12 },
          { variant: ten, location: InventoryLocation.GODOWN, quantity: 20 },
        ],
        { note: 'Counted 3 Dec' },
      );
      expect(response.status).toBe(200);

      const result = asMutation(successData(response.body));
      expect(result.replayed).toBe(false);
      // Per line, in the order sent.
      expect(result.inventory.map((position) => [position.location, position.quantity])).toEqual([
        [InventoryLocation.SHOP, 4],
        [InventoryLocation.GODOWN, 12],
        [InventoryLocation.GODOWN, 20],
      ]);
      expect(result.movements.map((movement) => [movement.type, movement.quantity])).toEqual([
        [MovementType.ADJUSTMENT, 4],
        [MovementType.ADJUSTMENT, 12],
        [MovementType.ADJUSTMENT, 20],
      ]);

      const stored = await movementModel.find({ type: MovementType.ADJUSTMENT }).exec();
      expect(stored).toHaveLength(3);
      for (const movement of stored) {
        expect(movement.inventoryBefore).toBe(0);
        expect(movement.reason).toBe('Opening stock: Counted 3 Dec');
      }
      // A count, not a delivery: nothing here looks like buying.
      expect(await movementModel.countDocuments({ type: MovementType.PURCHASE })).toBe(0);
    });

    it('refuses a position that already has history, and enters nothing', async () => {
      const tenant = await createTenant('openexists');
      await stockIn(tenant, 5, InventoryLocation.SHOP);
      const ten = await addSize(tenant, '10');

      const response = await opening(tenant, [
        { variant: ten, location: InventoryLocation.GODOWN, quantity: 8 },
        { variant: tenant.variantId, location: InventoryLocation.SHOP, quantity: 3 },
      ]);
      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.INVENTORY_CONFLICT);
      expect(errorConstraints(response.body, 'lines')).toEqual(
        expect.arrayContaining(['line 1', `location ${InventoryLocation.SHOP}`, 'current 5']),
      );

      // All or nothing: the first, valid line did not land either.
      expect(await inventoryModel.countDocuments({ variant: ten })).toBe(0);
      expect((await positionAt(tenant, InventoryLocation.SHOP))?.quantity).toBe(5);
      expect(await movementModel.countDocuments({ type: MovementType.ADJUSTMENT })).toBe(0);
    });

    it('refuses one item twice at one location, however its id is spelled', async () => {
      const tenant = await createTenant('opendup');

      const response = await opening(tenant, [
        { variant: tenant.variantId, location: InventoryLocation.SHOP, quantity: 1 },
        { variant: tenant.variantId.toUpperCase(), location: InventoryLocation.SHOP, quantity: 2 },
      ]);
      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
      expect(await inventoryModel.countDocuments({})).toBe(0);
    });

    it('replays a retried request, and keeps its key spent for anything else', async () => {
      const tenant = await createTenant('openreplay');
      const key = newKey('openkey');
      const lines: OpeningLine[] = [
        { variant: tenant.variantId, location: InventoryLocation.SHOP, quantity: 6 },
        { variant: tenant.variantId, location: InventoryLocation.GODOWN, quantity: 9 },
      ];

      const first = await opening(tenant, lines, { idempotencyKey: key });
      expect(first.status).toBe(200);
      const keys = asMutation(successData(first.body)).movements.map(
        (movement) => movement.idempotencyKey,
      );
      // The first line keeps the client's key; the rest are derived from it.
      expect(keys[0]).toBe(key);
      expect(keys[1]?.startsWith('opn_')).toBe(true);

      const again = await opening(tenant, lines, { idempotencyKey: key });
      expect(again.status).toBe(200);
      const replay = asMutation(successData(again.body));
      expect(replay.replayed).toBe(true);
      expect(replay.movements.map((movement) => movement.idempotencyKey)).toEqual(keys);
      expect(replay.inventory.map((position) => position.quantity)).toEqual([6, 9]);
      expect(await movementModel.countDocuments({ type: MovementType.ADJUSTMENT })).toBe(2);

      const changed = await opening(tenant, [{ ...lines[0]!, quantity: 7 }], {
        idempotencyKey: key,
      });
      expect(changed.status).toBe(409);
      expect(errorCode(changed.body)).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);

      const stockInUnderKey = await authed(
        'post',
        ROUTES.stockIn,
        tenant.admin,
        tenant.companyId,
      ).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 1,
        idempotencyKey: key,
      });
      expect(stockInUnderKey.status).toBe(409);
      expect(errorCode(stockInUnderKey.body)).toBe(ErrorCode.IDEMPOTENCY_KEY_REUSED);
    });

    it('refuses a client key in the reserved opn_ namespace', async () => {
      const tenant = await createTenant('openns');

      const response = await opening(
        tenant,
        [{ variant: tenant.variantId, location: InventoryLocation.SHOP, quantity: 1 }],
        { idempotencyKey: 'opn_0000000000000000000000000000000000000000_1' },
      );
      expect(response.status).toBe(400);
    });

    it('refuses an empty request and a zero quantity', async () => {
      const tenant = await createTenant('openempty');

      expect((await opening(tenant, [])).status).toBe(400);
      const zero = await opening(tenant, [
        { variant: tenant.variantId, location: InventoryLocation.SHOP, quantity: 0 },
      ]);
      expect(zero.status).toBe(400);
      expect(await inventoryModel.countDocuments({})).toBe(0);
    });

    it('refuses STAFF, who may not set a count', async () => {
      const tenant = await createTenant('openstaff');

      const response = await opening(
        tenant,
        [{ variant: tenant.variantId, location: InventoryLocation.SHOP, quantity: 2 }],
        {},
        tenant.staff,
      );
      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
      expect(await inventoryModel.countDocuments({})).toBe(0);
    });
  });

  describe('adjustments', () => {
    it('sets the counted quantity and records the signed delta', async () => {
      const tenant = await createTenant('count');
      await stockIn(tenant, 24, InventoryLocation.SHOP);

      const response = await authed(
        'post',
        ROUTES.adjustments,
        tenant.manager,
        tenant.companyId,
      ).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        physicalQuantity: 22,
        reason: 'Cycle count',
        idempotencyKey: newKey('adj'),
      });
      expect(response.status).toBe(200);

      const shop = await positionAt(tenant, InventoryLocation.SHOP);
      expect(shop?.quantity).toBe(22);

      const movement = await movementModel.findOne({ type: MovementType.ADJUSTMENT }).exec();
      // Signed, and only for an adjustment — the direction IS the information.
      expect(movement?.quantity).toBe(-2);
      expect(movement?.inventoryBefore).toBe(24);
      expect(movement?.inventoryAfter).toBe(22);
    });

    it('records a count that matched, rather than dropping it', async () => {
      // "Counted, and it was right" is evidence the shelf was checked. Dropping
      // it would make a verified shelf indistinguishable from an ignored one.
      const tenant = await createTenant('match');
      await stockIn(tenant, 24, InventoryLocation.SHOP);

      const response = await authed(
        'post',
        ROUTES.adjustments,
        tenant.manager,
        tenant.companyId,
      ).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        physicalQuantity: 24,
        reason: 'Cycle count',
        idempotencyKey: newKey('adj'),
      });
      expect(response.status).toBe(200);

      const movement = await movementModel.findOne({ type: MovementType.ADJUSTMENT }).exec();
      expect(movement?.quantity).toBe(0);
    });

    it('refuses a count taken against a figure that has since changed', async () => {
      const tenant = await createTenant('stale');
      await stockIn(tenant, 24, InventoryLocation.SHOP);

      // Somebody sells four while the count is being written down.
      await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 4,
        idempotencyKey: newKey('sale'),
      });

      const response = await authed(
        'post',
        ROUTES.adjustments,
        tenant.manager,
        tenant.companyId,
      ).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        physicalQuantity: 22,
        // The figure the screen was showing when the count started.
        expectedQuantity: 24,
        reason: 'Cycle count',
        idempotencyKey: newKey('adj'),
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.INVENTORY_CONFLICT);

      /*
       * ALL THREE FIGURES TRAVEL WITH THE REFUSAL (Phase 13).
       *
       * "The stock changed" alone sends somebody back to a list to find out
       * what it changed to, while the number they physically counted is still
       * perfectly good. With these, the client can show the conflict as a
       * review and the person decides in place.
       */
      const constraints = errorConstraints(response.body, 'physicalQuantity');
      expect(constraints).toContain('expected 24');
      expect(constraints).toContain('current 20');
      expect(constraints).toContain('counted 22');
      expect(constraints).toContain('location SHOP');

      // And nothing was applied.
      const shop = await positionAt(tenant, InventoryLocation.SHOP);
      expect(shop?.quantity).toBe(20);
      expect(await movementModel.countDocuments({ type: MovementType.ADJUSTMENT })).toBe(0);
    });

    it('applies a count with no expectation, since none was claimed', async () => {
      const tenant = await createTenant('noexpect');
      await stockIn(tenant, 24, InventoryLocation.SHOP);

      const response = await authed(
        'post',
        ROUTES.adjustments,
        tenant.manager,
        tenant.companyId,
      ).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        physicalQuantity: 22,
        reason: 'Cycle count',
        idempotencyKey: newKey('adj'),
      });
      expect(response.status).toBe(200);
    });

    it('refuses STAFF, who may not overwrite a recorded count', async () => {
      const tenant = await createTenant('staffadj');
      await stockIn(tenant, 24, InventoryLocation.SHOP);

      const response = await authed(
        'post',
        ROUTES.adjustments,
        tenant.staff,
        tenant.companyId,
      ).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        physicalQuantity: 22,
        reason: 'Cycle count',
        idempotencyKey: newKey('adj'),
      });
      expect(response.status).toBe(403);
    });
  });

  /* ======================================================================== */
  /* Mixed concurrency                                                        */
  /* ======================================================================== */

  describe('concurrent operations against one position', () => {
    it('keeps two stock-outs from over-issuing', async () => {
      const tenant = await createTenant('twoout');
      await stockIn(tenant, 10, InventoryLocation.SHOP);

      const fire = (quantity: number) =>
        authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
          variant: tenant.variantId,
          location: InventoryLocation.SHOP,
          quantity,
          idempotencyKey: newKey('out'),
        });

      const [a, b] = await Promise.all([fire(7), fire(7)]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);

      const shop = await positionAt(tenant, InventoryLocation.SHOP);
      expect(shop?.quantity).toBe(3);
    });

    it('adds both of two concurrent stock-ins', async () => {
      // The increase path has no `$gte` guard because it needs none — both must
      // land, and the total must be exact rather than "one of them won".
      const tenant = await createTenant('twoin');
      await stockIn(tenant, 5, InventoryLocation.SHOP);

      const fire = (quantity: number) =>
        authed('post', ROUTES.stockIn, tenant.admin, tenant.companyId).send({
          variant: tenant.variantId,
          location: InventoryLocation.SHOP,
          quantity,
          idempotencyKey: newKey('in'),
        });

      const [a, b] = await Promise.all([fire(3), fire(4)]);
      expect(a.status).toBe(200);
      expect(b.status).toBe(200);

      const shop = await positionAt(tenant, InventoryLocation.SHOP);
      expect(shop?.quantity).toBe(12);
    });

    it('keeps a stock-out and an adjustment from disagreeing about the result', async () => {
      const tenant = await createTenant('mixed');
      await stockIn(tenant, 20, InventoryLocation.SHOP);

      const [out, adjust] = await Promise.all([
        authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
          variant: tenant.variantId,
          location: InventoryLocation.SHOP,
          quantity: 5,
          idempotencyKey: newKey('out'),
        }),
        authed('post', ROUTES.adjustments, tenant.manager, tenant.companyId).send({
          variant: tenant.variantId,
          location: InventoryLocation.SHOP,
          physicalQuantity: 12,
          reason: 'Cycle count',
          idempotencyKey: newKey('adj'),
        }),
      ]);

      expect(out.status).toBe(200);
      expect(adjust.status).toBe(200);

      /*
       * Both succeed and the ORDER decides the answer, which is correct: an
       * adjustment says "it is 12 now" and a stock-out says "five fewer than
       * whatever it was". Whichever committed last is what the shelf says.
       *
       * What must NOT happen is a quantity that no ordering could produce, and
       * the ledger is what proves it did not.
       */
      const shop = await positionAt(tenant, InventoryLocation.SHOP);
      expect([7, 12]).toContain(shop?.quantity);

      const last = await movementModel.findOne({}).sort({ createdAt: -1, _id: -1 }).exec();
      expect(last?.inventoryAfter).toBe(shop?.quantity);
    });

    it('keeps a transfer and a stock-out from over-issuing together', async () => {
      const tenant = await createTenant('xferout');
      await stockIn(tenant, 10, InventoryLocation.SHOP);

      const [transfer, out] = await Promise.all([
        authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
          variant: tenant.variantId,
          fromLocation: InventoryLocation.SHOP,
          toLocation: InventoryLocation.GODOWN,
          quantity: 6,
          idempotencyKey: newKey('xfer'),
        }),
        authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
          variant: tenant.variantId,
          location: InventoryLocation.SHOP,
          quantity: 6,
          idempotencyKey: newKey('out'),
        }),
      ]);

      // 6 + 6 > 10, so exactly one may take from the Shop.
      expect([transfer.status, out.status].sort()).toEqual([200, 409]);

      const shop = await positionAt(tenant, InventoryLocation.SHOP);
      expect(shop?.quantity).toBe(4);
    });
  });

  /* ======================================================================== */
  /* Ledger reconciliation                                                    */
  /* ======================================================================== */

  describe('ledger reconciliation', () => {
    it('leaves every position explainable by its own movements', async () => {
      /*
       * THE INVARIANT THE WHOLE ENGINE EXISTS FOR: a quantity can never change
       * without a movement that explains it. Replaying the ledger for a
       * position must land on the stored quantity exactly.
       */
      const tenant = await createTenant('reconcile');
      await stockIn(tenant, 20, InventoryLocation.SHOP);

      await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 3,
        idempotencyKey: newKey('out'),
      });
      await authed('post', ROUTES.returns, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 2,
        idempotencyKey: newKey('ret'),
      });
      await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 4,
        idempotencyKey: newKey('xfer'),
      });
      await authed('post', ROUTES.adjustments, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        physicalQuantity: 14,
        reason: 'Cycle count',
        idempotencyKey: newKey('adj'),
      });

      for (const location of [InventoryLocation.SHOP, InventoryLocation.GODOWN]) {
        const position = await positionAt(tenant, location);
        if (position === null) continue;

        const movements = await movementModel
          .find({ company: position.company, variant: position.variant, location })
          .sort({ createdAt: 1, _id: 1 })
          .exec();

        expect(movements.length).toBeGreaterThan(0);

        // Each entry's `inventoryBefore` must be the previous entry's after —
        // an unbroken chain from zero to the stored quantity.
        let running = 0;
        for (const movement of movements) {
          expect(movement.inventoryBefore).toBe(running);
          running = movement.inventoryAfter;
        }
        expect(running).toBe(position.quantity);
      }
    });
  });

  /* ======================================================================== */
  /* Position-scoped movement history (Phase 13)                              */
  /* ======================================================================== */

  describe('GET /inventory/:id/movements', () => {
    async function seed(tenant: Tenant): Promise<string> {
      const created = await stockIn(tenant, 20, InventoryLocation.SHOP);
      await stockIn(tenant, 5, InventoryLocation.GODOWN);

      for (let index = 0; index < 3; index += 1) {
        await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
          variant: tenant.variantId,
          location: InventoryLocation.SHOP,
          quantity: 1,
          idempotencyKey: newKey('out'),
        });
      }

      const shop = created.inventory.find((entry) => entry.location === InventoryLocation.SHOP);
      if (shop === undefined) throw new Error('no shop position');
      return shop.id;
    }

    it('returns only that position history, newest first', async () => {
      const tenant = await createTenant('poshist');
      const inventoryId = await seed(tenant);

      const response = await authed(
        'get',
        `${ROUTES.inventory}/${inventoryId}/movements`,
        tenant.admin,
        tenant.companyId,
      );
      expect(response.status).toBe(200);

      const rows = items(successData(response.body));
      // One stock-in plus three stock-outs. The Godown stock-in is not here.
      expect(rows).toHaveLength(4);
      for (const row of rows) {
        expect(str(row, 'location')).toBe(InventoryLocation.SHOP);
      }

      const times = rows.map((row) => Date.parse(str(row, 'createdAt')));
      expect([...times].sort((a, b) => b - a)).toEqual(times);
    });

    it('paginates rather than returning the whole ledger', async () => {
      const tenant = await createTenant('pospage');
      const inventoryId = await seed(tenant);

      const response = await authed(
        'get',
        `${ROUTES.inventory}/${inventoryId}/movements?page=1&limit=2`,
        tenant.admin,
        tenant.companyId,
      );
      expect(response.status).toBe(200);
      expect(items(successData(response.body))).toHaveLength(2);

      const meta = asRecord(asRecord(successData(response.body))['meta']);
      expect(num(meta, 'total')).toBe(4);
      expect(meta['hasMore']).toBe(true);
    });

    it('filters by movement type', async () => {
      const tenant = await createTenant('postype');
      const inventoryId = await seed(tenant);

      const response = await authed(
        'get',
        `${ROUTES.inventory}/${inventoryId}/movements?type=${MovementType.SALE}`,
        tenant.admin,
        tenant.companyId,
      );
      expect(items(successData(response.body))).toHaveLength(3);
    });

    it('cannot be widened to another position by a query parameter', async () => {
      // The variant and location come from the id in the URL, not the query.
      // A `variant=` that pointed elsewhere must be ignored, not honoured.
      const tenant = await createTenant('poswiden');
      const inventoryId = await seed(tenant);

      const response = await authed(
        'get',
        `${ROUTES.inventory}/${inventoryId}/movements?location=${InventoryLocation.GODOWN}`,
        tenant.admin,
        tenant.companyId,
      );
      expect(response.status).toBe(200);

      const rows = items(successData(response.body));
      expect(rows).toHaveLength(4);
      for (const row of rows) {
        expect(str(row, 'location')).toBe(InventoryLocation.SHOP);
      }
    });

    it('names the actor on each entry', async () => {
      const tenant = await createTenant('posactor');
      const inventoryId = await seed(tenant);

      const response = await authed(
        'get',
        `${ROUTES.inventory}/${inventoryId}/movements`,
        tenant.admin,
        tenant.companyId,
      );

      const [row] = items(successData(response.body));
      expect(row).toBeDefined();
      const actor = asRecord(row?.['performedBy']);
      expect(str(actor, 'name')).toContain('Ops');
    });

    it('never publishes the internal request fingerprint', async () => {
      const tenant = await createTenant('posfp');
      const inventoryId = await seed(tenant);

      const response = await authed(
        'get',
        `${ROUTES.inventory}/${inventoryId}/movements`,
        tenant.admin,
        tenant.companyId,
      );
      expect(JSON.stringify(response.body)).not.toContain('requestFingerprint');
    });

    it('requires inventory:history, not merely inventory:read', async () => {
      const tenant = await createTenant('posperm');
      const inventoryId = await seed(tenant);

      // STAFF holds `inventory:history` in the matrix, so this is allowed —
      // asserted so a future narrowing of the matrix is a visible failure here.
      const staff = await authed(
        'get',
        `${ROUTES.inventory}/${inventoryId}/movements`,
        tenant.staff,
        tenant.companyId,
      );
      expect(staff.status).toBe(200);
    });

    it('404s for a position in another company', async () => {
      const a = await createTenant('iso-a');
      const b = await createTenant('iso-b');
      const foreignId = await seed(b);

      const response = await authed(
        'get',
        `${ROUTES.inventory}/${foreignId}/movements`,
        a.admin,
        a.companyId,
      );
      expect(response.status).toBe(404);
    });

    it('404s for a malformed id rather than leaking a cast error', async () => {
      const tenant = await createTenant('posbad');

      const response = await authed(
        'get',
        `${ROUTES.inventory}/not-an-id/movements`,
        tenant.admin,
        tenant.companyId,
      );
      expect(response.status).toBe(404);
    });
  });

  /* ======================================================================== */
  /* Query safety                                                             */
  /* ======================================================================== */

  describe('query parameter safety', () => {
    /*
     * MongoDB operators must never reach a filter. The global validation pipe
     * types every query parameter — enums, object ids, ISO dates — so an
     * operator object arrives as a string that matches nothing, or is refused
     * outright. Either is correct; silently querying with it is not.
     */
    const INJECTIONS = [
      'location[$ne]=SHOP',
      'type[$ne]=SALE',
      'variant[$ne]=x',
      'sort[$gt]=',
      'stockState[$ne]=out',
      'search[$regex]=.*',
      'location[$in][]=SHOP&location[$in][]=GODOWN',
    ];

    it.each(INJECTIONS)('refuses or neutralises %s on the inventory list', async (injection) => {
      const tenant = await createTenant('inject');
      await stockIn(tenant, 10, InventoryLocation.SHOP);

      const response = await authed(
        'get',
        `${ROUTES.inventory}?${injection}`,
        tenant.admin,
        tenant.companyId,
      );

      if (response.status === 200) {
        // Neutralised: an operator object is not a valid enum or id, so it
        // either matched nothing or was dropped. What it must NOT do is act as
        // an operator — which would show rows the filter excluded.
        expect(Array.isArray(asRecord(successData(response.body))['items'])).toBe(true);
      } else {
        expect(response.status).toBe(400);
      }
    });

    it.each(INJECTIONS)('refuses or neutralises %s on the movement feed', async (injection) => {
      const tenant = await createTenant('injectmv');
      await stockIn(tenant, 10, InventoryLocation.SHOP);

      const response = await authed(
        'get',
        `${ROUTES.movements}?${injection}`,
        tenant.admin,
        tenant.companyId,
      );

      expect([200, 400]).toContain(response.status);
    });

    it('refuses a sort field that is not in the allowlist', async () => {
      const tenant = await createTenant('sort');

      for (const sort of ['createdAt', '{"quantity":-1}', 'company', '$natural']) {
        const response = await authed(
          'get',
          `${ROUTES.inventory}?sort=${encodeURIComponent(sort)}`,
          tenant.admin,
          tenant.companyId,
        );
        // The DTO's enum is the allowlist. Anything outside it is a 400, never
        // a field name handed to MongoDB.
        expect(response.status).toBe(400);
      }
    });

    it('refuses an inverted date range instead of returning an empty page', async () => {
      // An empty result would read as "nothing happened" rather than "you asked
      // for a window that runs backwards".
      const tenant = await createTenant('range');

      const response = await authed(
        'get',
        `${ROUTES.movements}?from=2026-08-30T00:00:00.000Z&to=2026-08-01T00:00:00.000Z`,
        tenant.admin,
        tenant.companyId,
      );
      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });
  });

  /* ======================================================================== */
  /* Query plans                                                              */
  /* ======================================================================== */

  describe('every paginated query is served by an index', () => {
    /*
     * ============ WHY THIS IS A TEST AND NOT A CODE REVIEW ============
     * Phase 13's performance check found that EVERY list in this module was
     * doing a blocking in-memory sort of the whole matching set on every page.
     * The indexes existed and the filters used them; what defeated them was the
     * `_id` tiebreaker in the sort, which no index carried.
     *
     * Nothing failed. The queries returned correct answers, and at development
     * scale they returned them quickly. On 20,000 movements it was 20,006 keys
     * and 92ms per page, growing linearly — and a blocking sort is capped at
     * 32MB, so a large enough company would eventually see these queries fail
     * outright rather than merely get slow.
     *
     * That is invisible to every other kind of test. This one reads the plan.
     * ==================================================================
     */
    interface Stage {
      stage: string;
      inputStage?: Stage;
      /*
       * A plan is not always a single chain. An `$in` that MongoDB explodes
       * into one scan per value produces a SORT_MERGE with a BRANCH PER VALUE,
       * and a version of this walker that only followed `inputStage` would stop
       * at the merge and report a clean plan for a subtree it never looked at.
       */
      inputStages?: Stage[];
    }

    function stages(stage: Stage): string[] {
      const children = stage.inputStages ?? (stage.inputStage === undefined ? [] : [stage.inputStage]);
      return [stage.stage, ...children.flatMap(stages)];
    }

    /** The page size these assertions are written against. */
    const PAGE_SIZE = 20;

    /**
     * Rows per seeded company.
     *
     * Large enough that a blocking sort is unmistakable — it reads every match,
     * so the key count separates from the page size by two orders of magnitude
     * — and small enough that a dozen tests can each seed their own tenant.
     */
    const BULK_POSITIONS = 1_200;
    const BULK_MOVEMENTS = 2_400;

    async function planOf(
      model: Model<InventoryDocument> | Model<InventoryMovementDocument>,
      filter: Record<string, unknown>,
      sort: Record<string, 1 | -1>,
    ): Promise<{ chain: string[]; keys: number; docs: number }> {
      const explained = (await (model as unknown as Model<unknown>)
        .find(filter as never)
        .sort(sort)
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

    /**
     * Enough rows that a blocking sort is unmistakable in the key count.
     *
     * TIMESTAMPS AND QUANTITIES REPEAT HARD — a few dozen distinct values
     * across a thousand rows. Ties are the whole point: they are what makes the
     * `_id` tiebreaker load-bearing, and a seed of distinct values would let an
     * index that cannot serve the real sort look like it can.
     *
     * Returns the variants it created, because the catalog-scoped shape —
     * `search`, `category`, `brand` all arrive as `variant: { $in: [...] }` —
     * has to be asked for by id.
     */
    async function seedBulk(tenant: Tenant): Promise<{ variants: Types.ObjectId[] }> {
      const company = new Types.ObjectId(tenant.companyId);
      const variants: Types.ObjectId[] = [];
      const positions = [];
      const movements = [];
      const base = Date.now();

      // Two positions per variant — SHOP and GODOWN — which is what the unique
      // `(company, variant, location)` index allows and what a real catalog
      // looks like. It also makes a catalog scope resolve to twice its own size
      // in rows, so a page cannot accidentally be the whole match set.
      for (let index = 0; index < BULK_POSITIONS; index += 1) {
        const quantity = index % 17;
        if (index % 2 === 0) variants.push(new Types.ObjectId());
        const variant = variants[Math.floor(index / 2)] as Types.ObjectId;
        positions.push({
          company,
          variant,
          location: index % 2 === 0 ? InventoryLocation.SHOP : InventoryLocation.GODOWN,
          quantity,
          reorderPoint: index % 3 === 0 ? 5 : null,
          reorderTarget: null,
          isReorderEnabled: true,
          stockState:
            quantity === 0
              ? StockState.OUT_OF_STOCK
              : index % 3 === 0 && quantity <= 5
                ? StockState.LOW
                : StockState.NORMAL,
          previousStockState: StockState.NORMAL,
          stateVersion: 0,
          createdAt: new Date(base),
          // 24 distinct values over 1,200 rows: fifty rows share each.
          updatedAt: new Date(base - (index % 24) * 1000),
        });
      }

      for (let index = 0; index < BULK_MOVEMENTS; index += 1) {
        movements.push({
          company,
          variant: new Types.ObjectId(tenant.variantId),
          type: index % 4 === 0 ? MovementType.SALE : MovementType.PURCHASE,
          quantity: 1,
          location: index % 2 === 0 ? InventoryLocation.SHOP : InventoryLocation.GODOWN,
          inventoryBefore: index,
          inventoryAfter: index + 1,
          idempotencyKey: `plan-${String(index)}-${String(base)}`,
          requestFingerprint: 'x'.repeat(16),
          performedBy: company,
          // 24 distinct values over 2,400 rows: a hundred rows share each.
          createdAt: new Date(base - (index % 24) * 60_000),
        });
      }

      await Promise.all([
        inventoryModel.collection.insertMany(positions),
        movementModel.collection.insertMany(movements),
      ]);

      return { variants };
    }

    /*
     * The sorts are copied from `INVENTORY_SORT_SPECS` and
     * `MOVEMENT_SORT_SPECS`, tiebreaker included. Asserting against a sort
     * without the `_id` would be asserting against a query this application
     * never issues — which is precisely how the defect survived.
     */
    const INVENTORY_PLANS: [string, Record<string, 1 | -1>, Record<string, unknown>][] = [
      ['list, newest first', { updatedAt: -1, _id: -1 }, {}],
      ['list, oldest first', { updatedAt: 1, _id: 1 }, {}],
      ['list, emptiest first', { quantity: 1, _id: 1 }, {}],
      ['list by location', { updatedAt: -1, _id: -1 }, { location: InventoryLocation.SHOP }],
      [
        'low stock, emptiest first',
        { quantity: 1, _id: 1 },
        { stockState: { $in: [StockState.LOW, StockState.OUT_OF_STOCK] } },
      ],
      [
        'low stock at one location',
        { updatedAt: -1, _id: -1 },
        { location: InventoryLocation.SHOP, stockState: StockState.LOW },
      ],
      ['list, fullest first', { quantity: -1, _id: -1 }, {}],
      [
        'low stock, one state, emptiest first',
        { quantity: 1, _id: 1 },
        { stockState: StockState.LOW },
      ],
      ['in stock only', { updatedAt: -1, _id: -1 }, { quantity: { $gt: 0 } }],
    ];

    it.each(INVENTORY_PLANS)('inventory %s needs no blocking sort', async (_label, sort, extra) => {
      const tenant = await createTenant('plan');
      await seedBulk(tenant);

      const plan = await planOf(
        inventoryModel,
        { company: new Types.ObjectId(tenant.companyId), ...extra },
        sort,
      );

      expect(plan.chain).not.toContain('SORT');
      expect(plan.chain).not.toContain('COLLSCAN');
      // Twenty rows should cost about twenty keys. A blocking sort reads every
      // match, so this is the assertion that actually bites.
      expect(plan.keys).toBeLessThanOrEqual(2 * PAGE_SIZE);
      expect(plan.docs).toBeLessThanOrEqual(2 * PAGE_SIZE);
    });

    const MOVEMENT_PLANS: [string, Record<string, 1 | -1>, Record<string, unknown>][] = [
      ['feed, newest first', { createdAt: -1, _id: -1 }, {}],
      ['feed, oldest first', { createdAt: 1, _id: 1 }, {}],
      ['feed by type', { createdAt: -1, _id: -1 }, { type: MovementType.SALE }],
      ['feed by location', { createdAt: -1, _id: -1 }, { location: InventoryLocation.SHOP }],
    ];

    it.each(MOVEMENT_PLANS)('movement %s needs no blocking sort', async (_label, sort, extra) => {
      const tenant = await createTenant('planmv');
      await seedBulk(tenant);

      const plan = await planOf(
        movementModel,
        { company: new Types.ObjectId(tenant.companyId), ...extra },
        sort,
      );

      expect(plan.chain).not.toContain('SORT');
      expect(plan.chain).not.toContain('COLLSCAN');
      expect(plan.keys).toBeLessThanOrEqual(2 * PAGE_SIZE);
      expect(plan.docs).toBeLessThanOrEqual(2 * PAGE_SIZE);
    });

    it('one position history needs no blocking sort', async () => {
      // The Phase 13 endpoint, and the one whose index carries `location`
      // between the variant and the sort key.
      const tenant = await createTenant('planpos');
      await seedBulk(tenant);

      const plan = await planOf(
        movementModel,
        {
          company: new Types.ObjectId(tenant.companyId),
          variant: new Types.ObjectId(tenant.variantId),
          location: InventoryLocation.SHOP,
        },
        { createdAt: -1, _id: -1 },
      );

      expect(plan.chain).not.toContain('SORT');
      expect(plan.keys).toBeLessThanOrEqual(2 * PAGE_SIZE);
      expect(plan.docs).toBeLessThanOrEqual(2 * PAGE_SIZE);
    });

    it('a list narrowed by search, category or brand needs no blocking sort', async () => {
      /*
       * ============ THE ONE THIS SUITE ORIGINALLY MISSED ============
       * `search`, `category`, `brand` and `product` never reach the inventory
       * query as themselves. They are resolved against the CATALOG first and
       * arrive here as `variant: { $in: [...] }` — a shape no plan test covered,
       * and the one path where `{ company, variant }` stopped before the sort
       * key. Every other list was fixed; this one kept sorting in memory.
       *
       * The scope is deliberately larger than a page, so a blocking sort would
       * have to FETCH more documents than it returns. That is the assertion
       * that separates a merged index scan from a sort: both examine a similar
       * number of keys, only one of them reads every matching document.
       * ==============================================================
       */
      const tenant = await createTenant('planscope');
      const { variants } = await seedBulk(tenant);
      const scope = variants.slice(0, 3 * PAGE_SIZE);

      const plan = await planOf(
        inventoryModel,
        { company: new Types.ObjectId(tenant.companyId), variant: { $in: scope } },
        { updatedAt: -1, _id: -1 },
      );

      expect(plan.chain).not.toContain('SORT');
      expect(plan.chain).not.toContain('COLLSCAN');
      expect(plan.docs).toBeLessThanOrEqual(2 * PAGE_SIZE);
    });

    it('a catalog-scoped list sorted by quantity stays bounded by the scope', async () => {
      /*
       * ============ A BOUND, NOT AN ABSENCE — AND WHY ============
       * Two narrowings at once — a catalog scope AND a quantity sort — is the
       * one shape left where MongoDB may still sort in memory. It cannot
       * explode the `$in` into a merge on `quantity` and honour the state
       * filter from the same index, so on a SMALL scope it reads the matches
       * and sorts them.
       *
       * That is acceptable, and the reason is the bound rather than the plan:
       * what it sorts is the resolved variant scope, which the service caps at
       * MAX_RESOLVED_VARIANTS. It cannot grow with the collection. Past a few
       * hundred values the planner switches to the quantity index and stops
       * sorting entirely — the expensive middle does not exist.
       *
       * So this asserts the ceiling. A plan that started reading the whole
       * company here would break it, which is the regression worth catching;
       * demanding no SORT at all would be demanding something MongoDB will not
       * do and is not needed.
       * ===========================================================
       */
      const tenant = await createTenant('planscopeqty');
      const { variants } = await seedBulk(tenant);
      const scope = variants.slice(0, 3 * PAGE_SIZE);

      const plan = await planOf(
        inventoryModel,
        { company: new Types.ObjectId(tenant.companyId), variant: { $in: scope } },
        { quantity: 1, _id: 1 },
      );

      // The ceiling is the scope itself: every variant asked for, at both
      // locations. Nothing here scales with the size of the collection, which
      // is the property that makes the residual sort acceptable.
      const positionsInScope = scope.length * 2;

      expect(plan.chain).not.toContain('COLLSCAN');
      expect(plan.docs).toBeLessThanOrEqual(positionsInScope);
      expect(plan.keys).toBeLessThanOrEqual(2 * positionsInScope);
    });

    it('a position history narrowed by type needs no blocking sort', async () => {
      // The Phase 13 endpoint with its filter applied — the shape the movement
      // history screen issues once somebody taps a type chip.
      const tenant = await createTenant('planpostype');
      await seedBulk(tenant);

      const plan = await planOf(
        movementModel,
        {
          company: new Types.ObjectId(tenant.companyId),
          variant: new Types.ObjectId(tenant.variantId),
          location: InventoryLocation.SHOP,
          type: MovementType.SALE,
        },
        { createdAt: -1, _id: -1 },
      );

      expect(plan.chain).not.toContain('SORT');
      expect(plan.chain).not.toContain('COLLSCAN');
    });

    it('a movement feed narrowed by date needs no blocking sort', async () => {
      const tenant = await createTenant('plandate');
      await seedBulk(tenant);

      const plan = await planOf(
        movementModel,
        {
          company: new Types.ObjectId(tenant.companyId),
          createdAt: { $gte: new Date(Date.now() - 60 * 60_000) },
        },
        { createdAt: -1, _id: -1 },
      );

      expect(plan.chain).not.toContain('SORT');
      expect(plan.chain).not.toContain('COLLSCAN');
      expect(plan.docs).toBeLessThanOrEqual(2 * PAGE_SIZE);
    });

    it('another company cannot be reached by any of these plans', async () => {
      // Every index in this module starts at `company`, and that is a
      // correctness property before it is a performance one. A plan that
      // stopped discriminating by tenant would show up here as rows.
      const first = await createTenant('planiso1');
      const second = await createTenant('planiso2');
      await seedBulk(first);
      await seedBulk(second);

      const rows = await inventoryModel
        .find({ company: new Types.ObjectId(first.companyId) })
        .sort({ updatedAt: -1, _id: -1 })
        .limit(BULK_POSITIONS + 10)
        .exec();

      expect(rows).toHaveLength(BULK_POSITIONS);
      for (const row of rows) {
        expect(row.company.toString()).toBe(first.companyId);
      }
    });
  });

  /* ======================================================================== */
  /* Pagination correctness                                                   */
  /* ======================================================================== */

  describe('pagination is stable, complete and tenant-scoped', () => {
    /*
     * ============ WHAT THE PLAN TESTS CANNOT SEE ============
     * The query-plan tests above prove the database is not sorting in memory.
     * They say nothing about whether the ANSWER is right, and the two failures
     * look nothing alike: an unstable sort is fast, indexed, and quietly shows
     * one row twice while another never appears on any page.
     *
     * That is what a tiebreaker prevents, so these tests are written against
     * data engineered to tie — a hundred and fifty rows sharing three
     * timestamps and three quantities. On distinct values they would pass
     * against a sort with no tiebreaker at all, and prove nothing.
     *
     * They walk the REAL endpoints over HTTP rather than the model, because the
     * skip/limit arithmetic, the DTO defaults and the sort allowlist are all
     * part of what has to be right.
     * ========================================================
     */
    const ROWS = 150;

    async function seedTiedPositions(tenant: Tenant): Promise<Set<string>> {
      const company = new Types.ObjectId(tenant.companyId);
      const base = Date.now();
      const documents = [];

      for (let index = 0; index < ROWS; index += 1) {
        const quantity = index % 3;
        documents.push({
          _id: new Types.ObjectId(),
          company,
          variant: new Types.ObjectId(),
          location: InventoryLocation.SHOP,
          quantity,
          reorderPoint: null,
          reorderTarget: null,
          isReorderEnabled: true,
          stockState: quantity === 0 ? StockState.OUT_OF_STOCK : StockState.NORMAL,
          previousStockState: StockState.NORMAL,
          stateVersion: 0,
          createdAt: new Date(base),
          // Three timestamps for a hundred and fifty rows. Fifty-way ties.
          updatedAt: new Date(base - (index % 3) * 1000),
        });
      }

      await inventoryModel.collection.insertMany(documents);
      return new Set(documents.map((document) => document._id.toString()));
    }

    async function seedTiedMovements(tenant: Tenant, location: InventoryLocation): Promise<void> {
      const company = new Types.ObjectId(tenant.companyId);
      const base = Date.now();
      const documents = [];

      for (let index = 0; index < ROWS; index += 1) {
        documents.push({
          company,
          variant: new Types.ObjectId(tenant.variantId),
          type: MovementType.PURCHASE,
          quantity: 1,
          location,
          inventoryBefore: index,
          inventoryAfter: index + 1,
          idempotencyKey: `page-${String(index)}-${String(base)}`,
          requestFingerprint: 'x'.repeat(16),
          performedBy: company,
          createdAt: new Date(base - (index % 3) * 1000),
        });
      }

      await movementModel.collection.insertMany(documents);
    }

    /** Walks every page of a list endpoint, in order, and reports what it saw. */
    async function walk(
      tenant: Tenant,
      path: string,
      limit: number,
      query = '',
    ): Promise<{ ids: string[]; total: number; pages: number }> {
      const ids: string[] = [];
      let total = 0;
      let pages = 0;

      // Bounded so a paging bug becomes a failed assertion rather than a hang.
      for (let page = 1; page <= 40; page += 1) {
        const response = await authed(
          'get',
          `${path}?page=${String(page)}&limit=${String(limit)}${query}`,
          tenant.admin,
          tenant.companyId,
        );
        expect(response.status).toBe(200);

        const data = asRecord(successData(response.body));
        total = num(asRecord(data['meta']), 'total');
        const rows = items(data);
        if (rows.length > 0) pages += 1;

        for (const row of rows) ids.push(str(row, 'id'));
        if (rows.length < limit) break;
      }

      return { ids, total, pages };
    }

    it('shows every position exactly once, whatever the page size', async () => {
      const tenant = await createTenant('page1');
      const seeded = await seedTiedPositions(tenant);

      const small = await walk(tenant, ROUTES.inventory, 10);
      const large = await walk(tenant, ROUTES.inventory, 50);

      expect(small.total).toBe(ROWS);
      expect(small.ids).toHaveLength(ROWS);
      // Nothing duplicated, and therefore — at this length — nothing skipped.
      expect(new Set(small.ids).size).toBe(ROWS);
      for (const id of small.ids) expect(seeded.has(id)).toBe(true);

      // The page SIZE must not change the sequence. It does the moment the sort
      // is ambiguous, because each page re-sorts the tied block independently.
      expect(small.ids).toEqual(large.ids);
      expect(small.pages).toBe(15);
      expect(large.pages).toBe(3);
    });

    it('returns the same rows when the same page is asked for twice', async () => {
      const tenant = await createTenant('page2');
      await seedTiedPositions(tenant);

      const first = await authed(
        'get',
        `${ROUTES.inventory}?page=3&limit=20`,
        tenant.admin,
        tenant.companyId,
      );
      const second = await authed(
        'get',
        `${ROUTES.inventory}?page=3&limit=20`,
        tenant.admin,
        tenant.companyId,
      );

      expect(first.status).toBe(200);
      expect(second.status).toBe(200);
      expect(items(successData(first.body)).map((row) => str(row, 'id'))).toEqual(
        items(successData(second.body)).map((row) => str(row, 'id')),
      );
    });

    it('pages deterministically when quantities tie', async () => {
      // `quantity_asc` over three distinct quantities: without `_id` in the
      // sort every page would be a fresh arbitrary slice of a fifty-way tie.
      const tenant = await createTenant('page3');
      await seedTiedPositions(tenant);

      const small = await walk(tenant, ROUTES.inventory, 10, '&sort=quantity_asc');
      const large = await walk(tenant, ROUTES.inventory, 50, '&sort=quantity_asc');

      expect(small.ids).toHaveLength(ROWS);
      expect(new Set(small.ids).size).toBe(ROWS);
      expect(small.ids).toEqual(large.ids);
    });

    it('pages the movement feed deterministically when timestamps tie', async () => {
      const tenant = await createTenant('page4');
      await seedTiedMovements(tenant, InventoryLocation.SHOP);

      const small = await walk(tenant, ROUTES.movements, 10);
      const large = await walk(tenant, ROUTES.movements, 50);

      expect(small.total).toBe(ROWS);
      expect(small.ids).toHaveLength(ROWS);
      expect(new Set(small.ids).size).toBe(ROWS);
      expect(small.ids).toEqual(large.ids);
    });

    it("pages one position's history deterministically", async () => {
      const tenant = await createTenant('page5');
      const created = await stockIn(tenant, 1, InventoryLocation.SHOP);
      const positionId = created.inventory[0]?.id ?? '';
      await seedTiedMovements(tenant, InventoryLocation.SHOP);

      const path = `${ROUTES.inventory}/${positionId}/movements`;
      const small = await walk(tenant, path, 10);
      const large = await walk(tenant, path, 50);

      // The stock-in that created the position counts too.
      expect(small.total).toBe(ROWS + 1);
      expect(new Set(small.ids).size).toBe(ROWS + 1);
      expect(small.ids).toEqual(large.ids);
    });

    it('never puts another company on a page', async () => {
      const first = await createTenant('pageiso1');
      const second = await createTenant('pageiso2');
      const mine = await seedTiedPositions(first);
      const theirs = await seedTiedPositions(second);

      const walked = await walk(first, ROUTES.inventory, 10);

      expect(walked.total).toBe(ROWS);
      for (const id of walked.ids) {
        expect(mine.has(id)).toBe(true);
        expect(theirs.has(id)).toBe(false);
      }
    });
  });

  /* ======================================================================== */
  /* Notification reconciliation after Phase 13 operations                    */
  /* ======================================================================== */

  describe('notification behaviour is unchanged by these workflows', () => {
    async function setReorder(tenant: Tenant, inventoryId: string, reorderPoint: number) {
      const response = await authed(
        'patch',
        `${ROUTES.inventory}/${inventoryId}/reorder-settings`,
        tenant.manager,
        tenant.companyId,
      ).send({ reorderPoint });
      expect(response.status).toBe(200);
    }

    /**
     * Every notification in the database.
     *
     * Unscoped on purpose: `beforeEach` truncates the collection, and each of
     * these tests builds exactly one company. Counting globally means a leak
     * into another tenant would show up here as an unexpected number rather
     * than being filtered away.
     */
    async function alertCount(): Promise<number> {
      return connection.collection('notifications').countDocuments({});
    }

    it('raises one alert when a transfer empties the source', async () => {
      const tenant = await createTenant('xferalert');
      const created = await stockIn(tenant, 10, InventoryLocation.SHOP);
      const shopId = created.inventory[0]?.id ?? '';
      await setReorder(tenant, shopId, 3);

      await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 10,
        idempotencyKey: newKey('xfer'),
      });

      const shop = await positionAt(tenant, InventoryLocation.SHOP);
      expect(shop?.stockState).toBe(StockState.OUT_OF_STOCK);

      // Admin and manager both hear about it, once each.
      expect(await alertCount()).toBe(2);
    });

    it('does not re-alert while a position stays low across several operations', async () => {
      const tenant = await createTenant('lowsticky');
      const created = await stockIn(tenant, 20, InventoryLocation.SHOP);
      const shopId = created.inventory[0]?.id ?? '';
      await setReorder(tenant, shopId, 10);

      await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 12,
        idempotencyKey: newKey('out'),
      });
      const afterFirst = await alertCount();
      expect(afterFirst).toBe(2);

      // A transfer out and an adjustment, both leaving it LOW.
      await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 1,
        idempotencyKey: newKey('xfer'),
      });
      await authed('post', ROUTES.adjustments, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        physicalQuantity: 6,
        reason: 'Cycle count',
        idempotencyKey: newKey('adj'),
      });

      expect(await alertCount()).toBe(afterFirst);
    });

    it('alerts again after a genuine recovery and a second fall', async () => {
      const tenant = await createTenant('cycle');
      const created = await stockIn(tenant, 20, InventoryLocation.SHOP);
      const shopId = created.inventory[0]?.id ?? '';
      await setReorder(tenant, shopId, 10);

      await authed('post', ROUTES.stockOut, tenant.admin, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        quantity: 12,
        idempotencyKey: newKey('out'),
      });
      // Back up through an adjustment, then down again through a transfer.
      await authed('post', ROUTES.adjustments, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        location: InventoryLocation.SHOP,
        physicalQuantity: 30,
        reason: 'Recount',
        idempotencyKey: newKey('adj'),
      });
      await authed('post', ROUTES.transfers, tenant.manager, tenant.companyId).send({
        variant: tenant.variantId,
        fromLocation: InventoryLocation.SHOP,
        toLocation: InventoryLocation.GODOWN,
        quantity: 25,
        idempotencyKey: newKey('xfer'),
      });

      // Two crossings, two recipients.
      expect(await alertCount()).toBe(4);
    });
  });
});
