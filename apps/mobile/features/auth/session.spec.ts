/**
 * The session bridge (sections 17, 20, 22, 24): secure storage <-> axios <->
 * the auth and company stores.
 *
 * Only the network transport (`./api`) is mocked. Token storage and both
 * Zustand stores are the real ones, so these tests cover the actual wiring a
 * launch depends on — including how the active company is settled, which is the
 * part with the most ways to go wrong.
 */

import { getActiveCompanyId, loadTokens, saveActiveCompanyId, saveTokens } from '@/lib/auth';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';

import { endSession, refreshTokens, restoreSession, selectCompany, startSession } from './session';
import type { AuthResponse, AuthUser, CurrentUser } from './types';

jest.mock('./api', () => ({
  fetchMe: jest.fn(),
  refreshSession: jest.fn(),
  login: jest.fn(),
  register: jest.fn(),
  logoutRequest: jest.fn(),
}));

const api = jest.requireMock('./api') as {
  fetchMe: jest.Mock<Promise<CurrentUser>, []>;
  refreshSession: jest.Mock<Promise<AuthResponse>, [string]>;
};

const USER: AuthUser = {
  id: 'user-1',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  globalRole: 'MEMBER',
  isActive: true,
};

function membership(id: string, name: string, role: 'ADMIN' | 'MANAGER' | 'STAFF') {
  return {
    company: { id, name, code: name.toUpperCase().replace(/[^A-Z0-9]/g, ''), isActive: true },
    username: 'user01',
    membershipId: `m-${id}`,
    role,
    isActive: true,
  };
}

const ALPHA = membership('company-a', 'Alpha', 'ADMIN');
const BETA = membership('company-b', 'Beta', 'STAFF');

function currentUser(overrides: Partial<CurrentUser> = {}): CurrentUser {
  return {
    user: USER,
    companies: [],
    activeCompany: null,
    permissions: [],
    ...overrides,
  };
}

function authResponse(overrides: Partial<AuthResponse> = {}): AuthResponse {
  return {
    user: USER,
    accessToken: 'access-1',
    refreshToken: 'refresh-1',
    expiresIn: 900,
    ...overrides,
  };
}

beforeEach(() => {
  useAuthStore.setState({ status: 'loading', user: null });
  useCompanyStore.setState({
    companies: [],
    activeCompanyId: null,
    permissions: new Set<string>(),
  });
  api.fetchMe.mockReset();
  api.refreshSession.mockReset();
});

describe('startSession', () => {
  it('stores the tokens, marks the store authenticated and loads companies', async () => {
    api.fetchMe.mockResolvedValueOnce(
      currentUser({ companies: [ALPHA], activeCompany: ALPHA, permissions: ['company:read'] }),
    );

    await startSession(authResponse());

    await expect(loadTokens()).resolves.toEqual({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
    });
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useCompanyStore.getState().companies).toEqual([ALPHA]);
  });

  it('still signs the user in when the company lookup fails', async () => {
    api.fetchMe.mockRejectedValue(new Error('offline'));

    await startSession(authResponse());

    // The credentials are valid and stored, so refusing the sign-in would be
    // wrong. They land on the company screen and can retry from there.
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useCompanyStore.getState().companies).toEqual([]);
    expect(useCompanyStore.getState().activeCompanyId).toBeNull();
  });
});

describe('endSession', () => {
  it('clears the credentials, the user, the company and the remembered choice', async () => {
    await saveTokens({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    await saveActiveCompanyId('company-a');
    useCompanyStore.setState({ companies: [ALPHA], activeCompanyId: 'company-a' });

    await endSession();

    await expect(loadTokens()).resolves.toBeNull();
    // The next person to sign in on this device must not inherit the company.
    await expect(getActiveCompanyId()).resolves.toBeNull();
    expect(useAuthStore.getState().status).toBe('unauthenticated');
    expect(useCompanyStore.getState().companies).toEqual([]);
    expect(useCompanyStore.getState().activeCompanyId).toBeNull();
  });
});

describe('restoreSession', () => {
  it('resolves to unauthenticated when nothing is stored', async () => {
    await restoreSession();

    expect(api.fetchMe).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe('unauthenticated');
  });

  it('signs the user out when the server rejects the stored session', async () => {
    await saveTokens({ accessToken: 'stale', refreshToken: 'stale' });
    api.fetchMe.mockRejectedValue(new Error('401'));

    await restoreSession();

    await expect(loadTokens()).resolves.toBeNull();
    expect(useAuthStore.getState().status).toBe('unauthenticated');
  });

  it('auto-selects the only company, so a single-company user sees no picker', async () => {
    await saveTokens({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    api.fetchMe
      .mockResolvedValueOnce(currentUser({ companies: [ALPHA] }))
      .mockResolvedValueOnce(
        currentUser({ companies: [ALPHA], activeCompany: ALPHA, permissions: ['company:read'] }),
      );

    await restoreSession();

    expect(useCompanyStore.getState().activeCompanyId).toBe('company-a');
    expect([...useCompanyStore.getState().permissions]).toEqual(['company:read']);
    await expect(getActiveCompanyId()).resolves.toBe('company-a');
  });

  it('leaves a multi-company user with no selection, so the picker is shown', async () => {
    await saveTokens({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    api.fetchMe.mockResolvedValue(currentUser({ companies: [ALPHA, BETA] }));

    await restoreSession();

    expect(useCompanyStore.getState().companies).toHaveLength(2);
    expect(useCompanyStore.getState().activeCompanyId).toBeNull();
  });

  it('restores the company remembered on this device', async () => {
    await saveTokens({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    await saveActiveCompanyId('company-b');
    api.fetchMe.mockResolvedValue(
      currentUser({
        companies: [ALPHA, BETA],
        activeCompany: BETA,
        permissions: ['company:read'],
      }),
    );

    await restoreSession();

    expect(useCompanyStore.getState().activeCompanyId).toBe('company-b');
  });

  it('drops a remembered company the user no longer belongs to', async () => {
    await saveTokens({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    await saveActiveCompanyId('company-gone');
    // The server answers without that company in the list.
    api.fetchMe.mockResolvedValue(currentUser({ companies: [ALPHA, BETA] }));

    await restoreSession();

    // Not signed out — just no longer pointed at a company they cannot enter.
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useCompanyStore.getState().activeCompanyId).toBeNull();
  });

  it('recovers when the remembered company makes the request itself fail', async () => {
    await saveTokens({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    await saveActiveCompanyId('company-revoked');

    // The axios layer sends the stale company, the server refuses the whole
    // call, and a naive implementation would read that as a dead session.
    api.fetchMe
      .mockRejectedValueOnce(new Error('COMPANY_ACCESS_DENIED'))
      .mockResolvedValueOnce(currentUser({ companies: [ALPHA, BETA] }));

    await restoreSession();

    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useCompanyStore.getState().companies).toHaveLength(2);
    expect(useCompanyStore.getState().activeCompanyId).toBeNull();
    await expect(getActiveCompanyId()).resolves.toBeNull();
  });

  it('never leaves the status on loading, so the router can always decide', async () => {
    await restoreSession();

    expect(useAuthStore.getState().status).not.toBe('loading');
  });
});

describe('selectCompany', () => {
  it('switches company and loads the permissions for it', async () => {
    useCompanyStore.setState({ companies: [ALPHA, BETA], activeCompanyId: 'company-a' });
    api.fetchMe.mockResolvedValueOnce(
      currentUser({
        companies: [ALPHA, BETA],
        activeCompany: BETA,
        permissions: ['company:read', 'sale:create'],
      }),
    );

    await selectCompany('company-b');

    expect(useCompanyStore.getState().activeCompanyId).toBe('company-b');
    expect([...useCompanyStore.getState().permissions].sort()).toEqual([
      'company:read',
      'sale:create',
    ]);
    // Remembered, so the next launch lands in the same place.
    await expect(getActiveCompanyId()).resolves.toBe('company-b');
  });

  it('backs the selection out and rethrows when the company cannot be entered', async () => {
    useCompanyStore.setState({ companies: [ALPHA, BETA], activeCompanyId: 'company-a' });
    api.fetchMe.mockRejectedValueOnce(new Error('COMPANY_ACCESS_DENIED'));

    // Rethrowing is what lets the selector report the failure and stay put. If
    // this resolved, the caller would read it as success and navigate into a
    // company the user is not in.
    await expect(selectCompany('company-b')).rejects.toThrow('COMPANY_ACCESS_DENIED');

    // Back to the picker rather than stranded in a company every request will
    // be refused for.
    expect(useCompanyStore.getState().activeCompanyId).toBeNull();
    expect([...useCompanyStore.getState().permissions]).toEqual([]);
    await expect(getActiveCompanyId()).resolves.toBeNull();
  });

  it('grants no permissions when the server reports no active company', async () => {
    useCompanyStore.setState({ companies: [ALPHA], activeCompanyId: null });
    api.fetchMe.mockResolvedValueOnce(
      currentUser({ companies: [ALPHA], activeCompany: null, permissions: ['company:read'] }),
    );

    await selectCompany('company-a');

    // Those permissions belong to no company, so honouring them would show
    // actions the server is about to refuse.
    expect([...useCompanyStore.getState().permissions]).toEqual([]);
  });
});

describe('company store', () => {
  it('drops an active company that disappears from the list', () => {
    useCompanyStore.setState({ companies: [ALPHA, BETA], activeCompanyId: 'company-b' });

    useCompanyStore.getState().setCompanies([ALPHA]);

    expect(useCompanyStore.getState().activeCompanyId).toBeNull();
  });

  it('keeps an active company that is still in the list', () => {
    useCompanyStore.setState({ companies: [ALPHA, BETA], activeCompanyId: 'company-b' });

    useCompanyStore.getState().setCompanies([ALPHA, BETA]);

    expect(useCompanyStore.getState().activeCompanyId).toBe('company-b');
  });
});

describe('refreshTokens', () => {
  it('rotates the stored pair', async () => {
    await saveTokens({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    api.refreshSession.mockResolvedValueOnce(
      authResponse({ accessToken: 'access-2', refreshToken: 'refresh-2' }),
    );

    await expect(refreshTokens()).resolves.toBe(true);

    expect(api.refreshSession).toHaveBeenCalledWith('refresh-1');
    await expect(loadTokens()).resolves.toEqual({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
    });
  });

  it('reports failure without a stored refresh token', async () => {
    await expect(refreshTokens()).resolves.toBe(false);
    expect(api.refreshSession).not.toHaveBeenCalled();
  });

  it('ends the session when the refresh is rejected', async () => {
    await saveTokens({ accessToken: 'access-1', refreshToken: 'revoked' });
    api.refreshSession.mockRejectedValueOnce(new Error('AUTH_REFRESH_INVALID'));

    await expect(refreshTokens()).resolves.toBe(false);

    await expect(loadTokens()).resolves.toBeNull();
    expect(useAuthStore.getState().status).toBe('unauthenticated');
  });

  it('coalesces concurrent callers into a single refresh request', async () => {
    await saveTokens({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    api.refreshSession.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return authResponse({ accessToken: 'access-2', refreshToken: 'refresh-2' });
    });

    const results = await Promise.all([refreshTokens(), refreshTokens(), refreshTokens()]);

    expect(results).toEqual([true, true, true]);
    expect(api.refreshSession).toHaveBeenCalledTimes(1);
  });
});
