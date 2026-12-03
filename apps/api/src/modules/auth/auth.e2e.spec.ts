import { type INestApplication, RequestMethod } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import bcrypt from 'bcryptjs';
import type { Connection, Model } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';

import { ErrorCode } from '@/common';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';
import { UsersService } from '@/modules/users/users.service';
import { assertTestDatabase, dropTestDatabase } from '@/testing/test-database';
import { createTestSuperAdmin, type TestActor } from '@/testing/test-identity';

import { PasswordService } from './password.service';

/**
 * Runs against the real MongoDB at 127.0.0.1:27017, in a database of its own.
 * `stocker_test` is dropped in afterAll and every collection is emptied between
 * tests, so cases stay independent and development data is never in reach.
 */
const TEST_DB_NAME = 'stocker_test';

/*
 * Checked before anything connects. This suite pins its own name rather
 * than reading an override, but the assertion is what makes that a
 * guarantee rather than a convention — and it is the same guard the
 * teardown re-runs before dropping. See `src/testing/test-database.ts`.
 */
assertTestDatabase(TEST_DB_NAME);

/**
 * These MUST be assigned before `@/app.module` is loaded: `ConfigModule.forRoot()`
 * runs at module-evaluation time (it is an argument to the @Module decorator),
 * and that is when the env is validated and the config factory is registered.
 * `@nestjs/config` never overwrites a variable already present on process.env,
 * so these win over the developer's own .env — including MONGODB_DB_NAME, which
 * would otherwise redirect this suite at the development database.
 */
function applyTestEnvironment(): void {
  process.env.NODE_ENV = 'test';
  process.env.MONGODB_URI = `mongodb://127.0.0.1:27017/${TEST_DB_NAME}`;
  process.env.MONGODB_DB_NAME = TEST_DB_NAME;
  process.env.API_PREFIX = 'api/v1';
  process.env.CORS_ORIGINS = '*';
  // Dummy keys: long enough to pass validation, distinct as the architecture
  // requires, and worthless outside this process.
  process.env.JWT_ACCESS_SECRET = 'test-access-secret-0123456789-abcdefghijklmnop';
  process.env.JWT_REFRESH_SECRET = 'test-refresh-secret-0123456789-abcdefghijklmnop';
  process.env.JWT_ACCESS_TTL = '15m';
  process.env.JWT_REFRESH_TTL = '30d';
  // The lowest cost the config validator accepts. Production uses 12; the extra
  // four doublings would add minutes to a suite that hashes on nearly every test.
  process.env.BCRYPT_ROUNDS = '10';
  // The suites sign dozens of accounts in from one address, which the real
  // login limit refuses. The limiter is asserted for real in
  // `src/security/security.e2e.spec.ts`, which switches it back on.
  process.env.RATE_LIMIT_ENABLED = 'false';

}

applyTestEnvironment();

const ACCESS_TTL_SECONDS = 15 * 60;

/** API_PREFIX is pinned above, so these mirror the production paths exactly. */
const ROUTES = {
  register: '/api/v1/auth/register',
  login: '/api/v1/auth/login',
  platformLogin: '/api/v1/auth/platform/login',
  companies: '/api/v1/companies',
  refresh: '/api/v1/auth/refresh',
  logout: '/api/v1/auth/logout',
  me: '/api/v1/auth/me',
  health: '/health',
} as const;

const VALID_USER = {
  name: 'Ada Lovelace',
  email: 'user@example.com',
  password: 'Correct-Horse-9',
} as const;

const COMPANY_CODE = 'STEP';
const ADMIN_USERNAME = 'admin01';

// ---------------------------------------------------------------------------
// Wire-shape narrowing. supertest hands back an untyped body, so every response
// is validated into a real type before a single assertion runs — which makes
// these helpers a contract test in their own right.
// ---------------------------------------------------------------------------

interface AuthUserBody {
  id: string;
  name: string;
  email: string | null;
  /** Phase 3 renamed this from `role`; company authority lives on memberships. */
  globalRole: string;
  isActive: boolean;
}

interface AuthResponseBody {
  user: AuthUserBody;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

interface ErrorDetail {
  field: string;
  constraints: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function describeValue(value: unknown): string {
  return JSON.stringify(value) ?? String(value);
}

/** Unwraps the global ResponseInterceptor envelope, failing loudly otherwise. */
function successData(body: unknown): unknown {
  if (!isRecord(body) || body['success'] !== true || !('data' in body)) {
    throw new Error(`expected a success envelope, received ${describeValue(body)}`);
  }
  if (typeof body['timestamp'] !== 'string' || typeof body['path'] !== 'string') {
    throw new Error(`success envelope is missing timestamp/path: ${describeValue(body)}`);
  }
  return body['data'];
}

function errorDetails(raw: unknown): ErrorDetail[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.flatMap((entry): ErrorDetail[] => {
    if (!isRecord(entry) || typeof entry['field'] !== 'string') {
      return [];
    }
    const constraints = Array.isArray(entry['constraints'])
      ? entry['constraints'].filter((item): item is string => typeof item === 'string')
      : [];
    return [{ field: entry['field'], constraints }];
  });
}

interface ErrorBody {
  code: string;
  message: string;
  details: ErrorDetail[];
}

/** Unwraps the global AllExceptionsFilter envelope. */
function errorBody(body: unknown): ErrorBody {
  if (!isRecord(body) || body['success'] !== false) {
    throw new Error(`expected an error envelope, received ${describeValue(body)}`);
  }
  const error = body['error'];
  if (
    !isRecord(error) ||
    typeof error['code'] !== 'string' ||
    typeof error['message'] !== 'string'
  ) {
    throw new Error(`error envelope has no usable error object: ${describeValue(body)}`);
  }
  return {
    code: error['code'],
    message: error['message'],
    details: errorDetails(error['details']),
  };
}

function asAuthUser(data: unknown): AuthUserBody {
  if (
    !isRecord(data) ||
    typeof data['id'] !== 'string' ||
    typeof data['name'] !== 'string' ||
    (typeof data['email'] !== 'string' && data['email'] !== null) ||
    typeof data['globalRole'] !== 'string' ||
    typeof data['isActive'] !== 'boolean'
  ) {
    throw new Error(`not an AuthUser: ${describeValue(data)}`);
  }
  return {
    id: data['id'],
    name: data['name'],
    email: data['email'] as string | null,
    globalRole: data['globalRole'],
    isActive: data['isActive'],
  };
}

/**
 * `/auth/me` returns the caller PLUS their company context (Phase 3), so its
 * payload is no longer a bare AuthUser. Narrowing it here keeps the shape a
 * tested contract rather than an assumption.
 */
interface CurrentUserBody {
  user: AuthUserBody;
  companies: unknown[];
  activeCompany: unknown;
  permissions: string[];
}

function asCurrentUser(data: unknown): CurrentUserBody {
  if (
    !isRecord(data) ||
    !Array.isArray(data['companies']) ||
    !('activeCompany' in data) ||
    !Array.isArray(data['permissions'])
  ) {
    throw new Error(`not a CurrentUserView: ${describeValue(data)}`);
  }
  return {
    user: asAuthUser(data['user']),
    companies: data['companies'],
    activeCompany: data['activeCompany'],
    permissions: data['permissions'].filter((entry): entry is string => typeof entry === 'string'),
  };
}

function asAuthResponse(data: unknown): AuthResponseBody {
  if (
    !isRecord(data) ||
    typeof data['accessToken'] !== 'string' ||
    typeof data['refreshToken'] !== 'string' ||
    typeof data['expiresIn'] !== 'number'
  ) {
    throw new Error(`not an AuthResponse: ${describeValue(data)}`);
  }
  return {
    user: asAuthUser(data['user']),
    accessToken: data['accessToken'],
    refreshToken: data['refreshToken'],
    expiresIn: data['expiresIn'],
  };
}

/**
 * A JWT's `iat`/`exp` have one-second resolution, so two access tokens minted
 * for the same subject inside the same second are byte-identical. Waiting past
 * a second boundary is what makes "the refreshed token is a new one" a real
 * assertion instead of a coin flip.
 */
function waitForNextJwtSecond(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 1100));
}

describe('Authentication (e2e)', () => {
  jest.setTimeout(60_000);

  let app: INestApplication;
  let server: Server;
  let connection: Connection;
  let userModel: Model<UserDocument>;

  beforeAll(async () => {
    // Deferred so the env above is already in place — see applyTestEnvironment.
    const { AppModule } = await import('@/app.module');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    // `logger: false` only silences output; the APP_PIPE / APP_INTERCEPTOR /
    // APP_FILTER providers come from AppModule and are fully active.
    app = moduleRef.createNestApplication({ logger: false });

    // Mirrors main.ts, so the paths under test are the production paths.
    app.setGlobalPrefix('api/v1', {
      exclude: [{ path: 'health', method: RequestMethod.GET }],
    });

    await app.init();

    server = app.getHttpServer();
    connection = app.get<Connection>(getConnectionToken());
    userModel = app.get<Model<UserDocument>>(getModelToken(User.name));
  });

  afterAll(async () => {
    await dropTestDatabase(connection);
    await app.close();
  });

  beforeEach(async () => {
    const db = connection.db;
    if (!db) {
      throw new Error('the Mongoose connection has no database handle');
    }
    // Clears users and refresh_tokens (and anything else) without hard-coding
    // collection names the schemas are free to choose.
    const collections = await db.collections();
    await Promise.all(collections.map((collection) => collection.deleteMany({})));
  });

  // -------------------------------------------------------------------------
  // Helpers that speak HTTP
  // -------------------------------------------------------------------------

  let root: TestActor | undefined;

  beforeEach(() => {
    // Every collection is emptied between tests, so the platform account goes too.
    root = undefined;
  });

  /** The SUPER_ADMIN creates a company and its admin01 through the real endpoint. */
  async function createCompany(
    code: string = COMPANY_CODE,
    admin: Record<string, unknown> = VALID_USER,
  ): Promise<{ companyId: string; body: unknown; status: number }> {
    root ??= await createTestSuperAdmin(app);
    const response = await request(server)
      .post(ROUTES.companies)
      .set('Authorization', `Bearer ${root.token}`)
      .send({ name: `${code} Footwear`, code, admin });
    const data = response.status === 201 ? successData(response.body) : null;
    const company = isRecord(data) && isRecord(data['company']) ? data['company'] : {};
    return { companyId: String(company['id']), body: response.body, status: response.status };
  }

  async function login(
    companyCode: string,
    username: string,
    password: string,
  ): Promise<{ status: number; body: unknown; text: string }> {
    const response = await request(server)
      .post(ROUTES.login)
      .send({ companyCode, username, password });
    return { status: response.status, body: response.body, text: response.text };
  }

  async function platformLogin(
    identifier: string,
    password: string,
  ): Promise<{ status: number; body: unknown }> {
    const response = await request(server)
      .post(ROUTES.platformLogin)
      .send({ identifier, password });
    return { status: response.status, body: response.body };
  }

  /** STEP exists with admin01; signs admin01 in and returns the session. */
  async function registerFixture(): Promise<AuthResponseBody> {
    const created = await createCompany();
    expect(created.status).toBe(201);
    const response = await login(COMPANY_CODE, ADMIN_USERNAME, VALID_USER.password);
    expect(response.status).toBe(200);
    return asAuthResponse(successData(response.body));
  }

  async function refresh(refreshToken: string): Promise<{ status: number; body: unknown }> {
    const response = await request(server).post(ROUTES.refresh).send({ refreshToken });
    return { status: response.status, body: response.body };
  }

  async function logout(refreshToken: string): Promise<{ status: number; body: unknown }> {
    const response = await request(server).post(ROUTES.logout).send({ refreshToken });
    return { status: response.status, body: response.body };
  }

  async function me(
    accessToken?: string,
  ): Promise<{ status: number; body: unknown; text: string }> {
    const call = request(server).get(ROUTES.me);
    const response = await (accessToken === undefined
      ? call
      : call.set('Authorization', `Bearer ${accessToken}`));
    return { status: response.status, body: response.body, text: response.text };
  }

  async function findStoredUser(email: string): Promise<UserDocument> {
    const stored = await userModel.findOne({ email }).select('+passwordHash').exec();
    if (!stored) {
      throw new Error(`no stored user for ${email}`);
    }
    return stored;
  }

  /** A platform account written directly, as `grant:super-admin` does. */
  async function createPlatformAccount(input: {
    platformUsername?: string;
    email?: string;
    globalRole?: GlobalRole;
  }): Promise<void> {
    const passwordHash = await app.get(PasswordService).hash(VALID_USER.password);
    await app.get(UsersService).create({
      name: 'Platform Person',
      platformUsername: input.platformUsername,
      email: input.email,
      passwordHash,
      globalRole: input.globalRole ?? GlobalRole.SUPER_ADMIN,
    });
  }

  function companyOf(body: unknown): unknown {
    const data = successData(body);
    return isRecord(data) ? data['company'] : undefined;
  }

  // -------------------------------------------------------------------------
  // Registration is gone
  // -------------------------------------------------------------------------

  describe('POST /auth/register', () => {
    it('no longer exists: there is no public self-registration', async () => {
      const response = await request(server).post(ROUTES.register).send(VALID_USER);

      expect(response.status).toBe(404);
      expect(await userModel.countDocuments().exec()).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // Company login
  // -------------------------------------------------------------------------

  describe('POST /auth/login', () => {
    it('issues a token pair, names the company and records the sign-in', async () => {
      await createCompany();

      const response = await login(COMPANY_CODE, ADMIN_USERNAME, VALID_USER.password);

      expect(response.status).toBe(200);
      const data = asAuthResponse(successData(response.body));
      expect(data.user).toMatchObject({
        name: VALID_USER.name,
        email: VALID_USER.email,
        globalRole: GlobalRole.MEMBER,
        isActive: true,
      });
      expect(data.expiresIn).toBe(ACCESS_TTL_SECONDS);
      expect(companyOf(response.body)).toMatchObject({
        company: { code: COMPANY_CODE, isActive: true },
        role: 'ADMIN',
        username: ADMIN_USERNAME,
        isActive: true,
      });

      const stored = await findStoredUser(VALID_USER.email);
      expect(stored.lastLoginAt).toBeInstanceOf(Date);
      await expect(me(data.accessToken)).resolves.toMatchObject({ status: 200 });
    });

    it('normalises the company code to upper case and the username to lower case', async () => {
      await createCompany();

      const response = await login('  step ', ' ADMIN01 ', VALID_USER.password);

      expect(response.status).toBe(200);
    });

    it('never leaks password material, and stores only a bcrypt hash', async () => {
      await createCompany();

      const response = await login(COMPANY_CODE, ADMIN_USERNAME, VALID_USER.password);

      expect(response.text).not.toContain('passwordHash');
      expect(response.text).not.toContain(VALID_USER.password);
      const stored = await findStoredUser(VALID_USER.email);
      expect(stored.passwordHash).not.toBe(VALID_USER.password);
      await expect(bcrypt.compare(VALID_USER.password, stored.passwordHash)).resolves.toBe(true);
    });

    it('answers AUTH_COMPANY_NOT_FOUND for an unknown company code', async () => {
      await createCompany();

      const response = await login('NOPE', ADMIN_USERNAME, VALID_USER.password);

      expect(response.status).toBe(404);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_COMPANY_NOT_FOUND);
    });

    it('answers AUTH_COMPANY_INACTIVE for a suspended company', async () => {
      await createCompany();
      await connection
        .collection('companies')
        .updateOne({ code: COMPANY_CODE }, { $set: { isActive: false } });

      const response = await login(COMPANY_CODE, ADMIN_USERNAME, VALID_USER.password);

      expect(response.status).toBe(403);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_COMPANY_INACTIVE);
    });

    it('cannot enumerate usernames: unknown user and wrong password look identical', async () => {
      await createCompany();

      const unknown = await login(COMPANY_CODE, 'staff99', VALID_USER.password);
      const wrongPassword = await login(COMPANY_CODE, ADMIN_USERNAME, 'Wrong-Password-1');

      expect(unknown.status).toBe(401);
      expect(wrongPassword.status).toBe(401);
      const unknownError = errorBody(unknown.body);
      const wrongError = errorBody(wrongPassword.body);
      expect(unknownError.code).toBe(ErrorCode.AUTH_INVALID_CREDENTIALS);
      expect(wrongError.code).toBe(ErrorCode.AUTH_INVALID_CREDENTIALS);
      expect(unknownError.message).toBe(wrongError.message);
    });

    it('keeps the same username in two companies apart', async () => {
      await createCompany('STEP');
      await createCompany('OTHER', {
        ...VALID_USER,
        email: 'other@example.com',
        password: 'Other-Horse-9',
      });

      // admin01 exists in both, each with its own password.
      const crossed = await login('STEP', ADMIN_USERNAME, 'Other-Horse-9');
      const own = await login('OTHER', ADMIN_USERNAME, 'Other-Horse-9');

      expect(crossed.status).toBe(401);
      expect(own.status).toBe(200);
      expect(companyOf(own.body)).toMatchObject({ company: { code: 'OTHER' } });
    });

    it('refuses a deactivated account with AUTH_ACCOUNT_DISABLED', async () => {
      await createCompany();
      await userModel.updateOne({ email: VALID_USER.email }, { $set: { isActive: false } }).exec();

      const response = await login(COMPANY_CODE, ADMIN_USERNAME, VALID_USER.password);

      expect(response.status).toBe(403);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_ACCOUNT_DISABLED);
    });

    it('refuses a deactivated membership with AUTH_ACCOUNT_DISABLED', async () => {
      await createCompany();
      await connection
        .collection('company_memberships')
        .updateOne({ username: ADMIN_USERNAME }, { $set: { isActive: false } });

      const response = await login(COMPANY_CODE, ADMIN_USERNAME, VALID_USER.password);

      expect(response.status).toBe(403);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_ACCOUNT_DISABLED);
    });

    it('reports a disabled account only to someone who knows the password', async () => {
      await createCompany();
      await userModel.updateOne({ email: VALID_USER.email }, { $set: { isActive: false } }).exec();

      const response = await login(COMPANY_CODE, ADMIN_USERNAME, 'Wrong-Password-1');

      expect(response.status).toBe(401);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_INVALID_CREDENTIALS);
    });

    it('rejects a malformed body before touching the database', async () => {
      const response = await request(server)
        .post(ROUTES.login)
        .send({ username: ADMIN_USERNAME, password: VALID_USER.password });

      expect(response.status).toBe(400);
      const error = errorBody(response.body);
      expect(error.code).toBe(ErrorCode.VALIDATION_ERROR);
      expect(error.details.map((detail) => detail.field)).toContain('companyCode');
    });

    it('rejects the old email-based body', async () => {
      await createCompany();

      const response = await request(server)
        .post(ROUTES.login)
        .send({ email: VALID_USER.email, password: VALID_USER.password });

      expect(response.status).toBe(400);
    });
  });

  // -------------------------------------------------------------------------
  // Platform login
  // -------------------------------------------------------------------------

  describe('POST /auth/platform/login', () => {
    it('signs a SUPER_ADMIN in by platform username, in any case', async () => {
      await createPlatformAccount({ platformUsername: 'root' });

      const response = await platformLogin('ROOT', VALID_USER.password);

      expect(response.status).toBe(200);
      const data = asAuthResponse(successData(response.body));
      expect(data.user.globalRole).toBe(GlobalRole.SUPER_ADMIN);
      expect(companyOf(response.body)).toBeUndefined();
    });

    it('signs a SUPER_ADMIN in by email', async () => {
      await createPlatformAccount({ email: 'ops@example.com' });

      const response = await platformLogin('Ops@Example.com', VALID_USER.password);

      expect(response.status).toBe(200);
    });

    it('refuses a company user with AUTH_INVALID_CREDENTIALS, even with the right password', async () => {
      await createCompany();

      const response = await platformLogin(VALID_USER.email, VALID_USER.password);

      expect(response.status).toBe(401);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_INVALID_CREDENTIALS);
    });

    it('refuses a MEMBER platform account the same way', async () => {
      await createPlatformAccount({ platformUsername: 'notroot', globalRole: GlobalRole.MEMBER });

      const response = await platformLogin('notroot', VALID_USER.password);

      expect(response.status).toBe(401);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_INVALID_CREDENTIALS);
    });

    it('refuses a wrong password and an unknown identifier identically', async () => {
      await createPlatformAccount({ platformUsername: 'root' });

      const wrong = await platformLogin('root', 'Wrong-Password-1');
      const unknown = await platformLogin('nobody', VALID_USER.password);

      expect(errorBody(wrong.body).code).toBe(ErrorCode.AUTH_INVALID_CREDENTIALS);
      expect(errorBody(unknown.body).code).toBe(ErrorCode.AUTH_INVALID_CREDENTIALS);
      expect(errorBody(wrong.body).message).toBe(errorBody(unknown.body).message);
    });

    it('refuses a deactivated SUPER_ADMIN with AUTH_ACCOUNT_DISABLED', async () => {
      await createPlatformAccount({ platformUsername: 'root' });
      await userModel
        .updateOne({ platformUsername: 'root' }, { $set: { isActive: false } })
        .exec();

      const response = await platformLogin('root', VALID_USER.password);

      expect(response.status).toBe(403);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_ACCOUNT_DISABLED);
    });
  });

  // -------------------------------------------------------------------------
  // Session endpoints (behaviour unchanged by the login rework)
  // -------------------------------------------------------------------------

  describe('GET /auth/me', () => {
    it('rejects a request with no Authorization header', async () => {
      const response = await me();

      expect(response.status).toBe(401);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_UNAUTHORIZED);
    });

    it('rejects a garbage token', async () => {
      const response = await me('not.a.jwt');

      expect(response.status).toBe(401);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_UNAUTHORIZED);
    });

    it('rejects a refresh token presented as a bearer token', async () => {
      const session = await registerFixture();

      // Proves the two token types are signed with different keys: a refresh
      // token must be worthless anywhere except /auth/refresh.
      const response = await me(session.refreshToken);

      expect(response.status).toBe(401);
    });

    it('returns the caller and nothing else', async () => {
      const session = await registerFixture();

      const response = await me(session.accessToken);

      expect(response.status).toBe(200);

      const current = asCurrentUser(successData(response.body));
      expect(current.user).toEqual(session.user);
      expect(current.companies).toEqual([
        expect.objectContaining({
          username: ADMIN_USERNAME,
          company: expect.objectContaining({ code: COMPANY_CODE }),
        }),
      ]);
      expect(response.text).not.toContain('passwordHash');
      expect(response.text).not.toContain(VALID_USER.password);
      // Company context is reported, but no refresh-token material rides along.
      expect(response.text).not.toContain('refreshToken');
    });

    it('stops accepting a still-valid token once the user is deactivated', async () => {
      const session = await registerFixture();
      await expect(me(session.accessToken)).resolves.toMatchObject({ status: 200 });

      await userModel.updateOne({ email: VALID_USER.email }, { $set: { isActive: false } }).exec();

      // The token itself is untouched and unexpired; only the per-request
      // database lookup in JwtStrategy can catch this.
      const response = await me(session.accessToken);

      expect(response.status).not.toBe(200);
      expect([ErrorCode.AUTH_ACCOUNT_DISABLED, ErrorCode.AUTH_UNAUTHORIZED]).toContain(
        errorBody(response.body).code,
      );
    });
  });

  // -------------------------------------------------------------------------
  // Refresh, rotation and replay
  // -------------------------------------------------------------------------

  describe('POST /auth/refresh', () => {
    it('returns a brand-new access and refresh token', async () => {
      const session = await registerFixture();
      await waitForNextJwtSecond();

      const response = await refresh(session.refreshToken);

      expect(response.status).toBe(200);

      const data = asAuthResponse(successData(response.body));
      expect(data.accessToken).not.toBe(session.accessToken);
      expect(data.refreshToken).not.toBe(session.refreshToken);
      expect(data.user.id).toBe(session.user.id);
      expect(data.expiresIn).toBe(ACCESS_TTL_SECONDS);

      // The new access token is immediately usable.
      await expect(me(data.accessToken)).resolves.toMatchObject({ status: 200 });
    });

    it('rejects a garbage refresh token with AUTH_REFRESH_INVALID', async () => {
      const response = await refresh('not-a-real-refresh-token');

      expect(response.status).toBe(401);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_REFRESH_INVALID);
    });

    it('rejects an access token presented as a refresh token', async () => {
      const session = await registerFixture();

      const response = await refresh(session.accessToken);

      expect(response.status).toBe(401);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_REFRESH_INVALID);
    });

    it('rotates: the consumed refresh token stops working', async () => {
      const session = await registerFixture();

      const rotated = await refresh(session.refreshToken);
      expect(rotated.status).toBe(200);

      const reused = await refresh(session.refreshToken);

      expect(reused.status).toBe(401);
      expect(errorBody(reused.body).code).toBe(ErrorCode.AUTH_REFRESH_INVALID);
    });

    it('detects replay: reusing a rotated token kills the whole family', async () => {
      const session = await registerFixture();

      // Legitimate rotation. In the theft scenario this is the attacker, and
      // `first` is the pair they now hold.
      const first = asAuthResponse(successData((await refresh(session.refreshToken)).body));
      await expect(me(first.accessToken)).resolves.toMatchObject({ status: 200 });

      // The real user then presents the token they still have — already
      // consumed, so this is the replay signal.
      const replay = await refresh(session.refreshToken);
      expect(replay.status).toBe(401);
      expect(errorBody(replay.body).code).toBe(ErrorCode.AUTH_REFRESH_INVALID);

      // The whole family is revoked, so the token handed out by the first
      // refresh is dead too — this is what evicts the thief.
      const afterReplay = await refresh(first.refreshToken);
      expect(afterReplay.status).toBe(401);
      expect(errorBody(afterReplay.body).code).toBe(ErrorCode.AUTH_REFRESH_INVALID);
    });

    it('keeps separate sessions independent', async () => {
      const first = await registerFixture();
      const second = asAuthResponse(
        successData((await login(COMPANY_CODE, ADMIN_USERNAME, VALID_USER.password)).body),
      );

      // Burning the first session's family must not sign the second one out.
      await refresh(first.refreshToken);
      await refresh(first.refreshToken);

      const stillValid = await refresh(second.refreshToken);
      expect(stillValid.status).toBe(200);
    });
  });

  // -------------------------------------------------------------------------
  // Logout
  // -------------------------------------------------------------------------

  describe('POST /auth/logout', () => {
    it('revokes the presented refresh token', async () => {
      const session = await registerFixture();

      const response = await logout(session.refreshToken);
      expect(response.status).toBe(200);
      expect(successData(response.body)).toBeNull();

      const afterLogout = await refresh(session.refreshToken);
      expect(afterLogout.status).toBe(401);
      expect(errorBody(afterLogout.body).code).toBe(ErrorCode.AUTH_REFRESH_INVALID);
    });

    it('is idempotent and never fails on an unknown token', async () => {
      const session = await registerFixture();

      const first = await logout(session.refreshToken);
      const second = await logout(session.refreshToken);
      const garbage = await logout('not-a-real-refresh-token');

      for (const response of [first, second, garbage]) {
        // Logout is the one call a client makes while already in trouble;
        // failing it would strand a user in a session they cannot end.
        expect(response.status).toBe(200);
        expect(successData(response.body)).toBeNull();
      }
    });

    it('leaves the access token alone until it expires', async () => {
      const session = await registerFixture();

      await logout(session.refreshToken);

      // Documented consequence of stateless access tokens: revocation is
      // bounded by JWT_ACCESS_TTL, which is why that TTL is kept short.
      await expect(me(session.accessToken)).resolves.toMatchObject({ status: 200 });
    });
  });

  // -------------------------------------------------------------------------
  // The global guard must not swallow the probe
  // -------------------------------------------------------------------------

  describe('GET /health', () => {
    it('stays reachable without credentials', async () => {
      const response = await request(server).get(ROUTES.health);

      expect(response.status).toBe(200);
      expect(successData(response.body)).not.toBeNull();
    });
  });
});
