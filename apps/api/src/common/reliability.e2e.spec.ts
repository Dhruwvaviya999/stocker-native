import {
  type ArgumentMetadata,
  BadRequestException,
  type INestApplication,
  RequestMethod,
  ValidationPipe,
} from '@nestjs/common';
import { getConnectionToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Connection } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';

import { MAX_LIMIT, PaginationQueryDto, validationPipeOptions } from '@/common';

import { resolveRequestId } from './request-id';
import { assertTestDatabase, dropTestDatabase } from '@/testing/test-database';

/**
 * Request correlation, log hygiene and query bounds (sections 59-64).
 *
 * Runs against the real MongoDB in a database of its own, because the middleware
 * and the interceptor under test are global providers and only an assembled
 * application exercises them in the order they actually run.
 */
const TEST_DB_NAME = 'stocker_test_reliability';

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
  process.env.BCRYPT_ROUNDS = '10';
  // The suites register dozens of accounts from one address, which the real
  // registration limit refuses. The limiter is asserted for real in
  // `src/security/security.e2e.spec.ts`, which switches it back on.
  process.env.RATE_LIMIT_ENABLED = 'false';

}

applyTestEnvironment();

/* -------------------------------------------------------------------------- */
/* The sanitiser, on its own                                                  */
/* -------------------------------------------------------------------------- */

describe('resolveRequestId', () => {
  it('accepts a well-formed id from the client, so a trace spans both sides', () => {
    expect(resolveRequestId('a1b2c3d4e5f6a7b8')).toBe('a1b2c3d4e5f6a7b8');
    expect(resolveRequestId('client-req_42-abcd')).toBe('client-req_42-abcd');
  });

  it('refuses anything that could forge a log line', () => {
    // THE SECURITY-RELEVANT CASE. The value is printed verbatim, so a newline
    // would let a caller write a fabricated entry of their own, and an escape
    // sequence could rewrite the terminal of whoever reads the file.
    const forged = 'abcdefgh\n2026-01-01 ERROR admin deleted everything';
    expect(resolveRequestId(forged)).not.toBe(forged);
    expect(resolveRequestId(forged)).toMatch(/^[0-9a-f]{16}$/);

    expect(resolveRequestId('abcdefgh[31mred')).toMatch(/^[0-9a-f]{16}$/);
    expect(resolveRequestId('abcd efgh')).toMatch(/^[0-9a-f]{16}$/);
  });

  it('refuses a value long enough to bloat every log line', () => {
    expect(resolveRequestId('a'.repeat(500))).toMatch(/^[0-9a-f]{16}$/);
  });

  it('generates one for anything that is not a usable string', () => {
    for (const value of [undefined, null, 42, {}, '', 'short']) {
      expect(resolveRequestId(value)).toMatch(/^[0-9a-f]{16}$/);
    }
  });

  it('does not repeat itself', () => {
    const ids = new Set(Array.from({ length: 200 }, () => resolveRequestId(undefined)));
    expect(ids.size).toBe(200);
  });
});

/* -------------------------------------------------------------------------- */
/* The assembled application                                                  */
/* -------------------------------------------------------------------------- */

describe('reliability (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  let connection: Connection;

  beforeAll(async () => {
    const { AppModule } = await import('@/app.module');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.setGlobalPrefix('api/v1', { exclude: [{ path: 'health', method: RequestMethod.GET }] });
    await app.init();

    server = app.getHttpServer();
    connection = app.get<Connection>(getConnectionToken());
  });

  afterAll(async () => {
    await dropTestDatabase(connection);
    await app.close();
  });

  describe('request ids', () => {
    it('answers every request with one', async () => {
      const response = await request(server).get('/health').expect(200);

      expect(response.headers['x-request-id']).toMatch(/^[0-9a-f]{16}$/);
    });

    it('echoes the id the client chose, so both logs agree', async () => {
      const response = await request(server)
        .get('/health')
        .set('X-Request-Id', 'phone-abc123def456')
        .expect(200);

      expect(response.headers['x-request-id']).toBe('phone-abc123def456');
    });

    it('replaces an id that could forge a log entry', async () => {
      const response = await request(server)
        .get('/health')
        .set('X-Request-Id', 'abcdefgh;rm -rf /')
        .expect(200);

      expect(response.headers['x-request-id']).not.toContain('rm -rf');
      expect(response.headers['x-request-id']).toMatch(/^[0-9a-f]{16}$/);
    });

    it('puts the id on a failure, where somebody can quote it', async () => {
      const response = await request(server).get('/api/v1/products').expect(401);

      const body = response.body as { requestId?: string; error: { code: string } };
      expect(body.requestId).toBe(response.headers['x-request-id']);
      expect(typeof body.requestId).toBe('string');
    });

    it('gives two requests two different ids', async () => {
      const [first, second] = await Promise.all([
        request(server).get('/health'),
        request(server).get('/health'),
      ]);

      expect(first.headers['x-request-id']).not.toBe(second.headers['x-request-id']);
    });
  });

  describe('what a failure tells the client', () => {
    it('never leaks a stack trace or a driver message', async () => {
      const response = await request(server).get('/api/v1/products/not-an-object-id').expect(401);

      const text = JSON.stringify(response.body);
      expect(text).not.toMatch(/at \w+ \(/);
      expect(text).not.toMatch(/mongodb:\/\//i);
      expect(text).not.toMatch(/MongoServerError/);
      expect(text).not.toMatch(/node_modules/);
    });

    it('answers an unauthenticated request with a code, not an internal message', async () => {
      const response = await request(server).get('/api/v1/products').expect(401);

      const body = response.body as { success: boolean; error: { code: string; message: string } };
      expect(body.success).toBe(false);
      expect(body.error.code).toBeTruthy();
      expect(body.error.message).not.toContain('Error:');
    });
  });

  describe('query bounds', () => {
    /*
     * Asserted against the PIPE rather than through a route.
     *
     * The auth guard runs before the validation pipe, so an unauthenticated
     * request to a list endpoint is refused as 401 long before anybody looks at
     * `limit`. Exercising the real global pipe against the real DTO tests the
     * rule itself, without an authenticated fixture that would say nothing more.
     */
    const pipe = new ValidationPipe(validationPipeOptions);
    const metadata: ArgumentMetadata = { type: 'query', metatype: PaginationQueryDto };

    async function reject(value: unknown): Promise<void> {
      await expect(pipe.transform(value, metadata)).rejects.toBeInstanceOf(BadRequestException);
    }

    it('refuses a page size big enough to hurt', async () => {
      // Section 64, literally: a client must not be able to ask for a million
      // rows and make the database prove it cannot have them.
      await reject({ limit: 1_000_000 });
    });

    it('refuses a page size just over the ceiling', async () => {
      await reject({ limit: MAX_LIMIT + 1 });
    });

    it('accepts the ceiling itself', async () => {
      const result = (await pipe.transform({ limit: MAX_LIMIT }, metadata)) as PaginationQueryDto;
      expect(result.limit).toBe(MAX_LIMIT);
    });

    it('refuses a zero or negative page', async () => {
      await reject({ page: 0 });
      await reject({ page: -3 });
    });

    it('caps the limit low enough that a page is a phone screen, not a catalog', () => {
      expect(MAX_LIMIT).toBeLessThanOrEqual(100);
    });
  });
});
