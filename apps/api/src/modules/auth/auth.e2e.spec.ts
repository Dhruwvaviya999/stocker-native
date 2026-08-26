import { type INestApplication, RequestMethod } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import bcrypt from 'bcryptjs';
import type { Connection, Model } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';

import { ErrorCode } from '@/common';
import { DEFAULT_GLOBAL_ROLE, GlobalRole } from '@/modules/users/enums/global-role.enum';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';
import { assertTestDatabase, dropTestDatabase } from '@/testing/test-database';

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
  // The suites register dozens of accounts from one address, which the real
  // registration limit refuses. The limiter is asserted for real in
  // `src/security/security.e2e.spec.ts`, which switches it back on.
  process.env.RATE_LIMIT_ENABLED = 'false';

}

applyTestEnvironment();

const ACCESS_TTL_SECONDS = 15 * 60;

/** API_PREFIX is pinned above, so these mirror the production paths exactly. */
const ROUTES = {
  register: '/api/v1/auth/register',
  login: '/api/v1/auth/login',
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

/** The same address as VALID_USER.email, written in another case. */
const SAME_EMAIL_OTHER_CASE = 'USER@Example.com';

// ---------------------------------------------------------------------------
// Wire-shape narrowing. supertest hands back an untyped body, so every response
// is validated into a real type before a single assertion runs — which makes
// these helpers a contract test in their own right.
// ---------------------------------------------------------------------------

interface AuthUserBody {
  id: string;
  name: string;
  email: string;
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
    typeof data['email'] !== 'string' ||
    typeof data['globalRole'] !== 'string' ||
    typeof data['isActive'] !== 'boolean'
  ) {
    throw new Error(`not an AuthUser: ${describeValue(data)}`);
  }
  return {
    id: data['id'],
    name: data['name'],
    email: data['email'],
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

  async function register(
    body: Record<string, unknown> = VALID_USER,
  ): Promise<{ status: number; body: unknown; text: string }> {
    const response = await request(server).post(ROUTES.register).send(body);
    return { status: response.status, body: response.body, text: response.text };
  }

  async function registerFixture(): Promise<AuthResponseBody> {
    const response = await register();
    expect(response.status).toBe(201);
    return asAuthResponse(successData(response.body));
  }

  async function login(
    email: string,
    password: string,
  ): Promise<{ status: number; body: unknown }> {
    const response = await request(server).post(ROUTES.login).send({ email, password });
    return { status: response.status, body: response.body };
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

  // -------------------------------------------------------------------------
  // Registration
  // -------------------------------------------------------------------------

  describe('POST /auth/register', () => {
    it('creates the account and returns the user with both tokens', async () => {
      const response = await register();

      expect(response.status).toBe(201);

      const data = asAuthResponse(successData(response.body));
      expect(data.user.id).not.toHaveLength(0);
      expect(data.user.name).toBe(VALID_USER.name);
      expect(data.user.email).toBe(VALID_USER.email);
      expect(data.user.isActive).toBe(true);
      expect(data.accessToken).not.toBe(data.refreshToken);
      expect(data.expiresIn).toBe(ACCESS_TTL_SECONDS);
    });

    it('never leaks password material in the response body', async () => {
      const response = await register();

      // Asserted on the raw serialised payload: a nested or renamed field would
      // still be caught, unlike a property-by-property check.
      expect(response.text).not.toContain('passwordHash');
      expect(response.text).not.toContain(VALID_USER.password);
      expect(response.text.toLowerCase()).not.toContain('password');
    });

    it('stores a bcrypt hash, never the plaintext password', async () => {
      await registerFixture();

      const stored = await findStoredUser(VALID_USER.email);

      expect(stored.passwordHash).not.toBe(VALID_USER.password);
      expect(stored.passwordHash.length).toBeGreaterThan(VALID_USER.password.length);
      await expect(bcrypt.compare(VALID_USER.password, stored.passwordHash)).resolves.toBe(true);
      await expect(bcrypt.compare('not-the-password', stored.passwordHash)).resolves.toBe(false);
    });

    it('assigns the default global role, which is MEMBER, and no company', async () => {
      const data = await registerFixture();

      expect(DEFAULT_GLOBAL_ROLE).toBe(GlobalRole.MEMBER);
      expect(data.user.globalRole).toBe(GlobalRole.MEMBER);
      expect((await findStoredUser(VALID_USER.email)).globalRole).toBe(GlobalRole.MEMBER);

      // Registration grants NO company authority whatsoever. A new account
      // belongs nowhere until an administrator adds it to a company.
      const current = asCurrentUser(successData((await me(data.accessToken)).body));
      expect(current.companies).toEqual([]);
      expect(current.activeCompany).toBeNull();
      expect(current.permissions).toEqual([]);
    });

    it.each(['role', 'globalRole'])(
      'rejects an attempt to self-assign a privileged %s',
      async (field) => {
        const response = await register({ ...VALID_USER, [field]: 'SUPER_ADMIN' });

        // `forbidNonWhitelisted` is the defence: neither field is on
        // RegisterDto, so the request is refused outright rather than silently
        // stripped.
        expect(response.status).toBe(400);

        const error = errorBody(response.body);
        expect(error.code).toBe(ErrorCode.VALIDATION_ERROR);
        expect(error.details.map((detail) => detail.field)).toContain(field);

        // The escalation must leave nothing behind — not an elevated account,
        // and not a downgraded one created as a side effect.
        await expect(userModel.countDocuments({}).exec()).resolves.toBe(0);
        await expect(
          userModel.countDocuments({ globalRole: { $ne: GlobalRole.MEMBER } }).exec(),
        ).resolves.toBe(0);
      },
    );

    it('rejects a duplicate email with AUTH_EMAIL_EXISTS', async () => {
      await registerFixture();

      const response = await register({ ...VALID_USER, name: 'Someone Else' });

      expect(response.status).toBe(409);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_EMAIL_EXISTS);
      await expect(userModel.countDocuments({}).exec()).resolves.toBe(1);
    });

    it('treats a differently-cased email as the same account', async () => {
      await registerFixture();

      const collision = await register({ ...VALID_USER, email: SAME_EMAIL_OTHER_CASE });

      expect(collision.status).toBe(409);
      expect(errorBody(collision.body).code).toBe(ErrorCode.AUTH_EMAIL_EXISTS);

      // A genuinely different address is still accepted, so the rejection above
      // is case-folding and not a blanket refusal.
      const distinct = await register({ ...VALID_USER, email: 'someone.else@example.com' });
      expect(distinct.status).toBe(201);

      // Asserted through the raw driver, which bypasses the schema's `lowercase`
      // setter: a Mongoose query would fold the case itself and pass even if the
      // stored value had never been normalised. This proves what is on disk.
      await expect(userModel.collection.countDocuments({ email: VALID_USER.email })).resolves.toBe(
        1,
      );
      await expect(
        userModel.collection.countDocuments({ email: SAME_EMAIL_OTHER_CASE }),
      ).resolves.toBe(0);
    });

    it('reports every offending field on invalid input', async () => {
      const response = await register({ name: '', email: 'not-an-email', password: 'short' });

      expect(response.status).toBe(400);

      const error = errorBody(response.body);
      expect(error.code).toBe(ErrorCode.VALIDATION_ERROR);

      const fields = error.details.map((detail) => detail.field);
      expect(fields).toContain('name');
      expect(fields).toContain('email');
      expect(fields).toContain('password');
      for (const detail of error.details) {
        expect(detail.constraints.length).toBeGreaterThan(0);
      }
    });

    it('rejects a missing name outright', async () => {
      const response = await register({ email: VALID_USER.email, password: VALID_USER.password });

      expect(response.status).toBe(400);
      expect(errorBody(response.body).details.map((detail) => detail.field)).toContain('name');
    });
  });

  // -------------------------------------------------------------------------
  // Login
  // -------------------------------------------------------------------------

  describe('POST /auth/login', () => {
    it('issues a fresh token pair and records the sign-in', async () => {
      await registerFixture();

      const response = await login(VALID_USER.email, VALID_USER.password);

      expect(response.status).toBe(200);

      const data = asAuthResponse(successData(response.body));
      expect(data.user.email).toBe(VALID_USER.email);
      expect(data.accessToken).not.toHaveLength(0);
      expect(data.refreshToken).not.toHaveLength(0);
      expect(data.expiresIn).toBe(ACCESS_TTL_SECONDS);

      const { lastLoginAt } = await findStoredUser(VALID_USER.email);
      expect(lastLoginAt).toBeInstanceOf(Date);
      if (lastLoginAt instanceof Date) {
        expect(Date.now() - lastLoginAt.getTime()).toBeLessThan(60_000);
      }
    });

    it('accepts a differently-cased email for an existing account', async () => {
      await registerFixture();

      const response = await login(SAME_EMAIL_OTHER_CASE, VALID_USER.password);

      expect(response.status).toBe(200);
      expect(asAuthResponse(successData(response.body)).user.email).toBe(VALID_USER.email);
    });

    it('cannot be used to enumerate accounts', async () => {
      await registerFixture();

      const wrongPassword = await login(VALID_USER.email, 'Wrong-Password-1');
      const unknownEmail = await login('nobody@example.com', VALID_USER.password);

      expect(wrongPassword.status).toBe(401);
      expect(unknownEmail.status).toBe(401);

      const wrongPasswordError = errorBody(wrongPassword.body);
      const unknownEmailError = errorBody(unknownEmail.body);

      expect(wrongPasswordError.code).toBe(ErrorCode.AUTH_INVALID_CREDENTIALS);
      // Identical code AND identical message: any difference between the two is
      // an oracle telling an attacker which addresses are registered.
      expect(unknownEmailError.code).toBe(wrongPasswordError.code);
      expect(unknownEmailError.message).toBe(wrongPasswordError.message);
    });

    it('refuses a deactivated account with AUTH_ACCOUNT_DISABLED', async () => {
      await registerFixture();
      await userModel.updateOne({ email: VALID_USER.email }, { $set: { isActive: false } }).exec();

      const response = await login(VALID_USER.email, VALID_USER.password);

      expect(response.status).toBe(403);
      expect(errorBody(response.body).code).toBe(ErrorCode.AUTH_ACCOUNT_DISABLED);
    });

    it('rejects a malformed body before touching the database', async () => {
      const response = await request(server).post(ROUTES.login).send({ email: 'nope' });

      expect(response.status).toBe(400);
      expect(errorBody(response.body).code).toBe(ErrorCode.VALIDATION_ERROR);
    });
  });

  // -------------------------------------------------------------------------
  // The protected endpoint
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
        successData((await login(VALID_USER.email, VALID_USER.password)).body),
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
