/**
 * The session bridge (sections 17 and 24): secure storage <-> axios <-> store.
 *
 * Only the network transport (`./api`) is mocked. Token storage and the Zustand
 * store are the real ones, so these tests cover the actual wiring a launch
 * depends on.
 */

import { loadTokens, saveTokens } from '@/lib/auth';
import { useAuthStore } from '@/store/auth-store';

import {
  endSession,
  refreshTokens,
  restoreSession,
  startSession,
} from './session';
import type { AuthResponse, AuthUser } from './types';

jest.mock('./api', () => ({
  fetchMe: jest.fn(),
  refreshSession: jest.fn(),
  login: jest.fn(),
  register: jest.fn(),
  logoutRequest: jest.fn(),
}));

const api = jest.requireMock('./api') as {
  fetchMe: jest.Mock<Promise<AuthUser>, []>;
  refreshSession: jest.Mock<Promise<AuthResponse>, [string]>;
};

const USER: AuthUser = {
  id: 'user-1',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  role: 'STAFF',
  isActive: true,
};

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
});

describe('startSession', () => {
  it('stores the tokens and marks the store authenticated', async () => {

    await startSession(authResponse());

    await expect(loadTokens()).resolves.toEqual({
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
    });
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useAuthStore.getState().user).toEqual(USER);
  });
});

describe('endSession', () => {
  it('clears the credentials and the user', async () => {
    await startSession(authResponse());

    await endSession();

    await expect(loadTokens()).resolves.toBeNull();
    expect(useAuthStore.getState().status).toBe('unauthenticated');
    expect(useAuthStore.getState().user).toBeNull();
  });
});

describe('restoreSession', () => {
  it('resolves to unauthenticated when nothing is stored', async () => {

    await restoreSession();

    expect(api.fetchMe).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe('unauthenticated');
  });

  it('restores a stored session by confirming it with the server', async () => {
    await saveTokens({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    api.fetchMe.mockResolvedValueOnce(USER);

    await restoreSession();

    expect(api.fetchMe).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useAuthStore.getState().user).toEqual(USER);
  });

  it('drops a stored half-pair rather than trusting it', async () => {
    await saveTokens({ accessToken: 'access-1', refreshToken: 'refresh-1' });
    // Simulate a torn write by removing one key behind the abstraction.
    const secureStore = jest.requireMock('expo-secure-store') as {
      deleteItemAsync: (key: string) => Promise<void>;
    };
    await secureStore.deleteItemAsync('stocker.refreshToken');

    await restoreSession();

    expect(api.fetchMe).not.toHaveBeenCalled();
    expect(useAuthStore.getState().status).toBe('unauthenticated');
  });

  it('signs the user out when the server rejects the stored session', async () => {
    await saveTokens({ accessToken: 'stale', refreshToken: 'stale' });
    api.fetchMe.mockRejectedValueOnce(new Error('401'));

    await restoreSession();

    await expect(loadTokens()).resolves.toBeNull();
    expect(useAuthStore.getState().status).toBe('unauthenticated');
  });

  it('never leaves the status on loading, so the router can always decide', async () => {

    await restoreSession();

    expect(useAuthStore.getState().status).not.toBe('loading');
  });
});

describe('refreshTokens', () => {
  it('rotates the stored pair and refreshes the user', async () => {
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
    expect(useAuthStore.getState().status).toBe('authenticated');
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
    api.refreshSession.mockReset();
  });
});
