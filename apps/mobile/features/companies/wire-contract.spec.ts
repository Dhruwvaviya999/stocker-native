/**
 * The company-identity and authentication wire contract, asserted against
 * literal server-shaped payloads.
 *
 * Same discipline as `features/inventory/wire-contract.spec.ts`: payloads are
 * written by hand in the SERVER's shape (copied from the API's response DTOs —
 * `CompanyView`, `CompanyMembershipView`, `CompanyMemberView`, `AuthResponse`),
 * and pushed through the REAL transport functions, so a schema drift fails here
 * instead of on a device. Request bodies are asserted too: the API runs with
 * `forbidNonWhitelisted`, so an extra or renamed field is a 400 in production.
 *
 * Contract, as of the company-code / username rework:
 *   Company              { id, name, code, isActive }          (no `slug`)
 *   CompanyMembership    { company, membershipId, role, username, isActive }
 *   CompanyMember        { id, username, user: { id, name, email|null }, role, isActive, createdAt }
 *   AuthUser.email       string | null
 *   POST /auth/login           { companyCode, username, password } -> AuthResponse + company
 *   POST /auth/platform/login  { identifier, password }            -> AuthResponse
 *   POST /companies            { name, code, admin: { name, password, email? } } -> { company, admin }
 *   POST /companies/:id/members                 { name, role, password, email? }
 *   POST /companies/:id/members/:mid/password   { password }
 */

jest.mock('@/lib/api', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/lib/api'),
  apiGet: jest.fn(),
  apiPatch: jest.fn(),
  apiPost: jest.fn(),
  apiDelete: jest.fn(),
}));

import { login, platformLogin } from '@/features/auth/api';
import { apiGet, apiPost } from '@/lib/api';

import {
  createCompany,
  createCompanyMember,
  fetchAllCompanies,
  fetchCompanyMembers,
  fetchMyCompanies,
  resetCompanyMemberPassword,
} from './api';

const mockGet = apiGet as jest.MockedFunction<typeof apiGet>;
const mockPost = apiPost as jest.MockedFunction<typeof apiPost>;

const SERVER_COMPANY = { id: 'c-1', name: 'Step Enterprise', code: 'STEP', isActive: true };

const SERVER_MEMBERSHIP = {
  company: SERVER_COMPANY,
  membershipId: 'm-1',
  role: 'ADMIN',
  username: 'admin01',
  isActive: true,
};

const SERVER_MEMBER = {
  id: 'm-2',
  username: 'staff01',
  user: { id: 'u-2', name: 'Asha Rao', email: null },
  role: 'STAFF',
  isActive: true,
  createdAt: '2026-11-26T10:00:00.000Z',
};

const SERVER_USER = {
  id: 'u-1',
  name: 'Ravi Shah',
  email: null,
  globalRole: 'MEMBER',
  isActive: true,
};

const TOKENS = { accessToken: 'a', refreshToken: 'r', expiresIn: 900 };

beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
});

describe('POST /auth/login', () => {
  it('sends companyCode + username + password, normalised, and nothing else', async () => {
    mockPost.mockResolvedValueOnce({ user: SERVER_USER, ...TOKENS, company: SERVER_MEMBERSHIP });

    await login({ companyCode: ' step ', username: 'Admin01', password: ' p ' });

    expect(mockPost).toHaveBeenCalledWith('/api/v1/auth/login', {
      companyCode: 'STEP',
      username: 'admin01',
      // Passwords are never trimmed.
      password: ' p ',
    });
  });

  it('parses the response including the company signed into', async () => {
    mockPost.mockResolvedValueOnce({ user: SERVER_USER, ...TOKENS, company: SERVER_MEMBERSHIP });

    const result = await login({ companyCode: 'STEP', username: 'admin01', password: 'x' });

    expect(result.company.company.code).toBe('STEP');
    expect(result.company.username).toBe('admin01');
    expect(result.user.email).toBeNull();
  });

  it('rejects a response that still carries the old slug shape', async () => {
    mockPost.mockResolvedValueOnce({
      user: SERVER_USER,
      ...TOKENS,
      company: {
        ...SERVER_MEMBERSHIP,
        company: { id: 'c-1', name: 'Step', slug: 'step', isActive: true },
      },
    });

    await expect(
      login({ companyCode: 'STEP', username: 'admin01', password: 'x' }),
    ).rejects.toThrow();
  });
});

describe('POST /auth/platform/login', () => {
  it('sends identifier + password and parses a company-less session', async () => {
    mockPost.mockResolvedValueOnce({
      user: { ...SERVER_USER, email: 'ops@example.com', globalRole: 'SUPER_ADMIN' },
      ...TOKENS,
    });

    const result = await platformLogin({ identifier: ' ops@example.com ', password: 'x' });

    expect(mockPost).toHaveBeenCalledWith('/api/v1/auth/platform/login', {
      identifier: 'ops@example.com',
      password: 'x',
    });
    expect(result.user.globalRole).toBe('SUPER_ADMIN');
    expect(result.company).toBeUndefined();
  });
});

describe('company reads', () => {
  it('parses /companies/mine memberships with username and code', async () => {
    mockGet.mockResolvedValueOnce([SERVER_MEMBERSHIP]);

    const [membership] = await fetchMyCompanies();

    expect(membership?.company.code).toBe('STEP');
    expect(membership?.username).toBe('admin01');
  });

  it('parses the member list with nullable email', async () => {
    mockGet.mockResolvedValueOnce([SERVER_MEMBER]);

    const [member] = await fetchCompanyMembers('c-1');

    expect(member?.username).toBe('staff01');
    expect(member?.user.email).toBeNull();
  });

  it('parses the platform company list', async () => {
    mockGet.mockResolvedValueOnce([SERVER_COMPANY]);

    await expect(fetchAllCompanies()).resolves.toEqual([SERVER_COMPANY]);
    expect(mockGet).toHaveBeenCalledWith('/api/v1/companies', undefined);
  });
});

describe('company writes', () => {
  it('creates a member with name, role, password — no username, no blank email', async () => {
    mockPost.mockResolvedValueOnce(SERVER_MEMBER);

    const created = await createCompanyMember('c-1', {
      name: 'Asha Rao',
      role: 'STAFF',
      password: 'Password123',
      email: '',
    });

    expect(mockPost).toHaveBeenCalledWith('/api/v1/companies/c-1/members', {
      name: 'Asha Rao',
      role: 'STAFF',
      password: 'Password123',
    });
    expect(created.username).toBe('staff01');
  });

  it('includes a provided email', async () => {
    mockPost.mockResolvedValueOnce({ ...SERVER_MEMBER, user: { ...SERVER_MEMBER.user, email: 'a@b.co' } });

    await createCompanyMember('c-1', {
      name: 'Asha Rao',
      role: 'STAFF',
      password: 'Password123',
      email: 'a@b.co',
    });

    expect(mockPost.mock.calls[0]?.[1]).toEqual({
      name: 'Asha Rao',
      role: 'STAFF',
      password: 'Password123',
      email: 'a@b.co',
    });
  });

  it('resets a password with only { password }', async () => {
    mockPost.mockResolvedValueOnce(null);

    await resetCompanyMemberPassword('c-1', 'm-2', 'NewPassword1');

    expect(mockPost).toHaveBeenCalledWith('/api/v1/companies/c-1/members/m-2/password', {
      password: 'NewPassword1',
    });
  });

  it('creates a company with its first admin and parses { company, admin }', async () => {
    mockPost.mockResolvedValueOnce({
      company: SERVER_COMPANY,
      admin: { ...SERVER_MEMBER, username: 'admin01', role: 'ADMIN' },
    });

    const result = await createCompany({
      name: ' Step Enterprise ',
      code: 'step',
      admin: { name: 'Ravi Shah', password: 'Password123', email: '' },
    });

    expect(mockPost).toHaveBeenCalledWith('/api/v1/companies', {
      name: 'Step Enterprise',
      code: 'STEP',
      admin: { name: 'Ravi Shah', password: 'Password123' },
    });
    expect(result.admin.username).toBe('admin01');
    expect(result.company.code).toBe('STEP');
  });
});
