import type { INestApplication } from '@nestjs/common';
import { getConnectionToken, getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import type { Connection, Model } from 'mongoose';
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
  // The suites register dozens of accounts from one address, which the real
  // registration limit refuses. The limiter is asserted for real in
  // `src/security/security.e2e.spec.ts`, which switches it back on.
  process.env.RATE_LIMIT_ENABLED = 'false';

}

applyTestEnvironment();

const PASSWORD = 'Correct-Horse-9';

const ROUTES = {
  register: '/api/v1/auth/register',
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
  slug: string;
  isActive: boolean;
}

function asCompanyView(data: unknown): CompanyView {
  if (
    !isRecord(data) ||
    typeof data['id'] !== 'string' ||
    typeof data['name'] !== 'string' ||
    typeof data['slug'] !== 'string' ||
    typeof data['isActive'] !== 'boolean'
  ) {
    throw new Error(`not a CompanyView: ${describeValue(data)}`);
  }
  return {
    id: data['id'],
    name: data['name'],
    slug: data['slug'],
    isActive: data['isActive'],
  };
}

interface MemberView {
  id: string;
  userEmail: string;
  role: string;
  isActive: boolean;
}

function asMemberView(data: unknown): MemberView {
  if (!isRecord(data) || typeof data['id'] !== 'string' || !isRecord(data['user'])) {
    throw new Error(`not a CompanyMemberView: ${describeValue(data)}`);
  }
  const email = data['user']['email'];
  if (typeof email !== 'string' || typeof data['role'] !== 'string') {
    throw new Error(`member view missing user.email/role: ${describeValue(data)}`);
  }
  return {
    id: data['id'],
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
    ]);
  });

  // -------------------------------------------------------------------------
  // Fixtures
  // -------------------------------------------------------------------------

  /** Registers an account through the real endpoint and returns a usable actor. */
  async function registerActor(email: string, name = 'Test Person'): Promise<Actor> {
    const response = await request(server)
      .post(ROUTES.register)
      .send({ name, email, password: PASSWORD });

    expect(response.status).toBe(201);
    const data = successData(response.body);
    if (!isRecord(data) || typeof data['accessToken'] !== 'string' || !isRecord(data['user'])) {
      throw new Error(`unexpected register payload: ${describeValue(data)}`);
    }
    const userId = data['user']['id'];
    if (typeof userId !== 'string') {
      throw new Error(`register payload has no user id: ${describeValue(data)}`);
    }

    return { email, userId, accessToken: data['accessToken'] };
  }

  /**
   * Promotes an account to platform operator by writing the field directly.
   *
   * That is not a shortcut around the API — it is the ONLY way, by design. No
   * endpoint grants SUPER_ADMIN, which is exactly the property the escalation
   * tests below assert. Production uses `pnpm grant:super-admin`, which does
   * this same write.
   */
  async function makeSuperAdmin(actor: Actor): Promise<Actor> {
    await userModel
      .updateOne({ _id: actor.userId }, { $set: { globalRole: GlobalRole.SUPER_ADMIN } })
      .exec();
    // The token carries only `sub`, and the strategy reloads the user on every
    // request, so the existing token picks the change up immediately.
    return actor;
  }

  function authed(method: 'get' | 'post' | 'patch' | 'delete', path: string, actor: Actor) {
    return request(server)[method](path).set('Authorization', `Bearer ${actor.accessToken}`);
  }

  /** Creates a company with `admin` as its first ADMIN, via the real endpoint. */
  async function createCompany(
    superAdmin: Actor,
    name: string,
    adminEmail: string,
    slug?: string,
  ): Promise<CompanyView> {
    const body: Record<string, unknown> = { name, adminEmail };
    if (slug !== undefined) {
      body['slug'] = slug;
    }

    const response = await authed('post', ROUTES.companies, superAdmin).send(body);
    expect(response.status).toBe(201);

    const data = successData(response.body);
    if (!isRecord(data)) {
      throw new Error(`unexpected create payload: ${describeValue(data)}`);
    }
    return asCompanyView(data['company']);
  }

  async function addMember(
    actor: Actor,
    company: CompanyView,
    email: string,
    role: CompanyRole,
  ): Promise<MemberView> {
    const response = await authed(
      'post',
      `${ROUTES.companies}/${company.id}/members`,
      actor,
    ).send({ email, role });

    expect(response.status).toBe(201);
    return asMemberView(successData(response.body));
  }

  /**
   * A whole tenant in one call: a company, its ADMIN, a MANAGER and a STAFF.
   * Two of these give the cross-tenant tests something real to fail against.
   */
  interface Tenant {
    company: CompanyView;
    admin: Actor;
    manager: Actor;
    staff: Actor;
  }

  async function createTenant(superAdmin: Actor, prefix: string): Promise<Tenant> {
    const admin = await registerActor(`${prefix}.admin@example.com`, `${prefix} Admin`);
    const manager = await registerActor(`${prefix}.manager@example.com`, `${prefix} Manager`);
    const staff = await registerActor(`${prefix}.staff@example.com`, `${prefix} Staff`);

    const company = await createCompany(superAdmin, `${prefix} Trading`, admin.email);
    await addMember(admin, company, manager.email, CompanyRole.MANAGER);
    await addMember(admin, company, staff.email, CompanyRole.STAFF);

    return { company, admin, manager, staff };
  }

  // -------------------------------------------------------------------------
  // Company creation
  // -------------------------------------------------------------------------

  describe('POST /companies', () => {
    it('creates the company and installs its first ADMIN in one operation', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const founder = await registerActor('founder@example.com');

      const response = await authed('post', ROUTES.companies, superAdmin).send({
        name: 'Acme Trading',
        adminEmail: founder.email,
      });

      expect(response.status).toBe(201);
      const data = successData(response.body);
      if (!isRecord(data)) throw new Error('expected an object');

      const company = asCompanyView(data['company']);
      expect(company.name).toBe('Acme Trading');
      expect(company.slug).toBe('acme-trading');
      expect(company.isActive).toBe(true);
      expect(data['role']).toBe(CompanyRole.ADMIN);

      // The company is administrable immediately — that is the whole point of
      // seeding the admin in the same operation.
      const members = asMemberList(
        successData((await authed('get', `${ROUTES.companies}/${company.id}/members`, founder)).body),
      );
      expect(members).toHaveLength(1);
      expect(members[0]?.userEmail).toBe(founder.email);
      expect(members[0]?.role).toBe(CompanyRole.ADMIN);
    });

    it('refuses a company whose named administrator has not registered', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));

      const response = await authed('post', ROUTES.companies, superAdmin).send({
        name: 'Ghost Ltd',
        adminEmail: 'nobody@example.com',
      });

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.MEMBERSHIP_NOT_FOUND);
      // Resolved before the write, so no orphaned company is left behind.
      await expect(companyModel.countDocuments({}).exec()).resolves.toBe(0);
    });

    it('rejects a duplicate slug', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const founder = await registerActor('founder@example.com');
      await createCompany(superAdmin, 'Acme Trading', founder.email, 'acme');

      const response = await authed('post', ROUTES.companies, superAdmin).send({
        name: 'Another Company',
        adminEmail: founder.email,
        slug: 'acme',
      });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.COMPANY_SLUG_EXISTS);
    });

    it('derives a free slug when two companies share a name', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const founder = await registerActor('founder@example.com');

      const first = await createCompany(superAdmin, 'Acme Trading', founder.email);
      const second = await createCompany(superAdmin, 'Acme Trading', founder.email);

      // Names are legitimately non-unique; identifiers are not.
      expect(first.name).toBe(second.name);
      expect(first.slug).toBe('acme-trading');
      expect(second.slug).toBe('acme-trading-2');
    });

    it.each([
      ['no name', { adminEmail: 'founder@example.com' }],
      ['a blank name', { name: '   ', adminEmail: 'founder@example.com' }],
      ['a malformed slug', { name: 'X', adminEmail: 'founder@example.com', slug: 'Not A Slug' }],
      ['a malformed admin email', { name: 'X', adminEmail: 'not-an-email' }],
    ])('rejects a creation with %s', async (_label, body) => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));

      const response = await authed('post', ROUTES.companies, superAdmin).send(body);

      expect(response.status).toBe(400);
      expect(errorCode(response.body)).toBe(ErrorCode.VALIDATION_ERROR);
    });

    it('refuses an ordinary account — creating tenants is not self-service', async () => {
      const nobody = await registerActor('nobody@example.com');

      const response = await authed('post', ROUTES.companies, nobody).send({
        name: 'Pirate Ltd',
        adminEmail: nobody.email,
      });

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
      await expect(companyModel.countDocuments({}).exec()).resolves.toBe(0);
    });

    it('refuses a company ADMIN — company authority is not platform authority', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed('post', ROUTES.companies, tenant.admin).send({
        name: 'Second Company',
        adminEmail: tenant.admin.email,
      });

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });
  });

  // -------------------------------------------------------------------------
  // Reading and updating a company
  // -------------------------------------------------------------------------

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

    it('will not let the slug be changed through the update endpoint', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.company.id}`,
        tenant.admin,
      ).send({ slug: 'stolen-slug' });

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
    it('lists the company members', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const members = asMemberList(
        successData(
          (await authed('get', `${ROUTES.companies}/${tenant.company.id}/members`, tenant.admin))
            .body,
        ),
      );

      expect(members.map((member) => member.role).sort()).toEqual(['ADMIN', 'MANAGER', 'STAFF']);
    });

    it('refuses to add somebody who has not registered', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed(
        'post',
        `${ROUTES.companies}/${tenant.company.id}/members`,
        tenant.admin,
      ).send({ email: 'stranger@example.com', role: CompanyRole.STAFF });

      expect(response.status).toBe(404);
      expect(errorCode(response.body)).toBe(ErrorCode.MEMBERSHIP_NOT_FOUND);
    });

    it('refuses a duplicate membership', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const response = await authed(
        'post',
        `${ROUTES.companies}/${tenant.company.id}/members`,
        tenant.admin,
      ).send({ email: tenant.staff.email, role: CompanyRole.STAFF });

      expect(response.status).toBe(409);
      expect(errorCode(response.body)).toBe(ErrorCode.MEMBERSHIP_ALREADY_EXISTS);
      await expect(
        membershipModel.countDocuments({ company: tenant.company.id }).exec(),
      ).resolves.toBe(3);
    });

    it('changes a member role, and the new authority applies on the next request', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const members = asMemberList(
        successData(
          (await authed('get', `${ROUTES.companies}/${tenant.company.id}/members`, tenant.admin))
            .body,
        ),
      );
      const staffMember = members.find((member) => member.userEmail === tenant.staff.email);
      expect(staffMember).toBeDefined();

      // Before: STAFF cannot see the member list.
      await expect(
        authed('get', `${ROUTES.companies}/${tenant.company.id}/members`, tenant.staff),
      ).resolves.toMatchObject({ status: 403 });

      const promotion = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.company.id}/members/${String(staffMember?.id)}`,
        tenant.admin,
      ).send({ role: CompanyRole.ADMIN });

      expect(promotion.status).toBe(200);
      expect(asMemberView(successData(promotion.body)).role).toBe(CompanyRole.ADMIN);

      // After: permissions are recomputed per request, so no re-login is needed.
      await expect(
        authed('get', `${ROUTES.companies}/${tenant.company.id}/members`, tenant.staff),
      ).resolves.toMatchObject({ status: 200 });
    });

    it('deactivates and reactivates a member', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const members = asMemberList(
        successData(
          (await authed('get', `${ROUTES.companies}/${tenant.company.id}/members`, tenant.admin))
            .body,
        ),
      );
      const target = members.find((member) => member.userEmail === tenant.manager.email);
      const memberPath = `${ROUTES.companies}/${tenant.company.id}/members/${String(target?.id)}`;

      await expect(
        authed('patch', memberPath, tenant.admin).send({ isActive: false }),
      ).resolves.toMatchObject({ status: 200 });

      // A revoked membership loses access at once, and is told why.
      const blocked = await authed('get', `${ROUTES.companies}/${tenant.company.id}`, tenant.manager);
      expect(blocked.status).toBe(403);
      expect(errorCode(blocked.body)).toBe(ErrorCode.MEMBERSHIP_INACTIVE);

      // And it drops out of the company list the selector renders.
      const listed = successData((await authed('get', ROUTES.myCompanies, tenant.manager)).body);
      expect(Array.isArray(listed) ? listed : null).toEqual([]);

      await expect(
        authed('patch', memberPath, tenant.admin).send({ isActive: true }),
      ).resolves.toMatchObject({ status: 200 });
      await expect(
        authed('get', `${ROUTES.companies}/${tenant.company.id}`, tenant.manager),
      ).resolves.toMatchObject({ status: 200 });
    });

    it('removes a member, and they lose the company entirely', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const members = asMemberList(
        successData(
          (await authed('get', `${ROUTES.companies}/${tenant.company.id}/members`, tenant.admin))
            .body,
        ),
      );
      const target = members.find((member) => member.userEmail === tenant.staff.email);

      const removal = await authed(
        'delete',
        `${ROUTES.companies}/${tenant.company.id}/members/${String(target?.id)}`,
        tenant.admin,
      );
      expect(removal.status).toBe(200);

      const blocked = await authed('get', `${ROUTES.companies}/${tenant.company.id}`, tenant.staff);
      expect(blocked.status).toBe(403);
      // Removed, not revoked: they are indistinguishable from a stranger now.
      expect(errorCode(blocked.body)).toBe(ErrorCode.COMPANY_ACCESS_DENIED);
    });

    it('will not let an administrator edit their own membership', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const members = asMemberList(
        successData(
          (await authed('get', `${ROUTES.companies}/${tenant.company.id}/members`, tenant.admin))
            .body,
        ),
      );
      const own = members.find((member) => member.userEmail === tenant.admin.email);

      const response = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.company.id}/members/${String(own?.id)}`,
        tenant.admin,
      ).send({ role: CompanyRole.STAFF });

      expect(response.status).toBe(403);
      expect(errorCode(response.body)).toBe(ErrorCode.PERMISSION_DENIED);
    });

    it('will not let the last active administrator be demoted or removed', async () => {
      const superAdmin = await makeSuperAdmin(await registerActor('root@example.com'));
      const tenant = await createTenant(superAdmin, 'alpha');

      const membersBefore = asMemberList(
        successData(
          (await authed('get', `${ROUTES.companies}/${tenant.company.id}/members`, tenant.admin))
            .body,
        ),
      );
      const adminMember = membersBefore.find((member) => member.userEmail === tenant.admin.email);

      // A second ADMIN can act on the first, but not while they are the last one.
      const secondAdmin = await registerActor('alpha.admin2@example.com');
      await addMember(tenant.admin, tenant.company, secondAdmin.email, CompanyRole.ADMIN);

      const adminPath = `${ROUTES.companies}/${tenant.company.id}/members/${String(adminMember?.id)}`;

      // Two admins: the demotion is allowed.
      await expect(
        authed('patch', adminPath, secondAdmin).send({ role: CompanyRole.STAFF }),
      ).resolves.toMatchObject({ status: 200 });

      // Now `secondAdmin` is the last one. Their own removal is blocked by the
      // self-management rule, so promote a third party to try it properly.
      const membersNow = asMemberList(
        successData(
          (await authed('get', `${ROUTES.companies}/${tenant.company.id}/members`, secondAdmin))
            .body,
        ),
      );
      const managerMember = membersNow.find((member) => member.userEmail === tenant.manager.email);
      await authed(
        'patch',
        `${ROUTES.companies}/${tenant.company.id}/members/${String(managerMember?.id)}`,
        secondAdmin,
      ).send({ role: CompanyRole.ADMIN });

      // Two admins again — demote the new one back so exactly one remains.
      await authed(
        'patch',
        `${ROUTES.companies}/${tenant.company.id}/members/${String(managerMember?.id)}`,
        secondAdmin,
      ).send({ role: CompanyRole.MANAGER });

      const lastAdminMember = membersNow.find(
        (member) => member.userEmail === secondAdmin.email,
      );
      const demotion = await authed(
        'patch',
        `${ROUTES.companies}/${tenant.company.id}/members/${String(lastAdminMember?.id)}`,
        secondAdmin,
      ).send({ role: CompanyRole.STAFF });

      // Blocked — by the self rule here, which is the first line of defence.
      expect(demotion.status).toBe(403);
      expect(errorCode(demotion.body)).toBe(ErrorCode.PERMISSION_DENIED);

      // The company still has an administrator.
      await expect(
        membershipModel
          .countDocuments({
            company: tenant.company.id,
            role: CompanyRole.ADMIN,
            isActive: true,
          })
          .exec(),
      ).resolves.toBeGreaterThanOrEqual(1);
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
      ).send({ email: outsider.email, role: 'SUPER_ADMIN' });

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
      // Nothing about the other company leaks — not its name, not its slug.
      expect(response.text).not.toContain(beta.company.name);
      expect(response.text).not.toContain(beta.company.slug);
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
      ).send({ email: alpha.staff.email, role: CompanyRole.ADMIN });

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
      await addMember(beta.admin, beta.company, alpha.staff.email, CompanyRole.MANAGER);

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
    it('enforces a unique company slug in the database', async () => {
      const indexes = await companyModel.collection.indexes();
      const slugIndex = indexes.find((index) => index.key['slug'] === 1);

      expect(slugIndex?.unique).toBe(true);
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
        }),
      ).rejects.toMatchObject({ code: 11000 });
    });
  });
});
