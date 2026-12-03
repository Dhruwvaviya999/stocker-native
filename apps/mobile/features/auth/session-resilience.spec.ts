/**
 * Session resilience (sections 18, 20, 27, 55, 56 and 72).
 *
 * The question every test here asks is the same one: does a NETWORK failure get
 * treated as a SESSION failure? It must not. A signed-in warehouse worker who
 * walks into a cold store and comes back to a login screen has been logged out
 * by their building, and the credentials in the keychain were valid the whole
 * time.
 *
 * Same harness as `session.spec.ts`: only `./api` is mocked, so token storage,
 * the snapshot, both stores and the whole wiring are the real ones.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

import { setNetworkState } from '@/jest.setup';
import { ApiError } from '@/lib/api';
import { loadSessionSnapshot, loadTokens, saveActiveCompanyId, saveTokens } from '@/lib/auth';
import { refreshNetworkStatus, resetNetworkMonitorForTests } from '@/lib/network';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';

import { endSession, refreshTokens, restoreSession, revalidateSession } from './session';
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

const ALPHA = {
  company: { id: 'company-a', name: 'Alpha', code: 'ALPHA', isActive: true },
  username: 'user01',
  membershipId: 'm-a',
  role: 'ADMIN' as const,
  isActive: true,
};

function currentUser(overrides: Partial<CurrentUser> = {}): CurrentUser {
  return { user: USER, companies: [], activeCompany: null, permissions: [], ...overrides };
}

/** No response, no status — the shape of a request that never arrived. */
function transportFailure(): ApiError {
  return new ApiError('Unable to reach the server.', { code: 'NETWORK_ERROR' });
}

/** The server answered, and the answer was "your session is over". */
function sessionRejected(): ApiError {
  return new ApiError('Session expired.', { code: 'AUTH_REFRESH_INVALID', status: 401 });
}

async function goOffline(): Promise<void> {
  setNetworkState({ isConnected: false, isInternetReachable: false });
  await refreshNetworkStatus();
}

beforeEach(() => {
  useAuthStore.setState({ status: 'loading', user: null, verified: false });
  useCompanyStore.setState({
    companies: [],
    activeCompanyId: null,
    permissions: new Set<string>(),
  });
  api.fetchMe.mockReset();
  api.refreshSession.mockReset();
});

afterEach(() => {
  resetNetworkMonitorForTests();
});

/* -------------------------------------------------------------------------- */
/* Starting offline                                                           */
/* -------------------------------------------------------------------------- */

describe('starting with no connection', () => {
  it('does not even try /auth/me when the device reports no network', async () => {
    // Not an optimisation: it is what stops the splash screen being held for
    // the whole boot timeout on a phone in aeroplane mode.
    await saveTokens({ accessToken: 'a', refreshToken: 'r' });
    await goOffline();

    await restoreSession();

    expect(api.fetchMe).not.toHaveBeenCalled();
  });

  it('brings the app up from the last confirmed /auth/me', async () => {
    api.fetchMe.mockResolvedValue(
      currentUser({ companies: [ALPHA], activeCompany: ALPHA, permissions: ['product:read'] }),
    );
    await saveTokens({ accessToken: 'a', refreshToken: 'r' });

    // One good launch captures the snapshot...
    await restoreSession();
    expect(useAuthStore.getState().verified).toBe(true);
    expect(await loadSessionSnapshot()).not.toBeNull();

    // ...and the next one, offline, uses it.
    useAuthStore.setState({ status: 'loading', user: null, verified: false });
    useCompanyStore.setState({ companies: [], activeCompanyId: null, permissions: new Set() });
    api.fetchMe.mockClear();
    await goOffline();

    await restoreSession();

    expect(api.fetchMe).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useAuthStore.getState().user?.id).toBe(USER.id);
    expect(useCompanyStore.getState().activeCompanyId).toBe('company-a');
    expect(useCompanyStore.getState().permissions.has('product:read')).toBe(true);
  });

  it('marks that session UNVERIFIED, because the server has not confirmed it', async () => {
    api.fetchMe.mockResolvedValue(currentUser({ companies: [ALPHA], activeCompany: ALPHA }));
    await saveTokens({ accessToken: 'a', refreshToken: 'r' });
    await restoreSession();

    useAuthStore.setState({ status: 'loading', user: null, verified: false });
    await goOffline();
    await restoreSession();

    expect(useAuthStore.getState().verified).toBe(false);
  });

  it('stays signed in with no snapshot at all, rather than demanding a login it cannot serve', async () => {
    // There are valid credentials in the keychain and no way to check them.
    // A login form is not an option: it needs the same network.
    await saveTokens({ accessToken: 'a', refreshToken: 'r' });
    await goOffline();

    await restoreSession();

    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useAuthStore.getState().verified).toBe(false);
    await expect(loadTokens()).resolves.not.toBeNull();
  });

  it('keeps the session when /auth/me is attempted and gets no answer', async () => {
    // The device thought it was online. It was wrong, which is exactly the case
    // `isInternetReachable` cannot always catch.
    api.fetchMe.mockResolvedValueOnce(currentUser({ companies: [ALPHA], activeCompany: ALPHA }));
    await saveTokens({ accessToken: 'a', refreshToken: 'r' });
    await restoreSession();

    useAuthStore.setState({ status: 'loading', user: null, verified: false });
    api.fetchMe.mockRejectedValue(transportFailure());

    await restoreSession();

    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useAuthStore.getState().verified).toBe(false);
  });

  it('DOES sign the user out when the server answers that the session is over', async () => {
    // The other half of the rule. Offline is not a sign-out; a refusal is.
    await saveTokens({ accessToken: 'a', refreshToken: 'r' });
    api.fetchMe.mockRejectedValue(sessionRejected());

    await restoreSession();

    expect(useAuthStore.getState().status).toBe('unauthenticated');
    await expect(loadTokens()).resolves.toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Revalidation                                                               */
/* -------------------------------------------------------------------------- */

describe('revalidating when the network comes back', () => {
  it('confirms the session and marks it verified', async () => {
    await saveTokens({ accessToken: 'a', refreshToken: 'r' });
    await goOffline();
    await restoreSession();
    expect(useAuthStore.getState().verified).toBe(false);

    setNetworkState({ isConnected: true, isInternetReachable: true });
    await refreshNetworkStatus();
    api.fetchMe.mockResolvedValue(currentUser({ companies: [ALPHA], activeCompany: ALPHA }));

    await revalidateSession();

    expect(useAuthStore.getState().verified).toBe(true);
  });

  it('signs the user out when the server refuses the restored session', async () => {
    await saveTokens({ accessToken: 'a', refreshToken: 'r' });
    await goOffline();
    await restoreSession();

    setNetworkState({ isConnected: true, isInternetReachable: true });
    await refreshNetworkStatus();
    api.fetchMe.mockRejectedValue(sessionRejected());

    await revalidateSession();

    expect(useAuthStore.getState().status).toBe('unauthenticated');
  });

  it('does nothing at all while there is still no network', async () => {
    await saveTokens({ accessToken: 'a', refreshToken: 'r' });
    await goOffline();
    await restoreSession();
    api.fetchMe.mockClear();

    await revalidateSession();

    expect(api.fetchMe).not.toHaveBeenCalled();
  });

  it('does nothing once the session is already verified', async () => {
    api.fetchMe.mockResolvedValue(currentUser({ companies: [ALPHA], activeCompany: ALPHA }));
    await saveTokens({ accessToken: 'a', refreshToken: 'r' });
    await restoreSession();
    api.fetchMe.mockClear();

    await revalidateSession();

    expect(api.fetchMe).not.toHaveBeenCalled();
  });
});

/* -------------------------------------------------------------------------- */
/* Refresh                                                                    */
/* -------------------------------------------------------------------------- */

describe('token refresh while the network is unwell', () => {
  it('does not try at all while the device is offline', async () => {
    // Section 56. Every failed request would otherwise attempt a refresh, and
    // every refresh would fail on the same dead network.
    await saveTokens({ accessToken: 'a', refreshToken: 'r' });
    await goOffline();

    await expect(refreshTokens()).resolves.toBe(false);

    expect(api.refreshSession).not.toHaveBeenCalled();
    await expect(loadTokens()).resolves.not.toBeNull();
  });

  it('keeps the credentials when the refresh gets no answer', async () => {
    // A request nobody answered proves nothing about the token. Throwing the
    // credentials away over it turns a tunnel into a sign-out.
    await saveTokens({ accessToken: 'a', refreshToken: 'r' });
    api.refreshSession.mockRejectedValue(transportFailure());

    await expect(refreshTokens()).resolves.toBe(false);

    await expect(loadTokens()).resolves.not.toBeNull();
    expect(useAuthStore.getState().status).not.toBe('unauthenticated');
  });

  it('still ends the session when the server says the refresh token is dead', async () => {
    await saveTokens({ accessToken: 'a', refreshToken: 'revoked' });
    api.refreshSession.mockRejectedValue(sessionRejected());

    await expect(refreshTokens()).resolves.toBe(false);

    await expect(loadTokens()).resolves.toBeNull();
    expect(useAuthStore.getState().status).toBe('unauthenticated');
  });
});

/* -------------------------------------------------------------------------- */
/* Sign-out                                                                   */
/* -------------------------------------------------------------------------- */

describe('signing out', () => {
  it('takes the session snapshot with it', async () => {
    api.fetchMe.mockResolvedValue(currentUser({ companies: [ALPHA], activeCompany: ALPHA }));
    await saveTokens({ accessToken: 'a', refreshToken: 'r' });
    await saveActiveCompanyId('company-a');
    await restoreSession();

    expect(await loadSessionSnapshot()).not.toBeNull();

    await endSession();

    // The next person to use this device must find nothing of the last one.
    expect(await loadSessionSnapshot()).toBeNull();
    await expect(loadTokens()).resolves.toBeNull();
  });

  it('takes the persisted query caches with it', async () => {
    await AsyncStorage.setItem('stocker.query-cache.v2.company-a', '{}');
    await AsyncStorage.setItem('unrelated.preference', 'keep me');

    await endSession();

    const keys = await AsyncStorage.getAllKeys();
    expect(keys.filter((key) => key.startsWith('stocker.query-cache.'))).toHaveLength(0);
    // Harmless local preferences are NOT swept up with the tenant data.
    expect(keys).toContain('unrelated.preference');
  });
});
