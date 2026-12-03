import type { INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { type Connection, type Model, Types } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';

import { ErrorCode } from '@/common';
import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
} from '@/modules/companies/schemas/company-membership.schema';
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
import { createTestCompany, type TestCompanyMember } from '@/testing/test-identity';

const TEST_DB_NAME = 'stocker_test_catalog';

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

applyTestEnvironment();

const COMPANY_HEADER = 'X-Company-Id';

const ROUTES = {
  companies: '/api/v1/companies',
  categories: '/api/v1/categories',
  brands: '/api/v1/brands',
  products: '/api/v1/products',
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

interface PagePayload {
  items: unknown[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
    hasMore: boolean;
  };
}

function asPage(data: unknown): PagePayload {
  if (!isRecord(data) || !Array.isArray(data['items']) || !isRecord(data['meta'])) {
    throw new Error(`not a paginated payload: ${describeValue(data)}`);
  }
  const meta = data['meta'];
  for (const key of ['page', 'limit', 'total', 'totalPages'] as const) {
    if (typeof meta[key] !== 'number') {
      throw new Error(`pagination meta missing ${key}: ${describeValue(meta)}`);
    }
  }
  return {
    items: data['items'],
    meta: {
      page: meta['page'] as number,
      limit: meta['limit'] as number,
      total: meta['total'] as number,
      totalPages: meta['totalPages'] as number,
      hasMore: meta['hasMore'] === true,
    },
  };
}

interface ProductVariantPayload {
  id: string;
  sku: string;
  barcode?: string;
  size?: string;
  color?: string;
  sizeType: 'BIG' | 'SMALL';
  effectiveSellingPricePaise: number;
  effectivePurchasePricePaise: number;
  isActive: boolean;
}

interface ProductPayload {
  id: string;
  articleNo: string;
  articleName: string;
  baseSellingPricePaise: number;
  basePurchasePricePaise: number;
  isActive: boolean;
  variants: ProductVariantPayload[];
  brand: NamedEntity | null;
  category: NamedEntity | null;
}

function asProduct(data: unknown): ProductPayload {
  if (
    !isRecord(data) ||
    typeof data['id'] !== 'string' ||
    typeof data['articleNo'] !== 'string' ||
    !Array.isArray(data['variants'])
  ) {
    throw new Error(`not a product detail: ${describeValue(data)}`);
  }
  return data as unknown as ProductPayload;
}

function productNames(page: PagePayload): string[] {
  return page.items.map((item) => (isRecord(item) ? String(item['articleName']) : ''));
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

describe('Catalog: categories, brands, products and variants (e2e)', () => {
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

    // Several tests assert on the indexes themselves, and `autoIndex` races the
    // first queries; building them explicitly removes the flake.
    await Promise.all([
      categoryModel.syncIndexes(),
      brandModel.syncIndexes(),
      productModel.syncIndexes(),
      variantModel.syncIndexes(),
    ]);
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
    uniqueCounter += 1;
    const tenantCompany = await createTestCompany(app, {
      name: `${prefix} Retail ${String(uniqueCounter)}`,
      roles: [CompanyRole.MANAGER, CompanyRole.STAFF],
      adminName: `Catalog ${prefix}-admin`,
      memberNames: [`Catalog ${prefix}-manager`, `Catalog ${prefix}-staff`],
    });
    const companyId = tenantCompany.companyId;
    const admin = tenantCompany.admin;
    const [manager, staff] = tenantCompany.members as [TestCompanyMember, TestCompanyMember];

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
    variants?: Record<string, unknown>[];
    isActive?: boolean;
  }

  function productBody(
    category: NamedEntity,
    brand: NamedEntity,
    overrides: ProductOverrides = {},
  ): Record<string, unknown> {
    return {
      articleNo: overrides.articleNo ?? 'AIR-1024',
      articleName: overrides.articleName ?? 'Nike Air Max',
      brand: brand.id,
      category: category.id,
      basePurchasePricePaise: overrides.basePurchasePricePaise ?? 300000,
      baseSellingPricePaise: overrides.baseSellingPricePaise ?? 499900,
      unit: ProductUnit.PAIR,
      ...(overrides.variants === undefined ? {} : { variants: overrides.variants }),
      ...(overrides.isActive === undefined ? {} : { isActive: overrides.isActive }),
    };
  }

  async function createProduct(
    tenant: Tenant,
    category: NamedEntity,
    brand: NamedEntity,
    overrides: ProductOverrides = {},
  ): Promise<ProductPayload> {
    const response = await authed('post', ROUTES.products, tenant.admin, tenant.companyId).send(
      productBody(category, brand, overrides),
    );
    expect(response.status).toBe(201);
    return asProduct(successData(response.body));
  }

  // -------------------------------------------------------------------------
  // Categories
  // -------------------------------------------------------------------------

  describe('categories', () => {
    it('creates, reads back and lists a category', async () => {
      const tenant = await createTenant('alpha');

      const created = await createCategory(tenant, 'Shoes');
      expect(created.name).toBe('Shoes');
      expect(created.isActive).toBe(true);

      const fetched = await authed(
        'get',
        `${ROUTES.categories}/${created.id}`,
        tenant.staff,
        tenant.companyId,
      );
      expect(fetched.status).toBe(200);
      expect(asNamed(successData(fetched.body)).name).toBe('Shoes');

      const listed = await authed('get', ROUTES.categories, tenant.staff, tenant.companyId);
      expect(listed.status).toBe(200);
      expect(asPage(successData(listed.body)).meta.total).toBe(1);
    });

    it('refuses a duplicate name, whatever the casing', async () => {
      const tenant = await createTenant('alpha');
      await createCategory(tenant, 'Shoes');

      const response = await authed(
        'post',
        ROUTES.categories,
        tenant.admin,
        tenant.companyId,
      ).send({ name: 'SHOES' });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.CATEGORY_ALREADY_EXISTS);
      await expect(categoryModel.countDocuments({}).exec()).resolves.toBe(1);
    });

    it('lets two companies each have a category of the same name', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');

      const inAlpha = await createCategory(alpha, 'Shoes');
      const inBeta = await createCategory(beta, 'Shoes');

      // Uniqueness is per company, never global.
      expect(inAlpha.id).not.toBe(inBeta.id);
      await expect(categoryModel.countDocuments({ nameLower: 'shoes' }).exec()).resolves.toBe(2);
    });

    it('renames a category and refuses a rename onto a taken name', async () => {
      const tenant = await createTenant('alpha');
      const shoes = await createCategory(tenant, 'Shoes');
      await createCategory(tenant, 'Sandals');

      const renamed = await authed(
        'patch',
        `${ROUTES.categories}/${shoes.id}`,
        tenant.admin,
        tenant.companyId,
      ).send({ name: 'Footwear' });
      expect(renamed.status).toBe(200);
      expect(asNamed(successData(renamed.body)).name).toBe('Footwear');

      const clash = await authed(
        'patch',
        `${ROUTES.categories}/${shoes.id}`,
        tenant.admin,
        tenant.companyId,
      ).send({ name: 'Sandals' });
      expect(clash.status).toBe(409);
      expect(errorCode(clash.body)).toBe(ErrorCode.CATEGORY_ALREADY_EXISTS);
    });

    it('DELETE deactivates rather than removing', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');

      const response = await authed(
        'delete',
        `${ROUTES.categories}/${category.id}`,
        tenant.admin,
        tenant.companyId,
      );

      expect(response.status).toBe(200);
      expect(asNamed(successData(response.body)).isActive).toBe(false);
      // The row survives — records that point at it must keep resolving.
      const stored = await categoryModel.findById(category.id).exec();
      expect(stored).not.toBeNull();
      expect(stored?.isActive).toBe(false);
    });

    it('filters by status and searches by name', async () => {
      const tenant = await createTenant('alpha');
      const shoes = await createCategory(tenant, 'Shoes');
      await createCategory(tenant, 'Sandals');
      await authed('delete', `${ROUTES.categories}/${shoes.id}`, tenant.admin, tenant.companyId);

      const active = await authed(
        'get',
        `${ROUTES.categories}?isActive=true`,
        tenant.staff,
        tenant.companyId,
      );
      expect(asPage(successData(active.body)).meta.total).toBe(1);

      const search = await authed(
        'get',
        `${ROUTES.categories}?search=sand`,
        tenant.staff,
        tenant.companyId,
      );
      expect(asPage(successData(search.body)).meta.total).toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // Brands
  // -------------------------------------------------------------------------

  describe('brands', () => {
    it('creates, reads back and refuses a duplicate name', async () => {
      const tenant = await createTenant('alpha');

      const created = await createBrand(tenant, 'Nike');
      expect(created.name).toBe('Nike');

      const duplicate = await authed('post', ROUTES.brands, tenant.admin, tenant.companyId).send({
        name: 'nike',
      });
      expect(duplicate.status).toBe(409);
      expect(errorCode(duplicate.body)).toBe(ErrorCode.BRAND_ALREADY_EXISTS);
    });

    it('lets two companies each have a brand of the same name', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');

      await createBrand(alpha, 'Nike');
      await createBrand(beta, 'Nike');

      await expect(brandModel.countDocuments({ nameLower: 'nike' }).exec()).resolves.toBe(2);
    });

    it('DELETE deactivates rather than removing', async () => {
      const tenant = await createTenant('alpha');
      const brand = await createBrand(tenant, 'Nike');

      const response = await authed(
        'delete',
        `${ROUTES.brands}/${brand.id}`,
        tenant.admin,
        tenant.companyId,
      );

      expect(response.status).toBe(200);
      expect(asNamed(successData(response.body)).isActive).toBe(false);
      await expect(brandModel.countDocuments({}).exec()).resolves.toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // Products
  // -------------------------------------------------------------------------

  describe('products', () => {
    it('creates a product with variants and resolves their effective prices', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');

      const product = await createProduct(tenant, category, brand, {
        variants: [
          { size: '8', color: 'Black', barcode: '8901234567890' },
          { size: '9', color: 'Black', sellingPriceOverridePaise: 549900 },
        ],
      });

      expect(product.articleNo).toBe('AIR-1024');
      expect(product.brand?.name).toBe('Nike');
      expect(product.category?.name).toBe('Shoes');
      expect(product.variants).toHaveLength(2);

      // A variant with no override inherits the product's base price.
      const [first, second] = product.variants;
      expect(first?.effectiveSellingPricePaise).toBe(499900);
      // One with an override uses it, and the override is reported too.
      expect(second?.effectiveSellingPricePaise).toBe(549900);
      // Purchase price still inherits, because only selling was overridden.
      expect(second?.effectivePurchasePricePaise).toBe(300000);
    });

    it('generates an SKU for a variant that did not bring one', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');

      const product = await createProduct(tenant, category, brand, {
        variants: [{ size: '8', color: 'Dark Blue' }],
      });

      expect(product.variants[0]?.sku).toBe('AIR-1024-8-DARK-BLUE');
    });

    it('normalises the article number to uppercase', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');

      const product = await createProduct(tenant, category, brand, { articleNo: 'air-77' });

      expect(product.articleNo).toBe('AIR-77');
    });

    it('refuses a duplicate article number within the company', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      await createProduct(tenant, category, brand);

      const response = await authed('post', ROUTES.products, tenant.admin, tenant.companyId).send(
        productBody(category, brand, { articleName: 'Another' }),
      );

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.PRODUCT_ALREADY_EXISTS);
      await expect(productModel.countDocuments({}).exec()).resolves.toBe(1);
    });

    it('lets two companies use the same article number', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');

      await createProduct(
        alpha,
        await createCategory(alpha, 'Shoes'),
        await createBrand(alpha, 'Nike'),
      );
      await createProduct(
        beta,
        await createCategory(beta, 'Shoes'),
        await createBrand(beta, 'Nike'),
      );

      await expect(productModel.countDocuments({ articleNo: 'AIR-1024' }).exec()).resolves.toBe(2);
    });

    it('refuses an inactive category or brand', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      await authed('delete', `${ROUTES.categories}/${category.id}`, tenant.admin, tenant.companyId);

      const response = await authed('post', ROUTES.products, tenant.admin, tenant.companyId).send(
        productBody(category, brand),
      );

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.CATEGORY_INACTIVE);
    });

    it('deletes nothing when variant creation fails', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');

      // Two variants that resolve to the same SKU — caught before any write.
      const response = await authed('post', ROUTES.products, tenant.admin, tenant.companyId).send(
        productBody(category, brand, {
          variants: [
            { sku: 'DUP-1', size: '8', color: 'Black' },
            { sku: 'DUP-1', size: '9', color: 'Black' },
          ],
        }),
      );

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.VARIANT_SKU_EXISTS);
      // No half-created product left behind.
      await expect(productModel.countDocuments({}).exec()).resolves.toBe(0);
      await expect(variantModel.countDocuments({}).exec()).resolves.toBe(0);
    });

    it('updates catalog fields and reports the change', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      const product = await createProduct(tenant, category, brand);

      const response = await authed(
        'patch',
        `${ROUTES.products}/${product.id}`,
        tenant.manager,
        tenant.companyId,
      ).send({ articleName: 'Nike Air Max 90', baseSellingPricePaise: 599900 });

      expect(response.status).toBe(200);
      const updated = asProduct(successData(response.body));
      expect(updated.articleName).toBe('Nike Air Max 90');
      expect(updated.baseSellingPricePaise).toBe(599900);
    });

    it('DELETE deactivates a product rather than removing it', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      const product = await createProduct(tenant, category, brand);

      const response = await authed(
        'delete',
        `${ROUTES.products}/${product.id}`,
        tenant.admin,
        tenant.companyId,
      );

      expect(response.status).toBe(200);
      expect(asProduct(successData(response.body)).isActive).toBe(false);
      // A sold product must keep resolving for the records that point at it.
      await expect(productModel.countDocuments({}).exec()).resolves.toBe(1);

      const reactivated = await authed(
        'patch',
        `${ROUTES.products}/${product.id}/status`,
        tenant.admin,
        tenant.companyId,
      ).send({ isActive: true });
      expect(asProduct(successData(reactivated.body)).isActive).toBe(true);
    });

    it('stores no inventory quantity anywhere on a product', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      await createProduct(tenant, category, brand, { variants: [{ size: '8', color: 'Black' }] });

      // The Phase 4/5 boundary, asserted rather than merely intended.
      const storedProduct = await productModel.findOne({}).lean().exec();
      const storedVariant = await variantModel.findOne({}).lean().exec();

      for (const document of [storedProduct, storedVariant]) {
        const keys = Object.keys(document ?? {});
        expect(keys).not.toContain('stock');
        expect(keys).not.toContain('quantity');
        expect(keys).not.toContain('currentStock');
        expect(keys).not.toContain('availableQuantity');
      }
    });
  });

  // -------------------------------------------------------------------------
  // Variants
  // -------------------------------------------------------------------------

  describe('variants', () => {
    it('adds a variant to an existing product', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      const product = await createProduct(tenant, category, brand, {
        variants: [{ sku: 'AIR-8', size: '8', color: 'Black' }],
      });

      const response = await authed(
        'post',
        `${ROUTES.products}/${product.id}/variants`,
        tenant.manager,
        tenant.companyId,
      ).send({ sku: 'AIR-9', size: '9', color: 'Black', barcode: '8901234567891' });

      expect(response.status).toBe(201);
      expect(asProduct(successData(response.body)).variants).toHaveLength(2);
    });

    it('refuses a duplicate SKU within the company', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      const product = await createProduct(tenant, category, brand, {
        variants: [{ sku: 'AIR-8', size: '8', color: 'Black' }],
      });

      const response = await authed(
        'post',
        `${ROUTES.products}/${product.id}/variants`,
        tenant.manager,
        tenant.companyId,
      ).send({ sku: 'AIR-8', size: '9', color: 'Black' });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.VARIANT_SKU_EXISTS);
    });

    it('refuses a duplicate barcode within the company', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      const product = await createProduct(tenant, category, brand, {
        variants: [{ sku: 'AIR-8', size: '8', color: 'Black', barcode: '8901234567890' }],
      });

      const response = await authed(
        'post',
        `${ROUTES.products}/${product.id}/variants`,
        tenant.manager,
        tenant.companyId,
      ).send({ sku: 'AIR-9', size: '9', color: 'Black', barcode: '8901234567890' });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.VARIANT_BARCODE_EXISTS);
    });

    it('allows many variants with NO barcode — the partial index ignores them', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');

      // The exact case a plain unique index would break on: several documents
      // that all lack the field.
      const product = await createProduct(tenant, category, brand, {
        variants: [
          { size: '7', color: 'Black' },
          { size: '8', color: 'Black' },
          { size: '9', color: 'Black' },
        ],
      });

      expect(product.variants).toHaveLength(3);
      expect(product.variants.every((variant) => variant.barcode === undefined)).toBe(true);
    });

    it('updates a variant and deactivates it without deleting', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      const product = await createProduct(tenant, category, brand, {
        variants: [{ sku: 'AIR-8', size: '8', color: 'White' }],
      });
      const variantId = product.variants[0]!.id;

      const updated = await authed(
        'patch',
        `${ROUTES.products}/${product.id}/variants/${variantId}`,
        tenant.manager,
        tenant.companyId,
      ).send({ color: 'Black', sellingPriceOverridePaise: 529900 });
      expect(updated.status).toBe(200);
      expect(asProduct(successData(updated.body)).variants[0]?.effectiveSellingPricePaise).toBe(
        529900,
      );

      const removed = await authed(
        'delete',
        `${ROUTES.products}/${product.id}/variants/${variantId}`,
        tenant.admin,
        tenant.companyId,
      );
      expect(removed.status).toBe(200);
      expect(asProduct(successData(removed.body)).variants[0]?.isActive).toBe(false);
      // Its id is what Phase 5 will reference, so the row stays.
      await expect(variantModel.countDocuments({}).exec()).resolves.toBe(1);
    });

    it('will not act on a variant belonging to another product', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      const first = await createProduct(tenant, category, brand, {
        articleNo: 'AIR-1',
        variants: [{ sku: 'AIR-1-A', size: '8', color: 'Black' }],
      });
      const second = await createProduct(tenant, category, brand, {
        articleNo: 'AIR-2',
        variants: [{ sku: 'AIR-2-A', size: '8', color: 'Black' }],
      });

      // Same company, same permissions — only the product scoping stands here.
      const response = await authed(
        'patch',
        `${ROUTES.products}/${second.id}/variants/${first.variants[0]!.id}`,
        tenant.admin,
        tenant.companyId,
      ).send({ color: 'Hijacked' });

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.VARIANT_NOT_FOUND);
    });
  });

  // -------------------------------------------------------------------------
  // Variant identity: size + colour + size type
  // -------------------------------------------------------------------------

  describe('variant identity', () => {
    async function tenantWithTaxonomy(): Promise<{
      tenant: Tenant;
      category: NamedEntity;
      brand: NamedEntity;
    }> {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      return { tenant, category, brand };
    }

    function addVariant(tenant: Tenant, productId: string, body: Record<string, unknown>) {
      return authed(
        'post',
        `${ROUTES.products}/${productId}/variants`,
        tenant.admin,
        tenant.companyId,
      ).send(body);
    }

    function listProducts(tenant: Tenant, query: string) {
      return authed('get', `${ROUTES.products}?${query}`, tenant.staff, tenant.companyId);
    }

    it('requires size and colour for variants supplied with a product', async () => {
      const { tenant, category, brand } = await tenantWithTaxonomy();

      for (const variant of [{ size: '9' }, { color: 'Black' }, { size: '  ', color: 'Black' }]) {
        const response = await authed('post', ROUTES.products, tenant.admin, tenant.companyId).send(
          productBody(category, brand, { variants: [variant] }),
        );
        expect(response.status).toBe(400);
        expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
      }
      await expect(productModel.countDocuments({}).exec()).resolves.toBe(0);
    });

    it('requires size and colour when adding a variant', async () => {
      const { tenant, category, brand } = await tenantWithTaxonomy();
      const product = await createProduct(tenant, category, brand);

      const missingColor = await addVariant(tenant, product.id, { size: '9' });
      const missingSize = await addVariant(tenant, product.id, { color: 'Black' });

      expect(missingColor.status).toBe(400);
      expect(errorCode(missingColor.body)).toBe(ErrorCode.VALIDATION_ERROR);
      expect(missingSize.status).toBe(400);
      expect(errorCode(missingSize.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('normalises size to UPPERCASE and colour to Title Case, defaulting to BIG', async () => {
      const { tenant, category, brand } = await tenantWithTaxonomy();
      const product = await createProduct(tenant, category, brand, {
        variants: [
          { size: ' uk  9 ', color: 'black ' },
          { size: '8', color: 'dark  BLUE' },
        ],
      });

      const uk9 = product.variants.find((v) => v.size === 'UK 9');
      expect(uk9?.color).toBe('Black');
      expect(uk9?.sizeType).toBe('BIG');
      expect(product.variants.find((v) => v.size === '8')?.color).toBe('Dark Blue');

      const stored = await variantModel.find({ product: product.id }).lean().exec();
      expect(stored.map((v) => [v.size, v.color, v.sizeType]).sort()).toEqual([
        ['8', 'Dark Blue', 'BIG'],
        ['UK 9', 'Black', 'BIG'],
      ]);
    });

    it('allows SMALL alongside BIG of the same size and colour, with a -SMALL SKU', async () => {
      const { tenant, category, brand } = await tenantWithTaxonomy();
      const product = await createProduct(tenant, category, brand, {
        articleNo: 'AIR-77',
        variants: [
          { size: '9', color: 'Black' },
          { size: '9', color: 'Black', sizeType: 'SMALL' },
        ],
      });

      expect(product.variants.map((v) => [v.sku, v.sizeType]).sort()).toEqual([
        ['AIR-77-9-BLACK', 'BIG'],
        ['AIR-77-9-BLACK-SMALL', 'SMALL'],
      ]);
    });

    it('refuses an unknown sizeType', async () => {
      const { tenant, category, brand } = await tenantWithTaxonomy();
      const product = await createProduct(tenant, category, brand);

      const response = await addVariant(tenant, product.id, {
        size: '9',
        color: 'Black',
        sizeType: 'MEDIUM',
      });

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('refuses two identical variants in ONE request, however they are spelled', async () => {
      const { tenant, category, brand } = await tenantWithTaxonomy();

      const response = await authed('post', ROUTES.products, tenant.admin, tenant.companyId).send(
        productBody(category, brand, {
          variants: [
            { sku: 'A-1', size: '9', color: 'Black' },
            { sku: 'A-2', size: ' 9', color: 'black ' },
          ],
        }),
      );

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.VARIANT_ALREADY_EXISTS);
      await expect(productModel.countDocuments({}).exec()).resolves.toBe(0);
      await expect(variantModel.countDocuments({}).exec()).resolves.toBe(0);
    });

    it('refuses adding a variant that already exists on the product', async () => {
      const { tenant, category, brand } = await tenantWithTaxonomy();
      const product = await createProduct(tenant, category, brand, {
        variants: [{ size: '9', color: 'Black' }],
      });

      const response = await addVariant(tenant, product.id, {
        sku: 'OTHER-SKU',
        size: '9',
        color: 'BLACK ',
        sizeType: 'BIG',
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.VARIANT_ALREADY_EXISTS);
      await expect(variantModel.countDocuments({ product: product.id }).exec()).resolves.toBe(1);
    });

    it('allows the same size and colour on a DIFFERENT product', async () => {
      const { tenant, category, brand } = await tenantWithTaxonomy();
      await createProduct(tenant, category, brand, {
        articleNo: 'P-1',
        variants: [{ size: '9', color: 'Black' }],
      });
      const second = await createProduct(tenant, category, brand, {
        articleNo: 'P-2',
        variants: [{ size: '9', color: 'Black' }],
      });

      expect(second.variants).toHaveLength(1);
    });

    it('refuses an edit that moves a variant onto another variant identity', async () => {
      const { tenant, category, brand } = await tenantWithTaxonomy();
      const product = await createProduct(tenant, category, brand, {
        variants: [
          { size: '9', color: 'Black' },
          { size: '9', color: 'White' },
        ],
      });
      const white = product.variants.find((v) => v.color === 'White')!;
      const path = `${ROUTES.products}/${product.id}/variants/${white.id}`;

      const clash = await authed('patch', path, tenant.admin, tenant.companyId).send({
        color: 'black',
      });
      expect(clash.status).toBe(409);
      expect(errorCode(clash.body)).toBe(ErrorCode.VARIANT_ALREADY_EXISTS);

      // Changing the size type as well makes it a different variant — allowed.
      const toSmall = await authed('patch', path, tenant.admin, tenant.companyId).send({
        color: 'black',
        sizeType: 'SMALL',
      });
      expect(toSmall.status).toBe(200);
    });

    it('makes a LEGACY variant without colour supply one on its next edit', async () => {
      const { tenant, category, brand } = await tenantWithTaxonomy();
      const product = await createProduct(tenant, category, brand, {
        variants: [{ size: '9', color: 'Black' }],
      });
      const variantId = product.variants[0]!.id;
      await variantModel.collection.updateOne(
        { _id: new Types.ObjectId(variantId) },
        { $unset: { color: '', sizeType: '' } },
      );
      const path = `${ROUTES.products}/${product.id}/variants/${variantId}`;

      const priceOnly = await authed('patch', path, tenant.admin, tenant.companyId).send({
        sellingPriceOverridePaise: 529900,
      });
      expect(priceOnly.status).toBe(400);
      expect(errorCode(priceOnly.body)).toBe(ErrorCode.VALIDATION_ERROR);

      const completed = await authed('patch', path, tenant.admin, tenant.companyId).send({
        color: 'brown',
        sellingPriceOverridePaise: 529900,
      });
      expect(completed.status).toBe(200);

      const stored = await variantModel.findById(variantId).lean().exec();
      expect(stored?.color).toBe('Brown');
      expect(stored?.sizeType).toBe('BIG');
    });

    it('filters the product list by sizeType', async () => {
      const { tenant, category, brand } = await tenantWithTaxonomy();
      await createProduct(tenant, category, brand, {
        articleNo: 'ADULT-1',
        articleName: 'Adult Only',
        variants: [{ size: '9', color: 'Black' }],
      });
      await createProduct(tenant, category, brand, {
        articleNo: 'KIDS-1',
        articleName: 'Kids Shoe',
        variants: [{ size: '3', color: 'Red', sizeType: 'SMALL' }],
      });

      const small = await listProducts(tenant, 'sizeType=SMALL');
      const big = await listProducts(tenant, 'sizeType=BIG');
      const bad = await listProducts(tenant, 'sizeType=HUGE');

      expect(small.status).toBe(200);
      expect(productNames(asPage(successData(small.body)))).toEqual(['Kids Shoe']);
      expect(productNames(asPage(successData(big.body)))).toEqual(['Adult Only']);
      expect(bad.status).toBe(400);
    });

    it('enforces size + colour + size type uniqueness in the database', async () => {
      const indexes = await variantModel.collection.indexes();
      const identity = indexes.find((index) => index.name === 'variant_identity');

      expect(identity?.unique).toBe(true);
      expect(identity?.key).toEqual({ company: 1, product: 1, size: 1, color: 1, sizeType: 1 });
      expect(identity?.partialFilterExpression).toEqual({
        size: { $type: 'string' },
        color: { $type: 'string' },
        sizeType: { $type: 'string' },
      });
    });
  });

  // -------------------------------------------------------------------------
  // Search, filter, sort, pagination
  // -------------------------------------------------------------------------

  describe('listing', () => {
    async function seedCatalog(tenant: Tenant): Promise<void> {
      const shoes = await createCategory(tenant, 'Shoes');
      const sandals = await createCategory(tenant, 'Sandals');
      const nike = await createBrand(tenant, 'Nike');
      const bata = await createBrand(tenant, 'Bata');

      await createProduct(tenant, shoes, nike, {
        articleNo: 'AIR-1',
        articleName: 'Air Max',
        baseSellingPricePaise: 500000,
        variants: [{ sku: 'AIR-1-A', size: '8', color: 'Black', barcode: '1111111111111' }],
      });
      await createProduct(tenant, shoes, bata, {
        articleNo: 'BAT-1',
        articleName: 'Comfort Walk',
        baseSellingPricePaise: 100000,
      });
      await createProduct(tenant, sandals, bata, {
        articleNo: 'SAN-1',
        articleName: 'Beach Slide',
        baseSellingPricePaise: 250000,
      });
    }

    it('paginates and reports usable metadata', async () => {
      const tenant = await createTenant('alpha');
      await seedCatalog(tenant);

      const first = await authed(
        'get',
        `${ROUTES.products}?limit=2&page=1&sort=name_asc`,
        tenant.staff,
        tenant.companyId,
      );
      const page = asPage(successData(first.body));

      expect(page.items).toHaveLength(2);
      expect(page.meta).toMatchObject({ page: 1, limit: 2, total: 3, totalPages: 2, hasMore: true });

      const second = await authed(
        'get',
        `${ROUTES.products}?limit=2&page=2&sort=name_asc`,
        tenant.staff,
        tenant.companyId,
      );
      const secondPage = asPage(successData(second.body));
      expect(secondPage.items).toHaveLength(1);
      expect(secondPage.meta.hasMore).toBe(false);
    });

    it('refuses an abusive page size', async () => {
      const tenant = await createTenant('alpha');

      const response = await authed(
        'get',
        `${ROUTES.products}?limit=100000`,
        tenant.staff,
        tenant.companyId,
      );

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it.each([
      ['articleName', 'Comfort', 'Comfort Walk'],
      ['articleNo', 'SAN-1', 'Beach Slide'],
      ['brand name', 'Nike', 'Air Max'],
      ['category name', 'Sandals', 'Beach Slide'],
      ['variant SKU', 'AIR-1-A', 'Air Max'],
      ['variant barcode', '1111111111111', 'Air Max'],
    ])('searches by %s', async (_label, term, expected) => {
      const tenant = await createTenant('alpha');
      await seedCatalog(tenant);

      const response = await authed(
        'get',
        `${ROUTES.products}?search=${encodeURIComponent(term)}`,
        tenant.staff,
        tenant.companyId,
      );

      const page = asPage(successData(response.body));
      expect(productNames(page)).toContain(expected);
    });

    it('searches case-insensitively', async () => {
      const tenant = await createTenant('alpha');
      await seedCatalog(tenant);

      const response = await authed(
        'get',
        `${ROUTES.products}?search=comfort`,
        tenant.staff,
        tenant.companyId,
      );

      expect(productNames(asPage(successData(response.body)))).toContain('Comfort Walk');
    });

    it('treats a search term as literal text, not a pattern', async () => {
      const tenant = await createTenant('alpha');
      await seedCatalog(tenant);

      // Unescaped, `.*` would match the whole catalog.
      const response = await authed(
        'get',
        `${ROUTES.products}?search=${encodeURIComponent('.*')}`,
        tenant.staff,
        tenant.companyId,
      );

      expect(asPage(successData(response.body)).meta.total).toBe(0);
    });

    it('filters by category, brand, status and price range', async () => {
      const tenant = await createTenant('alpha');
      await seedCatalog(tenant);

      const listed = await authed('get', ROUTES.products, tenant.staff, tenant.companyId);
      const all = asPage(successData(listed.body));
      const airMax = all.items.find(
        (item) => isRecord(item) && item['articleName'] === 'Air Max',
      );
      const brandId = isRecord(airMax) && isRecord(airMax['brand']) ? airMax['brand']['id'] : '';
      const categoryId =
        isRecord(airMax) && isRecord(airMax['category']) ? airMax['category']['id'] : '';

      const byBrand = await authed(
        'get',
        `${ROUTES.products}?brand=${String(brandId)}`,
        tenant.staff,
        tenant.companyId,
      );
      expect(asPage(successData(byBrand.body)).meta.total).toBe(1);

      const byCategory = await authed(
        'get',
        `${ROUTES.products}?category=${String(categoryId)}`,
        tenant.staff,
        tenant.companyId,
      );
      expect(asPage(successData(byCategory.body)).meta.total).toBe(2);

      const byPrice = await authed(
        'get',
        `${ROUTES.products}?minPricePaise=200000&maxPricePaise=400000`,
        tenant.staff,
        tenant.companyId,
      );
      expect(productNames(asPage(successData(byPrice.body)))).toEqual(['Beach Slide']);
    });

    it('rejects an inverted price range', async () => {
      const tenant = await createTenant('alpha');

      const response = await authed(
        'get',
        `${ROUTES.products}?minPricePaise=500&maxPricePaise=100`,
        tenant.staff,
        tenant.companyId,
      );

      expect(response.status).toBe(400);
    });

    it.each([
      ['name_asc', ['Air Max', 'Beach Slide', 'Comfort Walk']],
      ['name_desc', ['Comfort Walk', 'Beach Slide', 'Air Max']],
      ['price_asc', ['Comfort Walk', 'Beach Slide', 'Air Max']],
      ['price_desc', ['Air Max', 'Beach Slide', 'Comfort Walk']],
    ])('sorts by %s', async (sort, expected) => {
      const tenant = await createTenant('alpha');
      await seedCatalog(tenant);

      const response = await authed(
        'get',
        `${ROUTES.products}?sort=${sort}`,
        tenant.staff,
        tenant.companyId,
      );

      expect(productNames(asPage(successData(response.body)))).toEqual(expected);
    });

    it('rejects a sort field that is not on the allowlist', async () => {
      const tenant = await createTenant('alpha');

      const response = await authed(
        'get',
        `${ROUTES.products}?sort=${encodeURIComponent('{"$where":"1"}')}`,
        tenant.staff,
        tenant.companyId,
      );

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('reads isActive=false as FALSE, not as a truthy string', async () => {
      const tenant = await createTenant('alpha');
      await seedCatalog(tenant);

      const listed = await authed('get', ROUTES.products, tenant.admin, tenant.companyId);
      const first = asPage(successData(listed.body)).items[0];
      const productId = isRecord(first) ? String(first['id']) : '';
      await authed('delete', `${ROUTES.products}/${productId}`, tenant.admin, tenant.companyId);

      const inactive = await authed(
        'get',
        `${ROUTES.products}?isActive=false`,
        tenant.staff,
        tenant.companyId,
      );
      const active = await authed(
        'get',
        `${ROUTES.products}?isActive=true`,
        tenant.staff,
        tenant.companyId,
      );

      // A live bug, caught only by an end-to-end run: the global
      // `enableImplicitConversion` truthy-casts the string 'false' to `true`
      // BEFORE any @Transform, so this filter silently returned the active
      // products. It validated cleanly and looked correct. See
      // BooleanQueryParam in catalog-request.dto.ts.
      expect(asPage(successData(inactive.body)).meta.total).toBe(1);
      expect(asPage(successData(active.body)).meta.total).toBe(2);
    });

    it('reads isActive=false on the taxonomy lists too', async () => {
      const tenant = await createTenant('alpha');
      const shoes = await createCategory(tenant, 'Shoes');
      await createCategory(tenant, 'Sandals');
      await authed('delete', `${ROUTES.categories}/${shoes.id}`, tenant.admin, tenant.companyId);

      const inactive = await authed(
        'get',
        `${ROUTES.categories}?isActive=false`,
        tenant.staff,
        tenant.companyId,
      );

      expect(asPage(successData(inactive.body)).meta.total).toBe(1);
    });

    it('ignores a MongoDB operator smuggled into a filter', async () => {
      const tenant = await createTenant('alpha');
      await seedCatalog(tenant);

      // `isActive[$ne]=null` would mean "everything" if the query object were
      // spread into the filter. It must fail validation instead.
      const response = await authed(
        'get',
        `${ROUTES.products}?isActive[$ne]=null`,
        tenant.staff,
        tenant.companyId,
      );

      expect(response.status).toBe(400);
    });

    it('returns a list row without its variants, but with a count', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      await createProduct(tenant, category, brand, {
        variants: [
          { size: '7', color: 'Black' },
          { size: '8', color: 'Black' },
        ],
      });

      const response = await authed('get', ROUTES.products, tenant.staff, tenant.companyId);
      const [row] = asPage(successData(response.body)).items;

      expect(isRecord(row) && row['variantCount']).toBe(2);
      // The rows a list renders must not drag every variant along with them.
      expect(isRecord(row) && 'variants' in row).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Permissions
  // -------------------------------------------------------------------------

  describe('permissions', () => {
    it('lets STAFF read the catalog', async () => {
      const tenant = await createTenant('alpha');
      await createCategory(tenant, 'Shoes');

      for (const path of [ROUTES.categories, ROUTES.brands, ROUTES.products]) {
        const response = await authed('get', path, tenant.staff, tenant.companyId);
        expect(response.status).toBe(200);
      }
    });

    it.each([
      ['a category', ROUTES.categories, { name: 'Sneaky' }],
      ['a brand', ROUTES.brands, { name: 'Sneaky' }],
    ])('refuses STAFF creating %s', async (_label, path, body) => {
      const tenant = await createTenant('alpha');

      const response = await authed('post', path, tenant.staff, tenant.companyId).send(body);

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });

    it('refuses STAFF creating or updating a product', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      const product = await createProduct(tenant, category, brand);

      const created = await authed('post', ROUTES.products, tenant.staff, tenant.companyId).send(
        productBody(category, brand, { articleNo: 'NEW-1' }),
      );
      expect(created.status).toBe(403);

      const updated = await authed(
        'patch',
        `${ROUTES.products}/${product.id}`,
        tenant.staff,
        tenant.companyId,
      ).send({ articleName: 'Hijacked' });
      expect(updated.status).toBe(403);

      const deactivated = await authed(
        'delete',
        `${ROUTES.products}/${product.id}`,
        tenant.staff,
        tenant.companyId,
      );
      expect(deactivated.status).toBe(403);
    });

    it('lets MANAGER create and update but not delete', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');

      const created = await authed('post', ROUTES.products, tenant.manager, tenant.companyId).send(
        productBody(category, brand),
      );
      expect(created.status).toBe(201);
      const product = asProduct(successData(created.body));

      const updated = await authed(
        'patch',
        `${ROUTES.products}/${product.id}`,
        tenant.manager,
        tenant.companyId,
      ).send({ articleName: 'Renamed' });
      expect(updated.status).toBe(200);

      // Deleting is the one catalog action that can orphan history.
      const deleted = await authed(
        'delete',
        `${ROUTES.products}/${product.id}`,
        tenant.manager,
        tenant.companyId,
      );
      expect(deleted.status).toBe(403);
      expect(errorCode(deleted.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });

    it('refuses a catalog request with no company context at all', async () => {
      const tenant = await createTenant('alpha');

      // No X-Company-Id header — the company-scoped permission is unreachable.
      const response = await authed('get', ROUTES.products, tenant.admin);

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });
  });

  // -------------------------------------------------------------------------
  // Tenant isolation
  // -------------------------------------------------------------------------

  describe('tenant isolation', () => {
    it('hides another company products from the list', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      await createProduct(
        alpha,
        await createCategory(alpha, 'Shoes'),
        await createBrand(alpha, 'Nike'),
        { articleName: 'Alpha Only' },
      );

      const response = await authed('get', ROUTES.products, beta.admin, beta.companyId);

      expect(asPage(successData(response.body)).meta.total).toBe(0);
      expect(response.text).not.toContain('Alpha Only');
    });

    it('denies READING another company product by id', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      const product = await createProduct(
        alpha,
        await createCategory(alpha, 'Shoes'),
        await createBrand(alpha, 'Nike'),
        { articleName: 'Alpha Only' },
      );

      const response = await authed(
        'get',
        `${ROUTES.products}/${product.id}`,
        beta.admin,
        beta.companyId,
      );

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.PRODUCT_NOT_FOUND);
      expect(response.text).not.toContain('Alpha Only');
    });

    it('denies UPDATING another company product', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      const product = await createProduct(
        alpha,
        await createCategory(alpha, 'Shoes'),
        await createBrand(alpha, 'Nike'),
      );

      const response = await authed(
        'patch',
        `${ROUTES.products}/${product.id}`,
        beta.admin,
        beta.companyId,
      ).send({ articleName: 'Taken Over' });

      expect(response.status).toBe(404);
      const stored = await productModel.findById(product.id).exec();
      expect(stored?.articleName).toBe('Nike Air Max');
    });

    it('denies DEACTIVATING another company product', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      const product = await createProduct(
        alpha,
        await createCategory(alpha, 'Shoes'),
        await createBrand(alpha, 'Nike'),
      );

      const response = await authed(
        'delete',
        `${ROUTES.products}/${product.id}`,
        beta.admin,
        beta.companyId,
      );

      expect(response.status).toBe(404);
      const stored = await productModel.findById(product.id).exec();
      expect(stored?.isActive).toBe(true);
    });

    it('denies a product referencing ANOTHER company category', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      const alphaCategory = await createCategory(alpha, 'Shoes');
      const betaBrand = await createBrand(beta, 'Nike');

      // Beta's admin, acting in beta, naming alpha's category.
      const response = await authed('post', ROUTES.products, beta.admin, beta.companyId).send(
        productBody(alphaCategory, betaBrand),
      );

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.CATEGORY_NOT_FOUND);
      await expect(productModel.countDocuments({}).exec()).resolves.toBe(0);
    });

    it('denies a product referencing ANOTHER company brand', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      const alphaBrand = await createBrand(alpha, 'Nike');
      const betaCategory = await createCategory(beta, 'Shoes');

      const response = await authed('post', ROUTES.products, beta.admin, beta.companyId).send(
        productBody(betaCategory, alphaBrand),
      );

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.BRAND_NOT_FOUND);
    });

    it('denies REPOINTING a product at another company brand', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      const alphaBrand = await createBrand(alpha, 'Nike');
      const product = await createProduct(
        beta,
        await createCategory(beta, 'Shoes'),
        await createBrand(beta, 'Bata'),
      );

      const response = await authed(
        'patch',
        `${ROUTES.products}/${product.id}`,
        beta.admin,
        beta.companyId,
      ).send({ brand: alphaBrand.id });

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.BRAND_NOT_FOUND);
    });

    it('denies reading another company category or brand', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      const category = await createCategory(alpha, 'Alpha Shoes');
      const brand = await createBrand(alpha, 'Alpha Nike');

      const categoryResponse = await authed(
        'get',
        `${ROUTES.categories}/${category.id}`,
        beta.admin,
        beta.companyId,
      );
      const brandResponse = await authed(
        'get',
        `${ROUTES.brands}/${brand.id}`,
        beta.admin,
        beta.companyId,
      );

      expect(categoryResponse.status).toBe(404);
      expect(brandResponse.status).toBe(404);
      expect(categoryResponse.text).not.toContain('Alpha Shoes');
      expect(brandResponse.text).not.toContain('Alpha Nike');
    });

    it('will not act on a variant belonging to another company', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      const alphaProduct = await createProduct(
        alpha,
        await createCategory(alpha, 'Shoes'),
        await createBrand(alpha, 'Nike'),
        { variants: [{ sku: 'ALPHA-1', size: '9', color: 'Black' }] },
      );
      const betaProduct = await createProduct(
        beta,
        await createCategory(beta, 'Shoes'),
        await createBrand(beta, 'Nike'),
        { variants: [{ sku: 'BETA-1', size: '9', color: 'Black' }] },
      );

      // Beta's own product path, alpha's variant id — the sharpest version.
      const response = await authed(
        'patch',
        `${ROUTES.products}/${betaProduct.id}/variants/${alphaProduct.variants[0]!.id}`,
        beta.admin,
        beta.companyId,
      ).send({ color: 'Hijacked' });

      expect(response.status).toBe(404);
      const stored = await variantModel.findById(alphaProduct.variants[0]!.id).exec();
      expect(stored?.color).toBe('Black');
    });

    it('scopes search to the caller company', async () => {
      const alpha = await createTenant('alpha');
      const beta = await createTenant('beta');
      await createProduct(
        alpha,
        await createCategory(alpha, 'Shoes'),
        await createBrand(alpha, 'Nike'),
        { articleName: 'Distinctive Alpha Shoe' },
      );

      const response = await authed(
        'get',
        `${ROUTES.products}?search=Distinctive`,
        beta.staff,
        beta.companyId,
      );

      expect(asPage(successData(response.body)).meta.total).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Storage and indexes
  // -------------------------------------------------------------------------

  describe('storage', () => {
    it('enforces the catalog uniqueness rules in the database', async () => {
      const categoryIndexes = await categoryModel.collection.indexes();
      const brandIndexes = await brandModel.collection.indexes();
      const productIndexes = await productModel.collection.indexes();
      const variantIndexes = await variantModel.collection.indexes();

      expect(
        categoryIndexes.some(
          (index) => index.key['company'] === 1 && index.key['nameLower'] === 1 && index.unique,
        ),
      ).toBe(true);
      expect(
        brandIndexes.some(
          (index) => index.key['company'] === 1 && index.key['nameLower'] === 1 && index.unique,
        ),
      ).toBe(true);
      expect(
        productIndexes.some(
          (index) => index.key['company'] === 1 && index.key['articleNo'] === 1 && index.unique,
        ),
      ).toBe(true);
      expect(
        variantIndexes.some(
          (index) => index.key['company'] === 1 && index.key['sku'] === 1 && index.unique,
        ),
      ).toBe(true);

      // The barcode index must be PARTIAL, or barcode-less variants collide.
      const barcodeIndex = variantIndexes.find(
        (index) => index.key['company'] === 1 && index.key['barcode'] === 1,
      );
      expect(barcodeIndex?.unique).toBe(true);
      expect(barcodeIndex?.partialFilterExpression).toBeDefined();
    });

    it('refuses a duplicate article number even when written directly', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      const created = await createProduct(tenant, category, brand);

      const existing = await productModel.findById(created.id).exec();
      if (existing === null) throw new Error('expected a product');

      // The index is the real guarantee, not the service's checks.
      await expect(
        productModel.create({
          company: existing.company,
          articleNo: existing.articleNo,
          articleName: 'Race winner',
          brand: existing.brand,
          category: existing.category,
          basePurchasePricePaise: 1,
          baseSellingPricePaise: 1,
          unit: ProductUnit.PIECE,
        }),
      ).rejects.toMatchObject({ code: 11000 });
    });

    it('stores prices as integer paise', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');
      await createProduct(tenant, category, brand, { baseSellingPricePaise: 19950 });

      const stored = await productModel.findOne({}).lean().exec();
      // ₹199.50 — exact, with no float anywhere near it.
      expect(stored?.baseSellingPricePaise).toBe(19950);
      expect(Number.isInteger(stored?.baseSellingPricePaise)).toBe(true);
    });

    it('rejects a fractional price', async () => {
      const tenant = await createTenant('alpha');
      const category = await createCategory(tenant, 'Shoes');
      const brand = await createBrand(tenant, 'Nike');

      const response = await authed('post', ROUTES.products, tenant.admin, tenant.companyId).send(
        productBody(category, brand, { baseSellingPricePaise: 199.5 }),
      );

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });
  });
});
