import type { INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types, type Connection, type Model } from 'mongoose';
import type { Server } from 'node:http';
import request from 'supertest';

import { ErrorCode } from '@/common';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';

import { CompanyRole } from './enums/company-role.enum';
import {
  CompanyMembership,
  type CompanyMembershipDocument,
} from './schemas/company-membership.schema';
import { Company, type CompanyDocument } from './schemas/company.schema';
import { assertTestDatabase, dropTestDatabase } from '@/testing/test-database';
import { createTestUser } from '@/testing/test-identity';

/**
 * Runs against the real MongoDB at 127.0.0.1:27017, in a database of its own.
 * Dropped in afterAll and emptied between tests, so cases stay independent and
 * development data is never in reach.
 */
const TEST_DB_NAME = 'stocker_test_companies';

/*
 * Checked before anything connects. This suite pins its own name rather
 * than reading an override, but the assertion is what makes that a
 * guarantee rather than a convention — and it is the same guard the
 * teardown re-runs before dropping. See `src/testing/test-database.ts`.
 */
assertTestDatabase(TEST_DB_NAME);

/**
 * MUST be assigned before `@/app.module` is loaded — `ConfigModule.forRoot()`
 * runs at module-evaluation time, and that is when the env is validated.
 */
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
  // The suites sign dozens of accounts in from one address, which the real
  // login limit refuses. The limiter is asserted for real in
  // `src/security/security.e2e.spec.ts`, which switches it back on.
  process.env.RATE_LIMIT_ENABLED = 'false';

}

applyTestEnvironment();

const PASSWORD = 'Correct-Horse-9';

const ROUTES = {
  login: '/api/v1/auth/login',
  me: '/api/v1/auth/me',
  companies: '/api/v1/companies',
  myCompanies: '/api/v1/companies/mine',
} as const;

const COMPANY_HEADER = 'X-Company-Id';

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

interface CompanyView {
  id: string;
  name: string;
  code: string;
  isActive: boolean;
}

function asCompanyView(data: unknown): CompanyView {
  if (
    !isRecord(data) ||
    typeof data['id'] !== 'string' ||
    typeof data['name'] !== 'string' ||
    typeof data['code'] !== 'string' ||
    typeof data['isActive'] !== 'boolean'
  ) {
    throw new Error(`not a CompanyView: ${describeValue(data)}`);
  }
  return {
    id: data['id'],
    name: data['name'],
    code: data['code'],
    isActive: data['isActive'],
  };
}

interface MemberView {
  id: string;
  username: string;
  userId: string;
  userEmail: string | null;
  role: string;
  isActive: boolean;
}

function asMemberView(data: unknown): MemberView {
  if (!isRecord(data) || typeof data['id'] !== 'string' || !isRecord(data['user'])) {
    throw new Error(`not a CompanyMemberView: ${describeValue(data)}`);
  }
  const email = data['user']['email'];
  if (
    (typeof email !== 'string' && email !== null) ||
    typeof data['role'] !== 'string' ||
    typeof data['username'] !== 'string'
  ) {
    throw new Error(`member view missing user.email/role/username: ${describeValue(data)}`);
  }
  return {
    id: data['id'],
    username: data['username'],
    userId: String(data['user']['id']),
    userEmail: email,
    role: data['role'],
    isActive: data['isActive'] === true,
  };
}

function asMemberList(data: unknown): MemberView[] {
  if (!Array.isArray(data)) {
    throw new Error(`expected a member array, received ${describeValue(data)}`);
  }
  return data.map(asMemberView);
}

/** An authenticated actor: an account plus a usable access token. */
interface Actor {
  email: string;
  userId: string;
  accessToken: string;
  /** Company login name; empty for an account outside any company. */
  username: string;
}

describe('Companies, RBAC and tenant isolation (e2e)', () => {
  let app: INestApplication;
  let server: Server;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let companyModel: Model<CompanyDocument>;
  let membershipModel: Model<CompanyMembershipDocument>;

  beforeAll(async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppModule } = require('@/app.module') as typeof import('@/app.module');

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1', { exclude: [] });
    await app.init();

    server = app.getHttpServer() as Server;
    connection = app.get<Connection>(getConnectionToken());
    userModel = app.get<Model<UserDocument>>(getModelToken(User.name));
    companyModel = app.get<Model<CompanyDocument>>(getModelToken(Company.name));
    membershipModel = app.get<Model<CompanyMembershipDocument>>(
      getModelToken(CompanyMembership.name),
    );

    // The indexes are what several tests actually assert on, and `autoIndex`
    // races the first queries; building them explicitly removes the flake.
    await Promise.all([
      userModel.syncIndexes(),
      companyModel.syncIndexes(),
      membershipModel.syncIndexes(),
    ]);
    // Generous: five e2e suites boot a Nest app in parallel against one
    // mongod, and a slow moment here fails every test in the file at once.
  }, 60_000);

  afterAll(async () => {
    await dropTestDatabase(connection);
    await app.close();
  });

  beforeEach(async () => {
    await Promise.all([
      userModel.deleteMany({}).exec(),
      companyModel.deleteMany({}).exec(),
      membershipModel.deleteMany({}).exec(),
      connection.collection('audit_logs').deleteMany({}),
      connection.collection('refresh_tokens').deleteMany({}),
    ]);
  });

  // -------------------------------------------------------------------------
  // Fixtures
  // -------------------------------------------------------------------------

  /**
   * An account written directly, with a minted token. There is no public
   * registration, and an account that belongs to no company has no login
   * endpoint — so roots and outsiders are created this way.
   */
  async function registerActor(email: string, name = 'Test Person'): Promise<Actor> {
    const created = await createTestUser(app, { name, email, password: PASSWORD });
    return { email, userId: created.userId, accessToken: created.token, username: '' };
  }

  /**
   * Promotes an account to platform operator by writing the field directly.
   *
   * That is not a shortcut around the API — it is the ONLY way, by design. No
   * endpoint grants SUPER_ADMIN, which is exactly the property the escalation
   * tests below assert. Production uses `pnpm grant:super-admin`.
   */
  async function makeSuperAdmin(actor: Actor): Promise<Actor> {
    await userModel
      .updateOne({ _id: actor.userId }, { $set: { globalRole: GlobalRole.SUPER_ADMIN } })
      .exec();
    return actor;
  }

  function authed(method: 'get' | 'post' | 'patch' | 'delete', path: string, actor: Actor) {
    return request(server)[method](path).set('Authorization', `Bearer ${actor.accessToken}`);
  }

  async function companyLogin(
    code: string,
    username: string,
    password = PASSWORD,
  ): Promise<{ status: number; body: unknown }> {
    const response = await request(server)
      .post(ROUTES.login)
      .send({ companyCode: code, username, password });
    return { status: response.status, body: response.body };
  }

  /** Signs a company user in and returns them as an actor. */
  async function loginActor(
    company: CompanyView,
    member: MemberView,
    password = PASSWORD,
  ): Promise<Actor> {
    const response = await companyLogin(company.code, member.username, password);
    expect(response.status).toBe(200);
    const data = successData(response.body);
    if (!isRecord(data) || typeof data['accessToken'] !== 'string') {
      throw new Error(`unexpected login payload: ${describeValue(data)}`);
    }
    return {
      email: member.userEmail ?? '',
      userId: member.userId,
      accessToken: data['accessToken'],
      username: member.username,
    };
  }

  interface CreatedCompany {
    company: CompanyView;
    admin: MemberView;
  }

  /** Creates a company and its admin01 via the real endpoint. */
  async function createCompany(
    superAdmin: Actor,
    name: string,
    code: string,
    admin: Record<string, unknown> = { name: `${name} Admin`, password: PASSWORD },
  ): Promise<CreatedCompany> {
    const response = await authed('post', ROUTES.companies, superAdmin).send({
      name,
      code,
      admin,
    });
    expect(response.status).toBe(201);

    const data = successData(response.body);
    if (!isRecord(data)) {
      throw new Error(`unexpected create payload: ${describeValue(data)}`);
    }
    return { company: asCompanyView(data['company']), admin: asMemberView(data['admin']) };
  }

  async function createMember(
    actor: Actor,
    company: CompanyView,
    role: CompanyRole,
    extra: Record<string, unknown> = {},
  ): Promise<MemberView> {
    const response = await authed('post', `${ROUTES.companies}/${company.id}/members`, actor).send({
      name: `${role} Person`,
      role,
      password: PASSWORD,
      ...extra,
    });

    expect(response.status).toBe(201);
    return asMemberView(successData(response.body));
  }

  /**
   * A whole tenant in one call: a company, its ADMIN, a MANAGER and a STAFF,
   * each signed in through the real company login.
   */
  interface Tenant {
    company: CompanyView;
    admin: Actor;
    manager: Actor;
    staff: Actor;
    members: { admin: MemberView; manager: MemberView; staff: MemberView };
  }

  async function createTenant(superAdmin: Actor, prefix: string): Promise<Tenant> {
    const created = await createCompany(superAdmin, `${prefix} Trading`, prefix.toUpperCase(), {
      name: `${prefix} Admin`,
      password: PASSWORD,
      email: `${prefix}.admin@example.com`,
    });
    const admin = await loginActor(created.company, created.admin);
    const managerView = await createMember(admin, created.company, CompanyRole.MANAGER, {
      name: `${prefix} Manager`,
      email: `${prefix}.manager@example.com`,
    });
    const staffView = await createMember(admin, created.company, CompanyRole.STAFF, {
      name: `${prefix} Staff`,
      email: `${prefix}.staff@example.com`,
    });

    return {
      company: created.company,
      admin,
      manager: await loginActor(created.company, managerView),
      staff: await loginActor(created.company, staffView),
      members: { admin: created.admin, manager: managerView, staff: staffView },
    };
  }

  async function membersOf(company: CompanyView, actor: Actor): Promise<MemberView[]> {
    const response = await authed('get', `${ROUTES.companies}/${company.id}/members`, actor);
    expect(response.status).toBe(200);
    return asMemberList(successData(response.body));
  }

  // -------------------------------------------------------------------------
  // Company creation
  // -------------------------------------------------------------------------

  describe('POST /companies', () => {
    it('creates the company and its admin01 in one operation', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));

      const created = await createCompany(superAdmin, 'Step Enterprise', 'step', {
        name: 'Founder',
        password: PASSWORD,
        email: 'founder@example.com',
      });

      expect(created.company).toMatchObject({ name: 'Step Enterprise', code: 'STEP', isActive: true });
      expect(created.admin).toMatchObject({
        username: 'admin01',
        role: CompanyRole.ADMIN,
        isActive: true,
        userEmail: 'founder@example.com',
      });

      // The admin can sign straight in with the code and generated username.
      const admin = await loginActor(created.company, created.admin);
      const mine = successData((await authed('get', ROUTES.myCompanies, admin)).body);
      expect(mine).toEqual([
        expect.objectContaining({
          role: CompanyRole.ADMIN,
          username: 'admin01',
          company: expect.objectContaining({ code: 'STEP' }),
        }),
      ]);
    });

    it('lets the first admin be created without an email', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));

      const created = await createCompany(superAdmin, 'No Mail Shoes', 'NOMAIL');

      expect(created.admin.userEmail).toBeNull();
      await loginActor(created.company, created.admin);
    });

    it('refuses a duplicate code with COMPANY_CODE_EXISTS, ignoring case', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      await createCompany(superAdmin, 'Step Enterprise', 'STEP');

      const response = await authed('post', ROUTES.companies, superAdmin).send({
        name: 'Another Step',
        code: 'step',
        admin: { name: 'Second', password: PASSWORD },
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.COMPANY_CODE_EXISTS);
      await expect(companyModel.countDocuments().exec()).resolves.toBe(1);
    });

    it.each([['A'], ['1STEP'], ['ST-EP'], ['WAYTOOLONGCODE']])(
      'rejects the malformed code %p',
      async (code) => {
        const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));

        const response = await authed('post', ROUTES.companies, superAdmin).send({
          name: 'Bad Code',
          code,
          admin: { name: 'Admin', password: PASSWORD },
        });

        expect(response.status).toBe(400);
        expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
      },
    );

    it('leaves no company behind when the admin cannot be created', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));

      // The admin email belongs to an existing account.
      const response = await authed('post', ROUTES.companies, superAdmin).send({
        name: 'Clash',
        code: 'CLASH',
        admin: { name: 'Admin', password: PASSWORD, email: 'root@example.com' },
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.AUTH_EMAIL_EXISTS);
      await expect(companyModel.countDocuments().exec()).resolves.toBe(0);
      await expect(membershipModel.countDocuments().exec()).resolves.toBe(0);
    });

    it('requires a usable admin password', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));

      const response = await authed('post', ROUTES.companies, superAdmin).send({
        name: 'Weak',
        code: 'WEAK',
        admin: { name: 'Admin', password: 'short' },
      });

      expect(response.status).toBe(400);
      await expect(companyModel.countDocuments().exec()).resolves.toBe(0);
    });

    it('refuses an ordinary account, even a company ADMIN', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      for (const actor of [tenant.admin, await registerActor('nobody@example.com')]) {
        const response = await authed('post', ROUTES.companies, actor).send({
          name: 'Rogue',
          code: 'ROGUE',
          admin: { name: 'Admin', password: PASSWORD },
        });
        expect(response.status).toBe(403);
        expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
      }
      await expect(companyModel.countDocuments({ code: 'ROGUE' }).exec()).resolves.toBe(0);
    });

    it('records the creation in the audit trail', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const created = await createCompany(superAdmin, 'Step Enterprise', 'STEP');

      const record = await connection
        .collection('audit_logs')
        .findOne({ action: 'COMPANY_CREATED' });

      expect(record).not.toBeNull();
      expect(String(record?.['company'])).toBe(created.company.id);
      expect(record?.['metadata']).toMatchObject({ code: 'STEP', initialAdminUsername: 'admin01' });
    });
  });

  describe('company read and update', () => {
    it('lets every member read the company they belong to', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      for (const actor of [tenant.admin, tenant.manager, tenant.staff]) {
        const response = await authed('get', `${ROUTES.companies}/${tenant.company.id}`, actor);
        expect(response.status).toBe(200);
        expect(asCompanyView(successData(response.body)).id).toBe(tenant.company.id);
      }
    });

    it('lets an ADMIN rename the company', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.company.id}`,
        tenant.admin,
      ).send({ name: 'Renamed Ltd' });

      expect(response.status).toBe(200);
      expect(asCompanyView(successData(response.body)).name).toBe('Renamed Ltd');
    });

    it.each([
      ['MANAGER', (tenant: Tenant): Actor => tenant.manager],
      ['STAFF', (tenant: Tenant): Actor => tenant.staff],
    ])('refuses a rename by a %s', async (_role, pick) => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.company.id}`,
        pick(tenant),
      ).send({ name: 'Hijacked Ltd' });

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });

    it('will not let the code be changed through the update endpoint', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.company.id}`,
        tenant.admin,
      ).send({ code: 'STOLEN' });

      // `forbidNonWhitelisted`: the field is not on UpdateCompanyDto at all.
      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('refuses every member once the company is deactivated', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      await companyModel.updateOne({ _id: tenant.company.id }, { $set: { isActive: false } }).exec();

      const response = await authed('get', `${ROUTES.companies}/${tenant.company.id}`, tenant.admin);

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.COMPANY_INACTIVE);
    });
  });

  // -------------------------------------------------------------------------
  // Membership management
  // -------------------------------------------------------------------------

  describe('member management', () => {
    it('lists the company members with their usernames', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const members = await membersOf(tenant.company, tenant.admin);

      expect(members.map((member) => [member.username, member.role])).toEqual([
        ['admin01', CompanyRole.ADMIN],
        ['manager01', CompanyRole.MANAGER],
        ['staff01', CompanyRole.STAFF],
      ]);
    });

    it('generates the next free username per role', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const admin02 = await createMember(tenant.admin, tenant.company, CompanyRole.ADMIN);
      const staff02 = await createMember(tenant.admin, tenant.company, CompanyRole.STAFF);
      const staff03 = await createMember(tenant.admin, tenant.company, CompanyRole.STAFF);
      const manager02 = await createMember(tenant.admin, tenant.company, CompanyRole.MANAGER);

      expect([admin02, staff02, staff03, manager02].map((member) => member.username)).toEqual([
        'admin02',
        'staff02',
        'staff03',
        'manager02',
      ]);

      // A new member signs in with the company code and the generated name.
      await loginActor(tenant.company, staff03);
    });

    it('hands concurrent creations of one role distinct usernames', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const created = await Promise.all(
        Array.from({ length: 6 }, () =>
          createMember(tenant.admin, tenant.company, CompanyRole.STAFF),
        ),
      );

      const usernames = created.map((member) => member.username).sort();
      expect(new Set(usernames).size).toBe(6);
      expect(usernames).toEqual(['staff02', 'staff03', 'staff04', 'staff05', 'staff06', 'staff07']);
    });

    it('numbers usernames per company: admin01 exists in every company', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const alpha = await createTenant(superAdmin, 'alpha');
      const beta = await createTenant(superAdmin, 'beta');

      expect(alpha.members.admin.username).toBe('admin01');
      expect(beta.members.admin.username).toBe('admin01');
      expect(alpha.members.staff.username).toBe('staff01');
      expect(beta.members.staff.username).toBe('staff01');
    });

    it('lets members be created without an email, more than one of them', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const first = await createMember(tenant.admin, tenant.company, CompanyRole.STAFF);
      const second = await createMember(tenant.admin, tenant.company, CompanyRole.STAFF);

      expect(first.userEmail).toBeNull();
      expect(second.userEmail).toBeNull();
    });

    it('refuses an email that another account already uses', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed(
        'post',
        `${ROUTES.companies}/${tenant.company.id}/members`,
        tenant.admin,
      ).send({
        name: 'Copycat',
        role: CompanyRole.STAFF,
        password: PASSWORD,
        email: 'ALPHA.manager@example.com',
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.AUTH_EMAIL_EXISTS);
    });

    it('refuses a client-chosen username', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed(
        'post',
        `${ROUTES.companies}/${tenant.company.id}/members`,
        tenant.admin,
      ).send({ name: 'Chooser', role: CompanyRole.STAFF, password: PASSWORD, username: 'boss' });

      expect(response.status).toBe(400);
    });

    it('records the creation in the audit trail without the email', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const record = await connection
        .collection('audit_logs')
        .findOne({ action: 'MEMBER_ADDED', 'metadata.username': 'staff01' });

      expect(record).not.toBeNull();
      expect(String(record?.['company'])).toBe(tenant.company.id);
      expect(JSON.stringify(record)).not.toContain('alpha.staff@example.com');
    });

    it('changes a role and keeps the username', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.company.id}/members/${tenant.members.staff.id}`,
        tenant.admin,
      ).send({ role: CompanyRole.MANAGER });

      expect(response.status).toBe(200);
      expect(asMemberView(successData(response.body))).toMatchObject({
        role: CompanyRole.MANAGER,
        username: 'staff01',
      });
    });

    it('deactivates and reactivates a member, and login follows', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');
      const path = `${ROUTES.companies}/${tenant.company.id}/members/${tenant.members.staff.id}`;

      const off = await authed('patch', path, tenant.admin).send({ isActive: false });
      expect(off.status).toBe(200);
      expect(asMemberView(successData(off.body)).isActive).toBe(false);

      const refused = await companyLogin(tenant.company.code, 'staff01');
      expect(refused.status).toBe(403);
      expect(errorCode(refused.body)).toBe(ErrorCode.AUTH_ACCOUNT_DISABLED);

      // The existing token stops working on company routes too.
      const blocked = await authed('get', `${ROUTES.companies}/${tenant.company.id}`, tenant.staff);
      expect(blocked.status).toBe(403);

      const on = await authed('patch', path, tenant.admin).send({ isActive: true });
      expect(on.status).toBe(200);
      await expect(companyLogin(tenant.company.code, 'staff01')).resolves.toMatchObject({
        status: 200,
      });
    });

    it('refuses to change your own membership', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.company.id}/members/${tenant.members.admin.id}`,
        tenant.admin,
      ).send({ isActive: false });

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });

    it('refuses to strip the last active ADMIN, even for a SUPER_ADMIN', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');
      const path = `${ROUTES.companies}/${tenant.company.id}/members/${tenant.members.admin.id}`;

      // A SUPER_ADMIN holds company:manage_users without a membership, so the
      // self-management rule does not apply and the last-admin rule must.
      const response = await authed('patch', path, superAdmin)
        .set(COMPANY_HEADER, tenant.company.id)
        .send({ isActive: false });

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });

    it('removes a member', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed(
        'delete',
        `${ROUTES.companies}/${tenant.company.id}/members/${tenant.members.staff.id}`,
        tenant.admin,
      );

      expect(response.status).toBe(200);
      const members = await membersOf(tenant.company, tenant.admin);
      expect(members.map((member) => member.username)).not.toContain('staff01');
    });

    describe('password reset', () => {
      function resetPath(tenant: Tenant, member: MemberView): string {
        return `${ROUTES.companies}/${tenant.company.id}/members/${member.id}/password`;
      }

      it('sets a new password, signs the member out everywhere and is audited', async () => {
        const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
        const tenant = await createTenant(superAdmin, 'alpha');

        const session = await companyLogin(tenant.company.code, 'staff01');
        const refreshToken = String(
          (successData(session.body) as Record<string, unknown>)['refreshToken'],
        );

        const response = await authed('post', resetPath(tenant, tenant.members.staff), tenant.admin).send({
          password: 'Brand-New-Pass-1',
        });

        expect(response.status).toBe(200);
        expect(successData(response.body)).toBeNull();

        await expect(companyLogin(tenant.company.code, 'staff01')).resolves.toMatchObject({
          status: 401,
        });
        await expect(
          companyLogin(tenant.company.code, 'staff01', 'Brand-New-Pass-1'),
        ).resolves.toMatchObject({ status: 200 });

        const refreshed = await request(server)
          .post('/api/v1/auth/refresh')
          .send({ refreshToken });
        expect(refreshed.status).toBe(401);

        const record = await connection
          .collection('audit_logs')
          .findOne({ action: 'MEMBER_PASSWORD_RESET' });
        expect(record).not.toBeNull();
        expect(JSON.stringify(record)).not.toContain('Brand-New-Pass-1');
      });

      it('enforces the password policy', async () => {
        const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
        const tenant = await createTenant(superAdmin, 'alpha');

        const response = await authed('post', resetPath(tenant, tenant.members.staff), tenant.admin).send({
          password: 'short',
        });

        expect(response.status).toBe(400);
      });

      it('refuses your own membership', async () => {
        const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
        const tenant = await createTenant(superAdmin, 'alpha');

        const response = await authed('post', resetPath(tenant, tenant.members.admin), tenant.admin).send({
          password: 'Brand-New-Pass-1',
        });

        expect(response.status).toBe(403);
        expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
      });

      it('refuses MANAGER and STAFF callers', async () => {
        const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
        const tenant = await createTenant(superAdmin, 'alpha');

        for (const actor of [tenant.manager, tenant.staff]) {
          const response = await authed('post', resetPath(tenant, tenant.members.staff), actor).send({
            password: 'Brand-New-Pass-1',
          });
          expect(response.status).toBe(403);
        }
      });

      it('refuses an account that also belongs to another company', async () => {
        const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
        const alpha = await createTenant(superAdmin, 'alpha');
        const beta = await createTenant(superAdmin, 'beta');

        // The data model allows one person in two companies; no endpoint
        // creates that, so it is written directly.
        await membershipModel.create({
          user: alpha.members.staff.userId,
          company: beta.company.id,
          role: CompanyRole.STAFF,
          username: 'staff50',
        });

        const response = await authed('post', resetPath(alpha, alpha.members.staff), alpha.admin).send({
          password: 'Brand-New-Pass-1',
        });

        expect(response.status).toBe(403);
        expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
        // The refusal tells the admin who CAN do it.
        expect(response.body).toMatchObject({
          error: { message: expect.stringContaining('only a platform administrator') },
        });
        // The original password still works everywhere.
        await expect(companyLogin(alpha.company.code, 'staff01')).resolves.toMatchObject({
          status: 200,
        });
      });

      it('refuses a SUPER_ADMIN account', async () => {
        const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
        const tenant = await createTenant(superAdmin, 'alpha');
        await userModel
          .updateOne(
            { _id: tenant.members.staff.userId },
            { $set: { globalRole: GlobalRole.SUPER_ADMIN } },
          )
          .exec();

        const response = await authed('post', resetPath(tenant, tenant.members.staff), tenant.admin).send({
          password: 'Brand-New-Pass-1',
        });

        expect(response.status).toBe(403);
      });

      it('does not reach a membership in another company', async () => {
        const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
        const alpha = await createTenant(superAdmin, 'alpha');
        const beta = await createTenant(superAdmin, 'beta');

        const response = await authed(
          'post',
          `${ROUTES.companies}/${alpha.company.id}/members/${beta.members.staff.id}/password`,
          alpha.admin,
        ).send({ password: 'Brand-New-Pass-1' });

        expect(response.status).toBe(404);
        expect(errorCode(response.body)).toBe(ErrorCode.MEMBERSHIP_NOT_FOUND);
      });

      it('records an ADMIN reset without the platform marker', async () => {
        const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
        const tenant = await createTenant(superAdmin, 'alpha');

        const response = await authed(
          'post',
          resetPath(tenant, tenant.members.staff),
          tenant.admin,
        ).send({ password: 'Brand-New-Pass-1' });
        expect(response.status).toBe(200);

        const record = await connection
          .collection('audit_logs')
          .findOne({ action: 'MEMBER_PASSWORD_RESET' });
        expect(record?.['summary']).toBe('Reset the password of alpha Staff (staff01)');
        expect(record?.['actorRole']).toBe(CompanyRole.ADMIN);
        expect(record?.['metadata']).not.toHaveProperty('byPlatform');
      });

      describe('by a SUPER_ADMIN', () => {
        it("resets the company's only ADMIN and is audited as the platform", async () => {
          const superAdmin = await makeSuperAdmin(
            await registerActor('root@example.com', 'Platform Root'),
          );
          const tenant = await createTenant(superAdmin, 'alpha');
          // The case with no other way out: nobody inside the company can do it.
          await expect(
            membershipModel
              .countDocuments({ company: tenant.company.id, role: CompanyRole.ADMIN })
              .exec(),
          ).resolves.toBe(1);
          await expect(
            membershipModel.exists({ user: superAdmin.userId }).exec(),
          ).resolves.toBeNull();

          const session = await companyLogin(tenant.company.code, 'admin01');
          const refreshToken = String(
            (successData(session.body) as Record<string, unknown>)['refreshToken'],
          );

          const response = await authed(
            'post',
            resetPath(tenant, tenant.members.admin),
            superAdmin,
          ).send({ password: 'Brand-New-Pass-1' });

          expect(response.status).toBe(200);
          expect(successData(response.body)).toBeNull();

          await expect(companyLogin(tenant.company.code, 'admin01')).resolves.toMatchObject({
            status: 401,
          });
          await expect(
            companyLogin(tenant.company.code, 'admin01', 'Brand-New-Pass-1'),
          ).resolves.toMatchObject({ status: 200 });

          const refreshed = await request(server)
            .post('/api/v1/auth/refresh')
            .send({ refreshToken });
          expect(refreshed.status).toBe(401);

          const record = await connection
            .collection('audit_logs')
            .findOne({ action: 'MEMBER_PASSWORD_RESET' });
          expect(record).not.toBeNull();
          expect(String(record?.['company'])).toBe(tenant.company.id);
          expect(record?.['summary']).toBe(
            'Platform administrator reset the password of alpha Admin (admin01)',
          );
          expect(record?.['metadata']).toMatchObject({ byPlatform: true, username: 'admin01' });
          // Named like any actor; no company role, because it holds none here.
          expect(String(record?.['actor'])).toBe(superAdmin.userId);
          expect(record?.['actorName']).toBe('Platform Root');
          expect(record).not.toHaveProperty('actorRole');
          expect(JSON.stringify(record)).not.toContain('Brand-New-Pass-1');
        });

        it('resets an account that also belongs to another company', async () => {
          const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
          const alpha = await createTenant(superAdmin, 'alpha');
          const beta = await createTenant(superAdmin, 'beta');

          // Same shape as the ADMIN refusal above, written directly for the
          // same reason.
          const shared = await membershipModel.create({
            user: alpha.members.staff.userId,
            company: beta.company.id,
            role: CompanyRole.STAFF,
            username: 'staff50',
          });

          const response = await authed(
            'post',
            resetPath(alpha, alpha.members.staff),
            superAdmin,
          ).send({ password: 'Brand-New-Pass-1' });

          expect(response.status).toBe(200);
          // One account, one password: the new one opens both companies.
          await expect(
            companyLogin(alpha.company.code, 'staff01', 'Brand-New-Pass-1'),
          ).resolves.toMatchObject({ status: 200 });
          await expect(
            companyLogin(beta.company.code, 'staff50', 'Brand-New-Pass-1'),
          ).resolves.toMatchObject({ status: 200 });

          // The other company's trail records it too, in its own terms, and
          // without naming the company the reset went through.
          const person = await userModel.findById(alpha.members.staff.userId).lean().exec();
          const audits = connection.collection('audit_logs');
          const inBeta = await audits.findOne({
            action: 'MEMBER_PASSWORD_RESET',
            company: new Types.ObjectId(beta.company.id),
          });
          expect(inBeta).not.toBeNull();
          expect(
            await audits.countDocuments({
              action: 'MEMBER_PASSWORD_RESET',
              company: new Types.ObjectId(beta.company.id),
            }),
          ).toBe(1);
          expect(String(inBeta?.['targetId'])).toBe(shared._id.toString());
          // Exact, so nothing of alpha's can ride along in the wording...
          expect(inBeta?.['summary']).toBe(
            `Platform administrator reset the password of ${String(person?.name)} (staff50)`,
          );
          // ...or in extra metadata keys.
          expect(inBeta?.['metadata']).toEqual({
            userId: alpha.members.staff.userId,
            username: 'staff50',
            byPlatform: true,
          });
          expect(inBeta?.['actorRole']).toBeUndefined();
          const betaRecord = JSON.stringify(inBeta);
          for (const alphaDetail of [
            alpha.company.id,
            alpha.company.code,
            alpha.company.name,
            alpha.members.staff.id,
            'staff01',
            'Brand-New-Pass-1',
          ]) {
            expect(betaRecord).not.toContain(alphaDetail);
          }

          // And the record in the company it went through names nothing of beta's.
          const inAlpha = await audits.findOne({
            action: 'MEMBER_PASSWORD_RESET',
            company: new Types.ObjectId(alpha.company.id),
          });
          expect(inAlpha?.['metadata']).toMatchObject({ username: 'staff01', byPlatform: true });
          const alphaRecord = JSON.stringify(inAlpha);
          for (const betaDetail of [
            beta.company.id,
            beta.company.code,
            beta.company.name,
            shared._id.toString(),
            'staff50',
          ]) {
            expect(alphaRecord).not.toContain(betaDetail);
          }
        });

        it('acts as a member, under company rules, where it holds a membership', async () => {
          const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
          const alpha = await createTenant(superAdmin, 'alpha');
          const beta = await createTenant(superAdmin, 'beta');
          await membershipModel.create({
            user: alpha.members.staff.userId,
            company: beta.company.id,
            role: CompanyRole.STAFF,
            username: 'staff50',
          });
          // The SUPER_ADMIN is also an ADMIN of alpha: there it is a member.
          await membershipModel.create({
            user: superAdmin.userId,
            company: alpha.company.id,
            role: CompanyRole.ADMIN,
            username: 'admin09',
          });

          const response = await authed(
            'post',
            resetPath(alpha, alpha.members.staff),
            superAdmin,
          ).send({ password: 'Brand-New-Pass-1' });

          expect(response.status).toBe(403);
          expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
          await expect(companyLogin(alpha.company.code, 'staff01')).resolves.toMatchObject({
            status: 200,
          });
        });

        it('still cannot reset a platform account', async () => {
          const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
          const tenant = await createTenant(superAdmin, 'alpha');
          await userModel
            .updateOne(
              { _id: tenant.members.staff.userId },
              { $set: { globalRole: GlobalRole.SUPER_ADMIN } },
            )
            .exec();

          const response = await authed(
            'post',
            resetPath(tenant, tenant.members.staff),
            superAdmin,
          ).send({ password: 'Brand-New-Pass-1' });

          expect(response.status).toBe(403);
          expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
        });

        it('cannot reset inside a suspended company', async () => {
          const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
          const tenant = await createTenant(superAdmin, 'alpha');
          await companyModel
            .updateOne({ _id: tenant.company.id }, { $set: { isActive: false } })
            .exec();

          const response = await authed(
            'post',
            resetPath(tenant, tenant.members.admin),
            superAdmin,
          ).send({ password: 'Brand-New-Pass-1' });

          expect(response.status).toBe(403);
          expect(errorCode(response.body)).toBe(ErrorCode.COMPANY_INACTIVE);

          // Company login refuses a suspended company before it looks at a
          // password, so reactivate to prove the old one is untouched.
          await companyModel
            .updateOne({ _id: tenant.company.id }, { $set: { isActive: true } })
            .exec();
          await expect(companyLogin(tenant.company.code, 'admin01')).resolves.toMatchObject({
            status: 200,
          });
          await expect(
            companyLogin(tenant.company.code, 'admin01', 'Brand-New-Pass-1'),
          ).resolves.toMatchObject({ status: 401 });
        });
      });
    });
  });

  // -------------------------------------------------------------------------
  // Role matrix
  // -------------------------------------------------------------------------

  describe('role matrix', () => {
    it('gives each role exactly the permissions the matrix defines', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      async function permissionsFor(actor: Actor): Promise<string[]> {
        const response = await authed('get', ROUTES.me, actor).set(
          COMPANY_HEADER,
          tenant.company.id,
        );
        expect(response.status).toBe(200);
        const data = successData(response.body);
        if (!isRecord(data) || !Array.isArray(data['permissions'])) {
          throw new Error(`no permissions in /auth/me: ${describeValue(data)}`);
        }
        return data['permissions'].filter((entry): entry is string => typeof entry === 'string');
      }

      const staff = await permissionsFor(tenant.staff);
      const manager = await permissionsFor(tenant.manager);
      const admin = await permissionsFor(tenant.admin);

      // Monotonic: each role is a superset of the one below it.
      expect(staff.every((permission) => manager.includes(permission))).toBe(true);
      expect(manager.every((permission) => admin.includes(permission))).toBe(true);

      // And the distinctions that matter are real.
      expect(staff).not.toContain('company:manage_users');
      expect(staff).not.toContain('company:update');

      /*
       * REPORTING SPLIT BY DOMAIN IN PHASE 8.
       *
       * This used to read `expect(staff).not.toContain('report:read')`, written
       * when `report:read` was the only reporting permission and therefore meant
       * the whole commercial summary of the company.
       *
       * Phase 8 splits it: `report:read` now means "may open the reporting
       * surface at all", and each endpoint additionally requires the permission
       * for what it discloses. STAFF holds the OPERATIONAL half — stock levels
       * and an activity feed, facts they already have in front of them — and not
       * the commercial half.
       *
       * The distinction being asserted is unchanged; it is just drawn in the
       * place it actually lives now, and drawn more precisely.
       */
      expect(staff).toContain('report:inventory');
      expect(staff).toContain('report:activity');
      expect(staff).not.toContain('report:sales');
      expect(staff).not.toContain('report:purchases');
      expect(staff).not.toContain('report:customers');
      expect(staff).not.toContain('report:products');

      expect(manager).toContain('report:read');
      expect(manager).toContain('report:sales');
      expect(manager).toContain('report:purchases');
      expect(manager).not.toContain('company:manage_users');
      expect(manager).not.toContain('company:update');

      expect(admin).toContain('company:manage_users');
      expect(admin).toContain('company:update');

      // Nobody gets platform authority from a company membership.
      for (const set of [staff, manager, admin]) {
        expect(set).not.toContain('platform:company_create');
        expect(set).not.toContain('platform:company_list');
      }
    });

    it('refuses member management to MANAGER and STAFF', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      for (const actor of [tenant.manager, tenant.staff]) {
        const listing = await authed(
          'get',
          `${ROUTES.companies}/${tenant.company.id}/members`,
          actor,
        );
        expect(listing.status).toBe(403);
        expect(errorCode(listing.body)).toBe(ErrorCode.PERMISSION_DENIED);

        const adding = await authed(
          'post',
          `${ROUTES.companies}/${tenant.company.id}/members`,
          actor,
        ).send({ email: 'someone@example.com', role: CompanyRole.STAFF });
        expect(adding.status).toBe(403);
      }
    });

    it('will not let an administrator grant a role above their own', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');
      const outsider = await registerActor('outsider@example.com');

      // SUPER_ADMIN is not a member of CompanyRole at all, so it cannot even be
      // expressed — it fails validation rather than being silently downgraded.
      const response = await authed(
        'post',
        `${ROUTES.companies}/${tenant.company.id}/members`,
        tenant.admin,
      ).send({ name: outsider.email, password: PASSWORD, role: 'SUPER_ADMIN' });

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);

      // And no user's global role changed as a side effect.
      await expect(
        userModel.countDocuments({ globalRole: GlobalRole.SUPER_ADMIN }).exec(),
      ).resolves.toBe(1);
    });
  });

  // -------------------------------------------------------------------------
  // Tenant isolation — the core security property
  // -------------------------------------------------------------------------

  describe('tenant isolation', () => {
    let superAdmin: Actor;
    let alpha: Tenant;
    let beta: Tenant;

    beforeEach(async () => {
      superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      alpha = await createTenant(superAdmin, 'alpha');
      beta = await createTenant(superAdmin, 'beta');
    });

    it('lets each company read its own data', async () => {
      await expect(
        authed('get', `${ROUTES.companies}/${alpha.company.id}`, alpha.admin),
      ).resolves.toMatchObject({ status: 200 });
      await expect(
        authed('get', `${ROUTES.companies}/${beta.company.id}`, beta.admin),
      ).resolves.toMatchObject({ status: 200 });
    });

    it('denies READING another company', async () => {
      const response = await authed('get', `${ROUTES.companies}/${beta.company.id}`, alpha.admin);

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.COMPANY_ACCESS_DENIED);
      // Nothing about the other company leaks — not its name, not its code.
      expect(response.text).not.toContain(beta.company.name);
      expect(response.text).not.toContain(beta.company.name);
    });

    it('denies UPDATING another company', async () => {
      const response = await authed(
        'patch',
        `${ROUTES.companies}/${beta.company.id}`,
        alpha.admin,
      ).send({ name: 'Taken Over Ltd' });

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.COMPANY_ACCESS_DENIED);

      const stored = await companyModel.findById(beta.company.id).exec();
      expect(stored?.name).toBe(beta.company.name);
    });

    it('denies READING another company members', async () => {
      const response = await authed(
        'get',
        `${ROUTES.companies}/${beta.company.id}/members`,
        alpha.admin,
      );

      expect(response.status).toBe(403);
      expect(response.text).not.toContain(beta.staff.email);
      expect(response.text).not.toContain(beta.manager.email);
    });

    it('denies ADDING a member to another company', async () => {
      const response = await authed(
        'post',
        `${ROUTES.companies}/${beta.company.id}/members`,
        alpha.admin,
      ).send({ name: 'Intruder', password: PASSWORD, role: CompanyRole.ADMIN });

      expect(response.status).toBe(403);
      await expect(
        membershipModel.countDocuments({ company: beta.company.id }).exec(),
      ).resolves.toBe(3);
    });

    it('denies MODIFYING a membership in another company', async () => {
      const betaMembers = asMemberList(
        successData(
          (await authed('get', `${ROUTES.companies}/${beta.company.id}/members`, beta.admin)).body,
        ),
      );
      const betaStaff = betaMembers.find((member) => member.userEmail === beta.staff.email);

      const response = await authed(
        'patch',
        `${ROUTES.companies}/${beta.company.id}/members/${String(betaStaff?.id)}`,
        alpha.admin,
      ).send({ role: CompanyRole.ADMIN });

      expect(response.status).toBe(403);

      const stored = await membershipModel.findById(betaStaff?.id).exec();
      expect(stored?.role).toBe(CompanyRole.STAFF);
    });

    it('denies DELETING a membership in another company', async () => {
      const betaMembers = asMemberList(
        successData(
          (await authed('get', `${ROUTES.companies}/${beta.company.id}/members`, beta.admin)).body,
        ),
      );
      const betaStaff = betaMembers.find((member) => member.userEmail === beta.staff.email);

      const response = await authed(
        'delete',
        `${ROUTES.companies}/${beta.company.id}/members/${String(betaStaff?.id)}`,
        alpha.admin,
      );

      expect(response.status).toBe(403);
      await expect(membershipModel.countDocuments({ _id: betaStaff?.id }).exec()).resolves.toBe(1);
    });

    it('will not act on a foreign membership id smuggled into an authorised path', async () => {
      // The sharpest version of the attack: alpha's admin IS authorised for
      // alpha, and supplies a membership id belonging to beta. The company
      // filter in findMemberOrThrow is the only thing standing here.
      const betaMembers = asMemberList(
        successData(
          (await authed('get', `${ROUTES.companies}/${beta.company.id}/members`, beta.admin)).body,
        ),
      );
      const betaStaff = betaMembers.find((member) => member.userEmail === beta.staff.email);

      const response = await authed(
        'patch',
        `${ROUTES.companies}/${alpha.company.id}/members/${String(betaStaff?.id)}`,
        alpha.admin,
      ).send({ role: CompanyRole.ADMIN });

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.MEMBERSHIP_NOT_FOUND);

      const stored = await membershipModel.findById(betaStaff?.id).exec();
      expect(stored?.role).toBe(CompanyRole.STAFF);
      expect(stored?.company.toString()).toBe(beta.company.id);
    });

    it('scopes the company list to the caller', async () => {
      const listed = successData((await authed('get', ROUTES.myCompanies, alpha.admin)).body);
      const companies = Array.isArray(listed) ? listed : [];

      expect(companies).toHaveLength(1);
      expect(describeValue(companies)).toContain(alpha.company.id);
      expect(describeValue(companies)).not.toContain(beta.company.id);
    });

    it('shows a multi-company user exactly their own companies', async () => {
      // The case a single `companyId` on the user could never express.
      // No endpoint attaches an existing account to a second company, so the
      // membership is written directly.
      await membershipModel.create({
        user: alpha.staff.userId,
        company: beta.company.id,
        role: CompanyRole.MANAGER,
        username: 'manager50',
      });

      const listed = successData((await authed('get', ROUTES.myCompanies, alpha.staff)).body);
      const companies = Array.isArray(listed) ? listed : [];

      expect(companies).toHaveLength(2);
      // Different authority in each, which is the whole point of the model.
      const roles = companies
        .map((entry) => (isRecord(entry) ? entry['role'] : undefined))
        .sort();
      expect(roles).toEqual([CompanyRole.MANAGER, CompanyRole.STAFF]);
    });
  });

  // -------------------------------------------------------------------------
  // Company context via header, and forged claims
  // -------------------------------------------------------------------------

  describe('company context', () => {
    it('resolves the active company from the X-Company-Id header', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed('get', ROUTES.me, tenant.staff).set(
        COMPANY_HEADER,
        tenant.company.id,
      );

      expect(response.status).toBe(200);
      const data = successData(response.body);
      if (!isRecord(data) || !isRecord(data['activeCompany'])) {
        throw new Error(`no activeCompany: ${describeValue(data)}`);
      }
      expect(data['activeCompany']['role']).toBe(CompanyRole.STAFF);
    });

    it('reports no active company when the header is absent', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed('get', ROUTES.me, tenant.staff);

      expect(response.status).toBe(200);
      const data = successData(response.body);
      if (!isRecord(data)) throw new Error('expected an object');
      expect(data['activeCompany']).toBeNull();
      // No company in scope means no company permissions.
      expect(data['permissions']).toEqual([]);
    });

    it.each([
      ['a forged but well-formed company id', '000000000000000000000000'],
      ['a malformed company id', 'not-an-object-id'],
    ])('refuses %s with the same answer as a real company it cannot see', async (_label, id) => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const alpha = await createTenant(superAdmin, 'alpha');
      const beta = await createTenant(superAdmin, 'beta');

      const forged = await authed('get', `${ROUTES.companies}/${id}`, alpha.admin);
      const real = await authed('get', `${ROUTES.companies}/${beta.company.id}`, alpha.admin);

      // Byte-identical: a company id is never an oracle for which tenants exist.
      expect(forged.status).toBe(403);
      expect(errorCode(forged.body)).toBe(ErrorCode.COMPANY_ACCESS_DENIED);
      expect(forged.status).toBe(real.status);
      expect(errorCode(forged.body)).toBe(errorCode(real.body));
    });

    it('refuses a blank company id — a blank claim names no company at all', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed('get', `${ROUTES.companies}/%20`, tenant.admin);

      // No company is claimed, so no company context is resolved, so the
      // company-scoped `company:read` is simply unreachable. Refused at the
      // permission gate rather than the tenant gate — a different door, the
      // same closed answer.
      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });

    it('refuses a header naming a company the caller does not belong to', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const alpha = await createTenant(superAdmin, 'alpha');
      const beta = await createTenant(superAdmin, 'beta');

      const response = await authed('get', ROUTES.me, alpha.staff).set(
        COMPANY_HEADER,
        beta.company.id,
      );

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.COMPANY_ACCESS_DENIED);
    });
  });

  // -------------------------------------------------------------------------
  // SUPER_ADMIN boundaries
  // -------------------------------------------------------------------------

  describe('SUPER_ADMIN', () => {
    it('may list every company on the platform', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      await createTenant(superAdmin, 'alpha');
      await createTenant(superAdmin, 'beta');

      const response = await authed('get', ROUTES.companies, superAdmin);

      expect(response.status).toBe(200);
      const listed = successData(response.body);
      expect(Array.isArray(listed) ? listed.length : 0).toBe(2);
    });

    it('refuses the platform company list to an ordinary account', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed('get', ROUTES.companies, tenant.admin);

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });

    it('may rescue a company without being a member — read and members only', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      // Granted: the two operations SUPER_ADMIN_COMPANY_PERMISSIONS names.
      await expect(
        authed('get', `${ROUTES.companies}/${tenant.company.id}`, superAdmin),
      ).resolves.toMatchObject({ status: 200 });
      await expect(
        authed('get', `${ROUTES.companies}/${tenant.company.id}/members`, superAdmin),
      ).resolves.toMatchObject({ status: 200 });
    });

    it('may NOT edit a company it does not belong to', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      // Deliberately absent from the platform grant: no hidden backdoor into a
      // tenant's own settings.
      const response = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.company.id}`,
        superAdmin,
      ).send({ name: 'Seized Ltd' });

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);

      const stored = await companyModel.findById(tenant.company.id).exec();
      expect(stored?.name).toBe(tenant.company.name);
    });

    it('does not appear in a company member list it was never added to', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const members = asMemberList(
        successData(
          (await authed('get', `${ROUTES.companies}/${tenant.company.id}/members`, tenant.admin))
            .body,
        ),
      );

      expect(members.map((member) => member.userEmail)).not.toContain(superAdmin.email);
    });
  });

  // -------------------------------------------------------------------------
  // Persistence and indexes
  // -------------------------------------------------------------------------

  describe('storage', () => {
    it('enforces a unique company code in the database', async () => {
      const indexes = await companyModel.collection.indexes();
      const codeIndex = indexes.find((index) => index.key['code'] === 1);

      expect(codeIndex?.unique).toBe(true);
    });

    it('enforces a unique username per company in the database', async () => {
      const indexes = await membershipModel.collection.indexes();
      const usernameIndex = indexes.find(
        (index) => index.key['company'] === 1 && index.key['username'] === 1,
      );

      expect(usernameIndex?.unique).toBe(true);
    });

    it('enforces one membership per user per company in the database', async () => {
      const indexes = await membershipModel.collection.indexes();
      const compound = indexes.find(
        (index) => index.key['user'] === 1 && index.key['company'] === 1,
      );

      expect(compound?.unique).toBe(true);
    });

    it('refuses a duplicate membership even when written directly', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const existing = await membershipModel.findOne({ company: tenant.company.id }).exec();
      if (existing === null) throw new Error('expected a membership');

      // The index is the real guarantee, not the service's pre-check.
      await expect(
        membershipModel.create({
          user: existing.user,
          company: existing.company,
          role: CompanyRole.STAFF,
          username: 'staff77',
        }),
      ).rejects.toMatchObject({ code: 11000 });
    });
  });
});
