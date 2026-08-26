import type { INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types, type Connection, type Model } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';

import { ErrorCode } from '@/common';
import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
} from '@/modules/companies/schemas/company-membership.schema';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';

import { ProductUnit } from './enums/product-unit.enum';
import { Brand, type BrandDocument } from './schemas/brand.schema';
import { Category, type CategoryDocument } from './schemas/category.schema';
import {
  ProductVariant,
  type ProductVariantDocument,
} from './schemas/product-variant.schema';
import { Product, type ProductDocument } from './schemas/product.schema';
import { assertTestDatabase, dropTestDatabase } from '@/testing/test-database';

/**
 * ITS OWN DATABASE, not the catalog suite's.
 *
 * The two suites drop and truncate the same collection names, and the query-plan
 * test below seeds several hundred variants whose presence would change what the
 * catalog suite's counts mean. Separate databases make the two files independent
 * whatever order Jest picks.
 *
 * Standalone mongod on 27017, like `catalog.e2e.spec.ts`: nothing here needs a
 * transaction, so nothing here needs a replica set.
 */
const TEST_DB_NAME = 'stocker_test_barcode';

/*
 * Checked before anything connects. This suite pins its own name rather
 * than reading an override, but the assertion is what makes that a
 * guarantee rather than a convention — and it is the same guard the
 * teardown re-runs before dropping. See `src/testing/test-database.ts`.
 */
assertTestDatabase(TEST_DB_NAME);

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
  // The suites register dozens of accounts from one address, which the real
  // registration limit refuses. The limiter is asserted for real in
  // `src/security/security.e2e.spec.ts`, which switches it back on.
  process.env.RATE_LIMIT_ENABLED = 'false';

}

// Before anything imports the app module — DatabaseModule reads the URI at
// import time, so a later assignment would connect to the developer's database.
applyTestEnvironment();

const PASSWORD = 'Correct-Horse-9';
const COMPANY_HEADER = 'X-Company-Id';

const ROUTES = {
  register: '/api/v1/auth/register',
  companies: '/api/v1/companies',
  categories: '/api/v1/categories',
  brands: '/api/v1/brands',
  products: '/api/v1/products',
} as const;

/** The one message `GET /products/barcode/:barcode` answers a miss with. */
const NOT_FOUND_MESSAGE = 'No product in this company carries that barcode.';
const VALIDATION_MESSAGE = 'Validation failed';

/** The index the lookup must ride. Named, because the test's whole point is which. */
const BARCODE_INDEX_NAME = 'company_1_barcode_1';

/**
 * Builds the request path, encoding the barcode as a client would.
 *
 * `encodeURIComponent` and not raw interpolation: several tests deliberately
 * send spaces, braces and quotes, and they have to survive the URL to reach the
 * validator that is supposed to reject them.
 */
function lookupPath(barcode: string): string {
  return `${ROUTES.products}/barcode/${encodeURIComponent(barcode)}`;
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

/**
 * The `error` object exactly as it came off the wire.
 *
 * Returned unmodified rather than re-built field by field, because the
 * anti-oracle test compares two of these for equality and a reconstruction
 * would hide any field the server added to one and not the other.
 */
function errorObject(body: unknown): Record<string, unknown> {
  if (!isRecord(body) || body['success'] !== false || !isRecord(body['error'])) {
    throw new Error(`expected an error envelope, received ${describeValue(body)}`);
  }
  return body['error'];
}

function errorCode(body: unknown): string {
  const code = errorObject(body)['code'];
  if (typeof code !== 'string') {
    throw new Error(`error envelope has no code: ${describeValue(body)}`);
  }
  return code;
}

function errorMessage(body: unknown): string {
  const message = errorObject(body)['message'];
  if (typeof message !== 'string') {
    throw new Error(`error envelope has no message: ${describeValue(body)}`);
  }
  return message;
}

/** The `field` of every validation detail, in order. */
function errorDetailFields(body: unknown): string[] {
  const details = errorObject(body)['details'];
  if (!Array.isArray(details)) {
    throw new Error(`error envelope has no details: ${describeValue(body)}`);
  }
  return details.map((detail) => (isRecord(detail) ? String(detail['field']) : ''));
}

interface NamedEntity {
  id: string;
  name: string;
  isActive: boolean;
}

function asNamed(data: unknown): NamedEntity {
  if (
    !isRecord(data) ||
    typeof data['id'] !== 'string' ||
    typeof data['name'] !== 'string' ||
    typeof data['isActive'] !== 'boolean'
  ) {
    throw new Error(`not a named catalog entity: ${describeValue(data)}`);
  }
  return { id: data['id'], name: data['name'], isActive: data['isActive'] };
}

interface CreatedVariant {
  id: string;
  sku: string;
}

/** Only what the fixtures need back from a product creation: ids. */
interface CreatedProduct {
  id: string;
  variants: CreatedVariant[];
}

function asProduct(data: unknown): CreatedProduct {
  if (!isRecord(data) || typeof data['id'] !== 'string' || !Array.isArray(data['variants'])) {
    throw new Error(`not a product detail: ${describeValue(data)}`);
  }
  const variants = data['variants'].map((entry): CreatedVariant => {
    if (!isRecord(entry) || typeof entry['id'] !== 'string' || typeof entry['sku'] !== 'string') {
      throw new Error(`not a variant: ${describeValue(entry)}`);
    }
    return { id: entry['id'], sku: entry['sku'] };
  });
  return { id: data['id'], variants };
}

/** Narrowing rather than `variants[0]!` — a missing fixture should say so. */
function onlyVariant(product: CreatedProduct): CreatedVariant {
  const [variant, ...rest] = product.variants;
  if (variant === undefined || rest.length > 0) {
    throw new Error(`expected exactly one variant, got ${String(product.variants.length)}`);
  }
  return variant;
}

/**
 * The two halves of a barcode lookup, held as plain records.
 *
 * Deliberately NOT narrowed to `BarcodeVariantView` / `BarcodeProductView`: the
 * tests below assert which keys are ABSENT, and typing the payload as the
 * interface it is supposed to match would make an extra field invisible.
 */
interface BarcodeLookupPayload {
  variant: Record<string, unknown>;
  product: Record<string, unknown>;
}

function asLookup(data: unknown): BarcodeLookupPayload {
  if (!isRecord(data) || !isRecord(data['variant']) || !isRecord(data['product'])) {
    throw new Error(`not a barcode lookup: ${describeValue(data)}`);
  }
  return { variant: data['variant'], product: data['product'] };
}

// ---------------------------------------------------------------------------
// Explain-plan narrowing
// ---------------------------------------------------------------------------

/**
 * Walks a winning plan for the first IXSCAN's index name.
 *
 * Recursive because the stage that names the index is nested — an IXSCAN sits
 * under a FETCH at minimum, and MongoDB 8 wraps the whole classic plan in a
 * `queryPlan` when the SBE engine reports it. Reading
 * `winningPlan.inputStage.indexName` directly works on exactly one plan shape
 * and returns `undefined` on the others, which would make this test pass by
 * accident on the day it should fail.
 */
function findIndexName(plan: unknown): string | null {
  if (Array.isArray(plan)) {
    for (const entry of plan) {
      const found = findIndexName(entry);
      if (found !== null) return found;
    }
    return null;
  }
  if (!isRecord(plan)) {
    return null;
  }
  const name = plan['indexName'];
  if (typeof name === 'string') {
    return name;
  }
  for (const key of ['queryPlan', 'inputStage', 'inputStages'] as const) {
    const found = findIndexName(plan[key]);
    if (found !== null) return found;
  }
  return null;
}

function winningPlan(explained: unknown): unknown {
  if (!isRecord(explained) || !isRecord(explained['queryPlanner'])) {
    throw new Error(`not an explain result: ${describeValue(explained)}`);
  }
  return explained['queryPlanner']['winningPlan'];
}

function executionStat(explained: unknown, key: string): number {
  if (!isRecord(explained) || !isRecord(explained['executionStats'])) {
    throw new Error(`explain result has no executionStats: ${describeValue(explained)}`);
  }
  const value = explained['executionStats'][key];
  if (typeof value !== 'number') {
    throw new Error(`executionStats.${key} is not a number: ${describeValue(value)}`);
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
}

describe('Barcode lookup: GET /products/barcode/:barcode (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let membershipModel: Model<CompanyMembershipDocument>;
  let categoryModel: Model<CategoryDocument>;
  let brandModel: Model<BrandDocument>;
  let productModel: Model<ProductDocument>;
  let variantModel: Model<ProductVariantDocument>;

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
    membershipModel = app.get(getModelToken(CompanyMembership.name));
    categoryModel = app.get(getModelToken(Category.name));
    brandModel = app.get(getModelToken(Brand.name));
    productModel = app.get(getModelToken(Product.name));
    variantModel = app.get(getModelToken(ProductVariant.name));

    // The query-plan test asserts WHICH index the lookup rides, so the indexes
    // have to exist before it runs. `autoIndex` builds them in the background
    // and races the first query; building them explicitly removes the flake.
    await Promise.all([productModel.syncIndexes(), variantModel.syncIndexes()]);
  }, 60_000);

  afterAll(async () => {
    await dropTestDatabase(connection);
    await app.close();
  });

  beforeEach(async () => {
    await Promise.all([
      variantModel.deleteMany({}).exec(),
      productModel.deleteMany({}).exec(),
      categoryModel.deleteMany({}).exec(),
      brandModel.deleteMany({}).exec(),
      membershipModel.deleteMany({}).exec(),
      userModel.deleteMany({}).exec(),
      connection.collection('companies').deleteMany({}),
    ]);
  });

  // -------------------------------------------------------------------------
  // Fixtures
  // -------------------------------------------------------------------------

  let uniqueCounter = 0;
  function uniqueEmail(name: string): string {
    uniqueCounter += 1;
    return `${name}.${String(uniqueCounter)}@barcode.test`;
  }

  async function registerActor(name: string): Promise<Actor> {
    const email = uniqueEmail(name);
    const response = await request(server)
      .post(ROUTES.register)
      .send({ name: `Barcode ${name}`, email, password: PASSWORD });

    expect(response.status).toBe(201);
    const data = successData(response.body);
    if (!isRecord(data) || typeof data['accessToken'] !== 'string' || !isRecord(data['user'])) {
      throw new Error(`unexpected register payload: ${describeValue(data)}`);
    }
    return { email, userId: String(data['user']['id']), token: data['accessToken'] };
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

  /** A whole tenant: a company plus an ADMIN, a MANAGER and a STAFF. */
  async function createTenant(prefix: string): Promise<Tenant> {
    const root = await registerActor(`${prefix}-root`);
    await userModel
      .updateOne({ _id: root.userId }, { $set: { globalRole: GlobalRole.SUPER_ADMIN } })
      .exec();

    const admin = await registerActor(`${prefix}-admin`);
    const manager = await registerActor(`${prefix}-manager`);
    const staff = await registerActor(`${prefix}-staff`);

    uniqueCounter += 1;
    const created = await authed('post', ROUTES.companies, root).send({
      name: `${prefix} Retail ${String(uniqueCounter)}`,
      adminEmail: admin.email,
    });
    expect(created.status).toBe(201);

    const data = successData(created.body);
    if (!isRecord(data) || !isRecord(data['company'])) {
      throw new Error(`unexpected company payload: ${describeValue(data)}`);
    }
    const companyId = String(data['company']['id']);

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

    return { companyId, admin, manager, staff };
  }

  async function createCategory(tenant: Tenant, name: string): Promise<NamedEntity> {
    const response = await authed('post', ROUTES.categories, tenant.admin, tenant.companyId).send({
      name,
    });
    expect(response.status).toBe(201);
    return asNamed(successData(response.body));
  }

  async function createBrand(tenant: Tenant, name: string): Promise<NamedEntity> {
    const response = await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({
      name,
    });
    expect(response.status).toBe(201);
    return asNamed(successData(response.body));
  }

  interface ProductOverrides {
    articleNo?: string;
    articleName?: string;
    baseSellingPricePaise?: number;
    basePurchasePricePaise?: number;
    images?: Record<string, unknown>[];
    variants?: Record<string, unknown>[];
  }

  const BASE_SELLING_PAISE = 499900;
  const BASE_PURCHASE_PAISE = 300000;

  async function createProduct(
    tenant: Tenant,
    overrides: ProductOverrides = {},
  ): Promise<CreatedProduct> {
    const category = await createCategory(tenant, `Shoes ${String((uniqueCounter += 1))}`);
    const brand = await createBrand(tenant, `Nike ${String((uniqueCounter += 1))}`);

    const response = await authed('post', ROUTES.products, tenant.admin, tenant.companyId).send({
      articleNo: overrides.articleNo ?? 'AIR-1024',
      articleName: overrides.articleName ?? 'Nike Air Max',
      brand: brand.id,
      category: category.id,
      basePurchasePricePaise: overrides.basePurchasePricePaise ?? BASE_PURCHASE_PAISE,
      baseSellingPricePaise: overrides.baseSellingPricePaise ?? BASE_SELLING_PAISE,
      unit: ProductUnit.PAIR,
      ...(overrides.images === undefined ? {} : { images: overrides.images }),
      ...(overrides.variants === undefined ? {} : { variants: overrides.variants }),
    });

    expect(response.status).toBe(201);
    return asProduct(successData(response.body));
  }

  /** The common fixture: one product carrying exactly one barcoded variant. */
  async function stockBarcode(
    tenant: Tenant,
    barcode: string,
    variant: Record<string, unknown> = {},
    product: ProductOverrides = {},
  ): Promise<CreatedProduct> {
    return createProduct(tenant, {
      ...product,
      variants: [{ sku: `SCAN-${barcode}`, barcode, ...variant }],
    });
  }

  function scan(tenant: Tenant, barcode: string, actor: Actor = tenant.staff) {
    return authed('get', lookupPath(barcode), actor, tenant.companyId);
  }

  // -------------------------------------------------------------------------
  // A resolved scan
  // -------------------------------------------------------------------------

  describe('a resolved scan', () => {
    it('answers with the variant and its product, field by field', async () => {
      const tenant = await createTenant('alpha');
      const created = await stockBarcode(tenant, '8901234567890', {
        sku: 'AIR-1024-9-BLACK',
        size: '9',
        color: 'Black',
        // Overrides the SELLING price only, so the two effective figures below
        // exercise both branches of `override ?? base` in one fixture.
        sellingPriceOverridePaise: 549900,
      });

      const response = await scan(tenant, '8901234567890');

      expect(response.status).toBe(200);
      const data = successData(response.body);
      expect(Object.keys(asRecord(data)).sort()).toEqual(['product', 'variant']);

      const { variant, product } = asLookup(data);

      expect(variant['id']).toBe(onlyVariant(created).id);
      expect(variant['sku']).toBe('AIR-1024-9-BLACK');
      expect(variant['barcode']).toBe('8901234567890');
      expect(variant['size']).toBe('9');
      expect(variant['color']).toBe('Black');
      // The override wins for selling...
      expect(variant['effectiveSellingPricePaise']).toBe(549900);
      // ...and the untouched purchase price still inherits the product's base.
      expect(variant['effectivePurchasePricePaise']).toBe(BASE_PURCHASE_PAISE);
      expect(variant['isActive']).toBe(true);

      expect(product['id']).toBe(created.id);
      expect(product['articleNo']).toBe('AIR-1024');
      expect(product['articleName']).toBe('Nike Air Max');
      expect(product['unit']).toBe(ProductUnit.PAIR);
      expect(product['primaryImage']).toBeNull();
      expect(product['isActive']).toBe(true);

      // The whole shape, not just the fields checked above — an added key is a
      // wire-contract change and should have to be written down here.
      expect(Object.keys(variant).sort()).toEqual([
        'barcode',
        'color',
        'effectivePurchasePricePaise',
        'effectiveSellingPricePaise',
        'id',
        'isActive',
        'size',
        'sku',
      ]);
      expect(Object.keys(product).sort()).toEqual([
        'articleName',
        'articleNo',
        'id',
        'isActive',
        'primaryImage',
        'unit',
      ]);
    });

    it('omits size and color entirely when the variant has neither', async () => {
      const tenant = await createTenant('alpha');
      await stockBarcode(tenant, '8901234567891');

      const response = await scan(tenant, '8901234567891');

      const { variant } = asLookup(successData(response.body));
      // ABSENT, not `null` and not `''`. A client writing `if (variant.size)`
      // behaves the same either way, but `'size' in variant` does not, and the
      // mapper is written to omit rather than to blank.
      expect(variant).not.toHaveProperty('size');
      expect(variant).not.toHaveProperty('color');
      expect(variant['barcode']).toBe('8901234567891');
    });

    it('reports primaryImage as null when the product has no images', async () => {
      const tenant = await createTenant('alpha');
      await stockBarcode(tenant, '8901234567892');

      const response = await scan(tenant, '8901234567892');

      // `null` rather than absent here, because the scan screen always has a
      // slot for it and a missing key would make the client branch on undefined.
      expect(asLookup(successData(response.body)).product['primaryImage']).toBeNull();
    });

    it('publishes the FIRST image, without the provider handle', async () => {
      const tenant = await createTenant('alpha');
      const created = await stockBarcode(
        tenant,
        '8901234567893',
        {},
        {
          images: [
            {
              url: 'https://cdn.example.test/air-1024-front.jpg',
              alt: 'Front view',
              storageKey: 'products/air-1024/front.jpg',
            },
            { url: 'https://cdn.example.test/air-1024-back.jpg', alt: 'Back view' },
          ],
        },
      );

      const response = await scan(tenant, '8901234567893');

      const image = asRecord(asLookup(successData(response.body)).product['primaryImage']);
      expect(image['url']).toBe('https://cdn.example.test/air-1024-front.jpg');
      expect(image['alt']).toBe('Front view');
      // `storageKey` is a provider-internal handle. A client that started using
      // it would couple the app to whoever stores the bytes this month.
      expect(image).not.toHaveProperty('storageKey');
      expect(Object.keys(image).sort()).toEqual(['alt', 'url']);

      // ...and it really was stored, so the absence above is the view's doing
      // rather than the write having silently dropped it.
      const stored = await productModel.findById(created.id).lean().exec();
      expect(stored?.images[0]?.storageKey).toBe('products/air-1024/front.jpg');
      // Only the first image travels — the scan screen shows one thumbnail.
      expect(stored?.images).toHaveLength(2);
    });

    it('leaks nothing beyond the two documented halves', async () => {
      const tenant = await createTenant('alpha');
      await stockBarcode(tenant, '8901234567894', { sellingPriceOverridePaise: 549900 });

      const response = await scan(tenant, '8901234567894');
      const { variant, product } = asLookup(successData(response.body));

      // Storage-level fields, on either half. `company` in particular: the
      // caller already knows which company it is in, and echoing the id back
      // invites treating it as an input.
      for (const half of [variant, product]) {
        for (const key of ['company', '_id', '__v', 'createdAt', 'updatedAt']) {
          expect(half).not.toHaveProperty(key);
        }
      }

      // The product half is deliberately SMALLER than ProductDetailView: brand,
      // category and description would each cost a query for a name nothing on
      // the scan screen acts on.
      for (const key of [
        'brand',
        'category',
        'description',
        'variants',
        'images',
        'baseSellingPricePaise',
        'basePurchasePricePaise',
      ]) {
        expect(product).not.toHaveProperty(key);
      }

      // Only the EFFECTIVE prices ship. Publishing the raw overrides too would
      // give a client a second, wrong way to compute the number on a receipt.
      expect(variant).not.toHaveProperty('sellingPriceOverridePaise');
      expect(variant).not.toHaveProperty('purchasePriceOverridePaise');
      // No stock figure: availability is the inventory module's, gated by
      // `inventory:read` rather than `product:read`.
      for (const key of ['stock', 'quantity', 'availableQuantity', 'currentStock']) {
        expect(variant).not.toHaveProperty(key);
        expect(product).not.toHaveProperty(key);
      }

      expect(response.text).not.toContain(tenant.companyId);
    });
  });

  // -------------------------------------------------------------------------
  // Misses
  // -------------------------------------------------------------------------

  describe('misses', () => {
    it('answers 404 VARIANT_NOT_FOUND for a well-formed barcode nobody stocks', async () => {
      const tenant = await createTenant('alpha');
      await stockBarcode(tenant, '8901234567890');

      const response = await scan(tenant, '4006381333931');

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.VARIANT_NOT_FOUND);
      expect(errorMessage(response.body)).toBe(NOT_FOUND_MESSAGE);
    });

    /**
     * THE ANTI-ORACLE TEST, and the reason the service answers both cases with
     * one error.
     *
     * If "exists, but in another company" were distinguishable from "exists
     * nowhere" — by status, code, message, or the presence of a field — then
     * anyone with a login could walk the GS1 space one code at a time and learn
     * exactly what a competitor on the same platform stocks. The defence is not
     * that the two answers are both 404; it is that they are the SAME answer,
     * so this test compares them rather than checking each against a constant.
     */
    it('answers a FOREIGN barcode identically to an unknown one', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      // Beta stocks it. Alpha has no barcoded stock at all.
      await stockBarcode(beta, '8901234567890', {}, { articleName: 'Beta Only Sneaker' });

      const foreign = await scan(alpha, '8901234567890');
      const unknown = await scan(alpha, '4006381333931');

      // Same status, and the same error object down to the serialised bytes.
      expect(foreign.status).toBe(unknown.status);
      expect(errorObject(foreign.body)).toEqual(errorObject(unknown.body));
      expect(JSON.stringify(errorObject(foreign.body))).toBe(
        JSON.stringify(errorObject(unknown.body)),
      );

      // And that shared answer is the documented one, so a future change that
      // made BOTH leak something would still fail here.
      expect(foreign.status).toBe(404);
      expect(errorCode(foreign.body)).toBe(ErrorCode.VARIANT_NOT_FOUND);
      expect(errorMessage(foreign.body)).toBe(NOT_FOUND_MESSAGE);
      expect(foreign.text).not.toContain('Beta Only Sneaker');

      // Beta still resolves its own code — the isolation is scoping, not a
      // blanket refusal.
      const owner = await scan(beta, '8901234567890');
      expect(owner.status).toBe(200);
    });
  });

  // -------------------------------------------------------------------------
  // Retired catalog entries
  // -------------------------------------------------------------------------

  describe('inactive records still resolve', () => {
    it('finds a DEACTIVATED variant and reports it as inactive', async () => {
      const tenant = await createTenant('alpha');
      const created = await stockBarcode(tenant, '8901234567890');
      const variantId = onlyVariant(created).id;

      const deactivated = await authed(
        'delete',
        `${ROUTES.products}/${created.id}/variants/${variantId}`,
        tenant.admin,
        tenant.companyId,
      );
      expect(deactivated.status).toBe(200);

      const response = await scan(tenant, '8901234567890');

      // "This is the discontinued black size 9" is the answer somebody holding
      // the box needs. Reporting it as not found would send them looking for a
      // catalog entry that exists. The client greys the actions out; the server
      // refuses them independently.
      expect(response.status).toBe(200);
      const { variant } = asLookup(successData(response.body));
      expect(variant['isActive']).toBe(false);
      expect(variant['id']).toBe(variantId);
    });

    it('finds a variant whose PRODUCT has been deactivated', async () => {
      const tenant = await createTenant('alpha');
      const created = await stockBarcode(tenant, '8901234567890');

      const deactivated = await authed(
        'delete',
        `${ROUTES.products}/${created.id}`,
        tenant.admin,
        tenant.companyId,
      );
      expect(deactivated.status).toBe(200);

      const response = await scan(tenant, '8901234567890');

      expect(response.status).toBe(200);
      const { variant, product } = asLookup(successData(response.body));
      expect(product['isActive']).toBe(false);
      // Deactivating a product does not cascade to its variants, and the two
      // flags are published separately so the client can say which is retired.
      expect(variant['isActive']).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Input validation
  // -------------------------------------------------------------------------

  describe('rejects a barcode that is not one', () => {
    it.each([
      ['too short for any symbology', '12345'],
      ['letters where digits are required', 'ABC123456'],
      ['digits with one letter smuggled onto the end', '89012345678a'],
      ['65 digits — one over the stored ceiling', '9'.repeat(65)],
      ['digits with a space in the middle', '8901 234567890'],
    ])('%s', async (_label, barcode) => {
      const tenant = await createTenant('alpha');

      const response = await scan(tenant, barcode);

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
      expect(errorMessage(response.body)).toBe(VALIDATION_MESSAGE);
      // The details have to NAME the field, or a client cannot say what to fix.
      expect(errorDetailFields(response.body)[0]).toBe('barcode');
      expect(new Set(errorDetailFields(response.body))).toEqual(new Set(['barcode']));
    });

    it('trims surrounding whitespace before matching', async () => {
      const tenant = await createTenant('alpha');
      await stockBarcode(tenant, '8901234567890');

      // A scanner that appends a terminator, or a hand-typed value pasted with
      // a trailing space, must not read as a different code. The spaces have to
      // survive the URL to prove `@Transform(trimmed)` is what removes them.
      const path = lookupPath(' 8901234567890 ');
      expect(path).toContain('%20');

      const response = await authed('get', path, tenant.staff, tenant.companyId);

      expect(response.status).toBe(200);
      expect(asLookup(successData(response.body)).variant['barcode']).toBe('8901234567890');
    });
  });

  // -------------------------------------------------------------------------
  // Injection
  // -------------------------------------------------------------------------

  describe('MongoDB operator injection', () => {
    /**
     * The value reaches the server from a camera pointed at whatever somebody
     * put in front of it, and it is interpolated into a database query. Each of
     * these would mean "match every variant in this company" if the path segment
     * were parsed as an object and spread into the filter.
     *
     * Two independent things stop it: an Express path segment is a string in the
     * first place, and `^\d{6,64}$` cannot admit `$`, `{` or `"`. The test pins
     * BOTH the rejection and the fact that nothing resembling a variant comes
     * back with it.
     */
    it.each([
      ['a JSON object', '{"$ne":null}'],
      ['a greater-than operator', '{"$gt":""}'],
      ['a match-everything regex', '{"$regex":".*"}'],
      ['a bracketed operator', '[$ne]'],
      ['a bare operator', '$ne'],
    ])('refuses %s', async (_label, raw) => {
      const tenant = await createTenant('alpha');
      // The tenant HAS barcoded stock, so a successful injection would have
      // something to return — the 400 below is a refusal, not an empty shelf.
      await stockBarcode(tenant, '8901234567890', { sku: 'INJECTABLE-SKU' });
      await expect(variantModel.countDocuments({}).exec()).resolves.toBe(1);

      const response = await scan(tenant, raw);

      expect(response.status).toBe(400);
      expect(response.status).not.toBe(200);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
      expect(errorDetailFields(response.body)[0]).toBe('barcode');
      // Nothing that could be a variant travelled back with the refusal.
      expect(isRecord(response.body) && 'data' in response.body).toBe(false);
      expect(response.text).not.toContain('INJECTABLE-SKU');
      expect(response.text).not.toContain('8901234567890');
    });

    it('sends the encoded operator the router actually has to survive', async () => {
      const tenant = await createTenant('alpha');
      await stockBarcode(tenant, '8901234567890', { sku: 'INJECTABLE-SKU' });

      // Written out literally: `encodeURIComponent('{"$ne":null}')`. If the
      // helper above ever stopped encoding, the request would become a
      // different URL and the test would quietly stop testing this.
      const response = await authed(
        'get',
        `${ROUTES.products}/barcode/%7B%22%24ne%22%3Anull%7D`,
        tenant.staff,
        tenant.companyId,
      );

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
      expect(response.text).not.toContain('INJECTABLE-SKU');
    });
  });

  // -------------------------------------------------------------------------
  // Permissions
  // -------------------------------------------------------------------------

  describe('permissions', () => {
    /**
     * NO COMPANY ROLE LACKS `product:read`.
     *
     * STAFF holds it (see STAFF_PERMISSIONS in `modules/authz/permissions.ts`),
     * and MANAGER and ADMIN are built by spreading STAFF, so there is no
     * membership that can be refused this route on the permission itself. That
     * is deliberate — reading the catalog by barcode is reading the catalog.
     *
     * So the two reachable 403s are asserted instead, and they are the ones that
     * matter: a request with no company context, and a caller with no membership
     * in the company they name. Both are how a company-scoped permission is
     * actually made unreachable.
     */
    it('lets STAFF resolve a barcode', async () => {
      const tenant = await createTenant('alpha');
      await stockBarcode(tenant, '8901234567890');

      for (const actor of [tenant.staff, tenant.manager, tenant.admin]) {
        const response = await scan(tenant, '8901234567890', actor);
        expect(response.status).toBe(200);
      }
    });

    it('refuses a scan with no company context at all', async () => {
      const tenant = await createTenant('alpha');
      await stockBarcode(tenant, '8901234567890');

      // No X-Company-Id header. No company context means no membership means no
      // company-scoped permission, so PermissionsGuard refuses on its own.
      const response = await authed('get', lookupPath('8901234567890'), tenant.admin);

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });

    it('refuses a caller who is not a member of the company they name', async () => {
      const tenant = await createTenant('alpha');
      await stockBarcode(
        tenant,
        '8901234567890',
        { sku: 'PRIVATE-SKU' },
        { articleName: 'Members Only Sneaker' },
      );
      const outsider = await registerActor('outsider');

      const response = await authed(
        'get',
        lookupPath('8901234567890'),
        outsider,
        tenant.companyId,
      );

      // Refused at the tenant boundary, before the permission question is even
      // asked — being able to name a company grants nothing.
      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.COMPANY_ACCESS_DENIED);
      // Nothing of the company's catalog comes back. Not asserted on the whole
      // body: the envelope's `path` echoes the request URL, so it necessarily
      // contains the barcode the CALLER sent — their own input, not a leak.
      expect(response.text).not.toContain('PRIVATE-SKU');
      expect(response.text).not.toContain('Members Only Sneaker');
    });

    it('refuses an unauthenticated scan', async () => {
      const tenant = await createTenant('alpha');
      await stockBarcode(tenant, '8901234567890');

      const response = await request(server)
        .get(lookupPath('8901234567890'))
        .set(COMPANY_HEADER, tenant.companyId);

      expect(response.status).toBe(401);
      expect(errorCode(response.body)).toBe(ErrorCode.AUTH_UNAUTHORIZED);
    });
  });

  // -------------------------------------------------------------------------
  // Barcode identity
  // -------------------------------------------------------------------------

  describe('a barcode is a string, not a number', () => {
    it('preserves a leading zero, and treats the code without it as different', async () => {
      const tenant = await createTenant('alpha');
      await stockBarcode(tenant, '0123456789012');

      const response = await scan(tenant, '0123456789012');

      expect(response.status).toBe(200);
      const { variant } = asLookup(successData(response.body));
      // Identical string, zero intact. Anything that round-tripped this through
      // a number — a JSON parse, an implicit conversion in the validation pipe,
      // a client's own "normalisation" — would hand back 123456789012.
      expect(variant['barcode']).toBe('0123456789012');
      expect(typeof variant['barcode']).toBe('string');
      expect(String(variant['barcode'])).toHaveLength(13);

      // ...and the same digits without the zero are a DIFFERENT identifier, so
      // the preservation above is not cosmetic.
      const shortened = await scan(tenant, '123456789012');
      expect(shortened.status).toBe(404);
      expect(errorCode(shortened.body)).toBe(ErrorCode.VARIANT_NOT_FOUND);

      const stored = await variantModel.findOne({ barcode: '0123456789012' }).lean().exec();
      expect(stored?.barcode).toBe('0123456789012');
    });

    it('lets two companies stock the SAME barcode, each resolving to its own', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');

      const inAlpha = await stockBarcode(
        alpha,
        '8901234567890',
        { sku: 'ALPHA-SCAN' },
        { articleNo: 'ALPHA-1', articleName: 'Alpha Runner' },
      );
      const inBeta = await stockBarcode(
        beta,
        '8901234567890',
        { sku: 'BETA-SCAN' },
        { articleNo: 'BETA-1', articleName: 'Beta Loafer' },
      );

      const alphaScan = await scan(alpha, '8901234567890');
      const betaScan = await scan(beta, '8901234567890');

      expect(alphaScan.status).toBe(200);
      expect(betaScan.status).toBe(200);

      const alphaResult = asLookup(successData(alphaScan.body));
      const betaResult = asLookup(successData(betaScan.body));

      expect(alphaResult.variant['id']).toBe(onlyVariant(inAlpha).id);
      expect(alphaResult.product['articleName']).toBe('Alpha Runner');
      expect(betaResult.variant['id']).toBe(onlyVariant(inBeta).id);
      expect(betaResult.product['articleName']).toBe('Beta Loafer');
      expect(alphaResult.variant['id']).not.toBe(betaResult.variant['id']);

      // Which is only possible because the unique index is COMPANY-scoped. A
      // globally unique barcode would have made the second write a duplicate —
      // and a manufacturer's EAN is on every retailer's shelf by design.
      await expect(
        variantModel.countDocuments({ barcode: '8901234567890' }).exec(),
      ).resolves.toBe(2);
    });
  });

  // -------------------------------------------------------------------------
  // Index and query plan
  // -------------------------------------------------------------------------

  describe('query plan', () => {
    /** Enough rows that a company-prefixed scan and a point lookup differ. */
    const SEEDED_VARIANTS = 600;
    const FIRST_BARCODE = 8_900_000_000_000;

    /**
     * Seeds one company's worth of barcoded variants, straight into the
     * collection.
     *
     * No HTTP and no real company document: this test asks the DATABASE which
     * index it picks, and going through the API would add several hundred
     * round trips without changing the answer.
     */
    async function seedForPlan(): Promise<{ company: Types.ObjectId; target: string }> {
      const company = new Types.ObjectId();
      const product = new Types.ObjectId();

      await variantModel.insertMany(
        Array.from({ length: SEEDED_VARIANTS }, (_unused, index) => ({
          company,
          product,
          sku: `PLAN-${String(index)}`,
          barcode: String(FIRST_BARCODE + index),
          isActive: true,
        })),
      );

      return { company, target: String(FIRST_BARCODE + 321) };
    }

    it('has the partial unique barcode index the lookup depends on', async () => {
      const indexes = await variantModel.collection.indexes();
      const barcodeIndex = indexes.find((index) => index.name === BARCODE_INDEX_NAME);

      expect(barcodeIndex).toBeDefined();
      expect(barcodeIndex?.unique).toBe(true);
      expect(barcodeIndex?.partialFilterExpression).toEqual({ barcode: { $type: 'string' } });
    });

    /**
     * THE REASON `findByBarcode` REPEATS THE PARTIAL FILTER IN ITS PREDICATE.
     *
     * `{ company, barcode: '890…' }` is the predicate anybody would write, and
     * it is the wrong one. MongoDB will only use a partial index when the query
     * PROVES the documents it wants are inside the index's filter, and an
     * equality against a string literal does not formally imply
     * `barcode: { $type: 'string' }`. So the planner drops
     * `company_1_barcode_1`, falls back to the `company` prefix of
     * `company_1_sku_1`, and reads every variant the company owns to find one.
     *
     * Writing `barcode: { $eq: x, $type: 'string' }` restates the filter, the
     * index becomes eligible, and the lookup is a single key and a single
     * document. Nothing was added to the schema — the existing index was always
     * enough; only the predicate was wrong.
     *
     * The negative control is the load-bearing half of this test. Without it,
     * somebody "simplifying" the redundant-looking `$type` would turn every
     * scan into a collection-sized read and no test would notice. Measured on
     * MongoDB 8.2.6 with 600 variants: 1 key / 1 doc with the `$type` clause,
     * 600 keys / 600 docs without it. `$exists: true` does not work either — it
     * proves the field is present, not that it is a string.
     */
    it('rides company_1_barcode_1 — and the naive predicate does not', async () => {
      const { company, target } = await seedForPlan();
      await expect(variantModel.countDocuments({ company }).exec()).resolves.toBe(
        SEEDED_VARIANTS,
      );

      const preferred: unknown = await variantModel
        .find({ company, barcode: { $eq: target, $type: 'string' } })
        .explain('executionStats');

      expect(findIndexName(winningPlan(preferred))).toBe(BARCODE_INDEX_NAME);
      expect(executionStat(preferred, 'nReturned')).toBe(1);
      expect(executionStat(preferred, 'totalDocsExamined')).toBeLessThanOrEqual(1);
      expect(executionStat(preferred, 'totalKeysExamined')).toBeLessThanOrEqual(1);

      // Negative control 1: the obvious predicate.
      const naive: unknown = await variantModel
        .find({ company, barcode: target })
        .explain('executionStats');

      expect(findIndexName(winningPlan(naive))).not.toBe(BARCODE_INDEX_NAME);
      expect(executionStat(naive, 'nReturned')).toBe(1);
      expect(executionStat(naive, 'totalDocsExamined')).toBeGreaterThan(1);

      // Negative control 2: the plausible-looking substitute for `$type`.
      const withExists: unknown = await variantModel
        .find({ company, barcode: { $eq: target, $exists: true } })
        .explain('executionStats');

      expect(findIndexName(winningPlan(withExists))).not.toBe(BARCODE_INDEX_NAME);
      expect(executionStat(withExists, 'totalDocsExamined')).toBeGreaterThan(1);

      // The gap, stated as a number rather than left implicit.
      expect(executionStat(naive, 'totalDocsExamined')).toBeGreaterThan(
        executionStat(preferred, 'totalDocsExamined') * 100,
      );
    });
  });
});

/** Narrows an already-validated payload for key inspection. */
function asRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) {
    throw new Error(`expected an object, received ${describeValue(value)}`);
  }
  return value;
}
