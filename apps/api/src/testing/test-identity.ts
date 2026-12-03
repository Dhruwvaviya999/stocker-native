/**
 * Identity fixtures for the e2e suites, now that there is no public
 * registration endpoint.
 *
 * Two ways to get an authenticated actor:
 *
 *   createTestUser    inserts an account directly (UsersService +
 *                     PasswordService) and mints an access token with
 *                     TokenService. For SUPER_ADMINs and for "outsiders" with
 *                     no company — a MEMBER without a membership has no login
 *                     endpoint any more.
 *
 *   createTestCompany goes through the REAL endpoints: POST /companies (as a
 *                     SUPER_ADMIN) creates the company and admin01, POST
 *                     /companies/:id/members creates the other roles, and each
 *                     actor's token comes from POST /auth/login with company
 *                     code + username + password.
 *
 * EXCLUDED FROM THE BUILD (`src/testing` is in tsconfig.build.json's exclude).
 */
import type { INestApplication } from '@nestjs/common';
import type { Server } from 'node:http';
import request from 'supertest';

import { PasswordService } from '@/modules/auth/password.service';
import { TokenService } from '@/modules/auth/token.service';
import type { CompanyRole } from '@/modules/companies/enums/company-role.enum';
import { GlobalRole } from '@/modules/users/enums/global-role.enum';
import { UsersService } from '@/modules/users/users.service';

/** Satisfies the password policy (upper, lower, digit, 8+). */
export const TEST_PASSWORD = 'Correct-Horse-9';

export interface TestActor {
  email: string;
  userId: string;
  token: string;
}

export interface TestCompanyMember extends TestActor {
  name: string;
  username: string;
  membershipId: string;
}

export interface TestCompany {
  companyId: string;
  code: string;
  admin: TestCompanyMember;
  /** In the order the roles were requested. */
  members: TestCompanyMember[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function dataOf(body: unknown, label: string): Record<string, unknown> {
  if (!isRecord(body) || body['success'] !== true || !isRecord(body['data'])) {
    throw new Error(`${label}: unexpected response ${JSON.stringify(body)}`);
  }
  return body['data'];
}

let counter = 0;
function nextSuffix(): string {
  counter += 1;
  return `${String(process.pid % 1000)}${String(counter)}`;
}

/** A fresh, valid company code (letters then digits, max 12). */
export function uniqueCompanyCode(prefix = 'T'): string {
  return `${prefix.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4) || 'T'}${nextSuffix()}`.slice(
    0,
    12,
  );
}

export interface CreateTestUserInput {
  name?: string;
  email?: string;
  globalRole?: GlobalRole;
  password?: string;
}

/** Inserts a user and mints an access token for it. No company involved. */
export async function createTestUser(
  app: INestApplication,
  input: CreateTestUserInput = {},
): Promise<TestActor> {
  const users = app.get(UsersService);
  const passwords = app.get(PasswordService);
  const tokens = app.get(TokenService);

  const email = input.email ?? `user.${nextSuffix()}@identity.test`;
  const user = await users.create({
    name: input.name ?? 'Test User',
    email,
    passwordHash: await passwords.hash(input.password ?? TEST_PASSWORD),
    globalRole: input.globalRole ?? GlobalRole.MEMBER,
  });
  const userId = user._id.toString();
  return { email, userId, token: await tokens.signAccessToken(userId) };
}

/** A SUPER_ADMIN with a token, for creating companies. */
export function createTestSuperAdmin(app: INestApplication): Promise<TestActor> {
  return createTestUser(app, { name: 'Platform Root', globalRole: GlobalRole.SUPER_ADMIN });
}

/** POST /auth/login → access token. Throws unless the login succeeds. */
export async function loginCompanyUser(
  server: Server,
  companyCode: string,
  username: string,
  password = TEST_PASSWORD,
): Promise<string> {
  const response = await request(server)
    .post('/api/v1/auth/login')
    .send({ companyCode, username, password });
  const data = dataOf(response.body, `login ${companyCode}/${username}`);
  if (typeof data['accessToken'] !== 'string') {
    throw new Error(`login ${companyCode}/${username}: no access token`);
  }
  return data['accessToken'];
}

function memberFrom(
  view: Record<string, unknown>,
  email: string,
  token: string,
): TestCompanyMember {
  const user = view['user'];
  if (!isRecord(user) || typeof view['username'] !== 'string') {
    throw new Error(`unexpected member payload ${JSON.stringify(view)}`);
  }
  return {
    email,
    name: String(user['name']),
    userId: String(user['id']),
    token,
    username: view['username'],
    membershipId: String(view['id']),
  };
}

export interface CreateTestCompanyInput {
  /** The SUPER_ADMIN creating the company. Created on the fly when omitted. */
  root?: TestActor;
  name?: string;
  code?: string;
  /** Members to create after admin01, as the admin. */
  roles?: readonly CompanyRole[];
  /** Used to build each member's email: `<prefix>.<role>.<n>@<code>.test`. */
  emailPrefix?: string;
  adminName?: string;
  /** Display names for `roles`, index for index. */
  memberNames?: readonly string[];
}

/**
 * A company with admin01 plus the requested members, all through the real
 * endpoints, each with a token from the real company login.
 */
export async function createTestCompany(
  app: INestApplication,
  input: CreateTestCompanyInput = {},
): Promise<TestCompany> {
  const server = app.getHttpServer() as Server;
  const root = input.root ?? (await createTestSuperAdmin(app));
  const code = input.code ?? uniqueCompanyCode();
  const domain = `${code.toLowerCase()}.test`;
  const prefix = input.emailPrefix ?? 'member';

  const adminEmail = `${prefix}.admin01.${nextSuffix()}@${domain}`;
  const created = await request(server)
    .post('/api/v1/companies')
    .set('Authorization', `Bearer ${root.token}`)
    .send({
      name: input.name ?? `Company ${code}`,
      code,
      admin: { name: input.adminName ?? 'Admin One', password: TEST_PASSWORD, email: adminEmail },
    });
  const createdData = dataOf(created.body, `create company ${code}`);
  const company = createdData['company'];
  const adminView = createdData['admin'];
  if (!isRecord(company) || !isRecord(adminView)) {
    throw new Error(`unexpected company payload ${JSON.stringify(createdData)}`);
  }
  const companyId = String(company['id']);
  const storedCode = String(company['code']);

  const adminToken = await loginCompanyUser(server, storedCode, String(adminView['username']));
  const admin = memberFrom(adminView, adminEmail, adminToken);

  const members: TestCompanyMember[] = [];
  const roles = input.roles ?? [];
  for (const [index, role] of roles.entries()) {
    const email = `${prefix}.${role.toLowerCase()}.${nextSuffix()}@${domain}`;
    const added = await request(server)
      .post(`/api/v1/companies/${companyId}/members`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        name: input.memberNames?.[index] ?? `${role} Person`,
        role,
        password: TEST_PASSWORD,
        email,
      });
    const view = dataOf(added.body, `create ${role} in ${storedCode}`);
    const token = await loginCompanyUser(server, storedCode, String(view['username']));
    members.push(memberFrom(view, email, token));
  }

  return { companyId, code: storedCode, admin, members };
}
