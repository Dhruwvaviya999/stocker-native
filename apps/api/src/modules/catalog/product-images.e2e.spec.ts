import type { INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types, type Connection, type Model } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';

import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import { assertTestDatabase, dropTestDatabase } from '@/testing/test-database';
import {
  createTestCompany,
  type TestCompanyMember,
} from '@/testing/test-identity';

import { ProductUnit } from './enums/product-unit.enum';
import { signCloudinaryParams } from './product-image-upload.service';
import { Product, type ProductDocument } from './schemas/product.schema';

/**
 * Product photo upload tickets and how saved images keep their storage key.
 *
 * Its own database, like every catalog suite, so the files are independent
 * whatever order Jest picks. Nothing here needs a transaction.
 */
const TEST_DB_NAME = 'stocker_test_product_images';
assertTestDatabase(TEST_DB_NAME);

const CLOUD_NAME = 'stocker-test';
const API_KEY = '111122223333444';
const API_SECRET = 'test-cloudinary-secret';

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
  process.env.RATE_LIMIT_ENABLED = 'false';
  // Set explicitly, so a developer's own `.env` cannot change what this tests.
  process.env.CLOUDINARY_URL = `cloudinary://${API_KEY}:${API_SECRET}@${CLOUD_NAME}`;
}

// Before anything imports the app module.
applyTestEnvironment();

const COMPANY_HEADER = 'X-Company-Id';
const ROUTES = {
  categories: '/api/v1/categories',
  brands: '/api/v1/brands',
  products: '/api/v1/products',
  imageUploads: '/api/v1/products/image-uploads',
} as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function successData(body: unknown): Record<string, unknown> {
  if (!isRecord(body) || body['success'] !== true || !isRecord(body['data'])) {
    throw new Error(`expected a success envelope, received ${JSON.stringify(body)}`);
  }
  return body['data'];
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new Error(`${key} is not a string`);
  return value;
}

interface Tenant {
  companyId: string;
  admin: TestCompanyMember;
  manager: TestCompanyMember;
  staff: TestCompanyMember;
}

describe('Product images (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  let connection: Connection;
  let productModel: Model<ProductDocument>;

  beforeAll(async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppModule } = require('@/app.module') as typeof import('@/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1', { exclude: [] });
    await app.init();

    server = app.getHttpServer() as Server;
    connection = app.get<Connection>(getConnectionToken());
    productModel = app.get(getModelToken(Product.name));
  }, 60_000);

  afterAll(async () => {
    await dropTestDatabase(connection);
    await app.close();
  });

  let counter = 0;

  async function createTenant(): Promise<Tenant> {
    counter += 1;
    const company = await createTestCompany(app, {
      name: `Images Retail ${String(counter)}`,
      roles: [CompanyRole.MANAGER, CompanyRole.STAFF],
      adminName: 'Images admin',
      memberNames: ['Images manager', 'Images staff'],
    });
    const [manager, staff] = company.members as [TestCompanyMember, TestCompanyMember];
    return { companyId: company.companyId, admin: company.admin, manager, staff };
  }

  function authed(
    method: 'get' | 'post' | 'patch',
    path: string,
    actor: TestCompanyMember,
    tenant: Tenant,
  ) {
    return request(server)
      [method](path)
      .set('Authorization', `Bearer ${actor.token}`)
      .set(COMPANY_HEADER, tenant.companyId);
  }

  async function createProduct(tenant: Tenant, images: Record<string, unknown>[]): Promise<string> {
    counter += 1;
    const category = await authed('post', ROUTES.categories, tenant.admin, tenant).send({
      name: `Shoes ${String(counter)}`,
    });
    const brand = await authed('post', ROUTES.brands, tenant.admin, tenant).send({
      name: `Brand ${String(counter)}`,
    });
    const response = await authed('post', ROUTES.products, tenant.admin, tenant).send({
      articleNo: `IMG-${String(counter)}`,
      articleName: 'Runner',
      brand: stringField(successData(brand.body), 'id'),
      category: stringField(successData(category.body), 'id'),
      basePurchasePricePaise: 30000,
      baseSellingPricePaise: 50000,
      unit: ProductUnit.PAIR,
      images,
    });
    expect(response.status).toBe(201);
    return stringField(successData(response.body), 'id');
  }

  describe('POST /products/image-uploads', () => {
    it('issues ADMIN and MANAGER a signed ticket inside their company folder', async () => {
      const tenant = await createTenant();

      for (const actor of [tenant.admin, tenant.manager]) {
        const response = await authed('post', ROUTES.imageUploads, actor, tenant).send({});
        expect(response.status).toBe(201);

        const ticket = successData(response.body);
        expect(ticket['uploadUrl']).toBe(
          `https://api.cloudinary.com/v1_1/${CLOUD_NAME}/image/upload`,
        );
        expect(ticket['fileField']).toBe('file');
        const storageKey = stringField(ticket, 'storageKey');
        expect(storageKey.startsWith(`stocker/${tenant.companyId}/products/`)).toBe(true);

        const fields = ticket['fields'];
        if (!isRecord(fields)) throw new Error('fields is not an object');
        const { signature, api_key: apiKey, ...signed } = fields as Record<string, string>;
        expect(apiKey).toBe(API_KEY);
        expect(signed['public_id']).toBe(storageKey);
        expect(signature).toBe(signCloudinaryParams(signed, API_SECRET));
        expect(JSON.stringify(response.body)).not.toContain(API_SECRET);
      }
    });

    it('refuses STAFF, who cannot change products', async () => {
      const tenant = await createTenant();
      const response = await authed('post', ROUTES.imageUploads, tenant.staff, tenant).send({});
      expect(response.status).toBe(403);
    });

    it('requires a company', async () => {
      const tenant = await createTenant();
      const response = await request(server)
        .post(ROUTES.imageUploads)
        .set('Authorization', `Bearer ${tenant.admin.token}`)
        .send({});
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });
  });

  describe('saving uploaded images', () => {
    it('keeps the storage key when a client resends the images it was shown', async () => {
      const tenant = await createTenant();
      const front = 'https://res.cloudinary.com/stocker-test/image/upload/v1/front.jpg';
      const back = 'https://res.cloudinary.com/stocker-test/image/upload/v1/back.jpg';
      const productId = await createProduct(tenant, [
        { url: front, storageKey: 'stocker/x/products/front', width: 800, height: 600 },
      ]);

      // The view hides storageKey, so this is exactly what an editing client
      // sends back: the shown image as it was, plus a new upload with its key.
      const response = await authed('patch', `${ROUTES.products}/${productId}`, tenant.manager, tenant)
        .send({
          images: [
            { url: front, width: 800, height: 600 },
            { url: back, storageKey: 'stocker/x/products/back' },
          ],
        });
      expect(response.status).toBe(200);
      expect(JSON.stringify(response.body)).not.toContain('storageKey');

      const stored = await productModel.findById(productId).lean().exec();
      expect(stored?.images.map((image) => [image.url, image.storageKey])).toEqual([
        [front, 'stocker/x/products/front'],
        [back, 'stocker/x/products/back'],
      ]);
    });

    it('records an image change in the audit trail, and a resend as nothing', async () => {
      const tenant = await createTenant();
      const front = 'https://res.cloudinary.com/stocker-test/image/upload/v1/front.jpg';
      const productId = await createProduct(tenant, [{ url: front }]);
      const audits = connection.collection('audit_logs');
      const updates = () =>
        audits
          .find({
            action: AuditAction.PRODUCT_UPDATED,
            targetId: { $in: [productId, new Types.ObjectId(productId)] },
          })
          .toArray();

      await authed('patch', `${ROUTES.products}/${productId}`, tenant.admin, tenant)
        .send({ images: [{ url: front }] })
        .expect(200);
      expect(await updates()).toHaveLength(0);

      await authed('patch', `${ROUTES.products}/${productId}`, tenant.admin, tenant)
        .send({ images: [] })
        .expect(200);
      const recorded = await updates();
      expect(recorded).toHaveLength(1);
      expect(recorded[0]?.['metadata']).toMatchObject({ changed: ['images'] });
    });
  });
});
