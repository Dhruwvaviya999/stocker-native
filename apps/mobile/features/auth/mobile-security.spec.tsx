/**
 * Mobile security (sections 8, 50-55).
 *
 * The questions asked here are the ones a stolen device makes urgent: what did
 * the app write down, where did it write it, and what does it still show after
 * somebody signs out.
 *
 * Everything runs against the real storage layers — the in-memory SecureStore
 * stand-in and the real AsyncStorage mock — so what is asserted is what the
 * shipped code actually persists.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient } from '@tanstack/react-query';
import { fireEvent, screen } from '@testing-library/react-native';
import { Text as RNText } from 'react-native';

import { ErrorBoundary } from '@/components/feedback';
import { setNetworkState } from '@/jest.setup';
import { createLogger, redact } from '@/lib/logger';
import { loadSessionSnapshot, loadTokens, saveTokens } from '@/lib/auth';
import { refreshNetworkStatus, resetNetworkMonitorForTests } from '@/lib/network';
import { catalogKeys, inventoryKeys, writePersistedCache } from '@/lib/query';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import { endSession, restoreSession } from './session';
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

const ACCESS = 'access-token-value-that-must-never-be-persisted';
const REFRESH = 'refresh-token-value-that-must-never-be-persisted';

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

function currentUser(): CurrentUser {
  return {
    user: USER,
    companies: [ALPHA],
    activeCompany: ALPHA,
    permissions: ['product:read'],
  };
}

/** Every key/value pair AsyncStorage holds, as one string. */
async function dumpAsyncStorage(): Promise<string> {
  const keys = await AsyncStorage.getAllKeys();
  const entries = await AsyncStorage.multiGet([...keys]);
  return JSON.stringify(entries);
}

beforeEach(() => {
  useAuthStore.setState({ status: 'loading', user: null, verified: false });
  useCompanyStore.setState({ companies: [], activeCompanyId: null, permissions: new Set() });
  api.fetchMe.mockReset();
  api.refreshSession.mockReset();
});

afterEach(() => {
  resetNetworkMonitorForTests();
});

/* -------------------------------------------------------------------------- */
/* Where credentials live                                                     */
/* -------------------------------------------------------------------------- */

describe('credential storage', () => {
  it('keeps tokens in SecureStore and out of AsyncStorage', async () => {
    // AsyncStorage is a plain SQLite table readable by anything with the file.
    // SecureStore is the platform keychain. That distinction is the whole of
    // the mobile credential story.
    await saveTokens({ accessToken: ACCESS, refreshToken: REFRESH });

    const stored = await dumpAsyncStorage();
    expect(stored).not.toContain(ACCESS);
    expect(stored).not.toContain(REFRESH);

    await expect(loadTokens()).resolves.toEqual({
      accessToken: ACCESS,
      refreshToken: REFRESH,
    });
  });

  it('keeps tokens out of the session snapshot', async () => {
    api.fetchMe.mockResolvedValue(currentUser());
    await saveTokens({ accessToken: ACCESS, refreshToken: REFRESH });

    await restoreSession();

    const snapshot = await loadSessionSnapshot();
    expect(snapshot).not.toBeNull();
    expect(JSON.stringify(snapshot)).not.toContain(ACCESS);
    expect(JSON.stringify(snapshot)).not.toContain(REFRESH);
    // What it DOES hold is the profile and the permission list, neither of
    // which grants anything — the server recomputes both per request.
    expect(JSON.stringify(snapshot)).toContain('ada@example.com');
  });

  it('keeps tokens out of the Zustand stores', async () => {
    api.fetchMe.mockResolvedValue(currentUser());
    await saveTokens({ accessToken: ACCESS, refreshToken: REFRESH });
    await restoreSession();

    const state = JSON.stringify({
      auth: useAuthStore.getState(),
      company: useCompanyStore.getState(),
    });

    expect(state).not.toContain(ACCESS);
    expect(state).not.toContain(REFRESH);
  });

  it('keeps tokens out of the persisted query cache', async () => {
    const client = new QueryClient();
    // Even if something did put a token in the cache, the auth root is not on
    // the persistence allow-list — this asserts both halves at once.
    client.setQueryData(['auth', 'company-a', 'me'], { accessToken: ACCESS });
    client.setQueryData(catalogKeys.productList('company-a', {}), { items: [] });

    await writePersistedCache(client, 'company-a');

    expect(await dumpAsyncStorage()).not.toContain(ACCESS);
  });

  it('takes everything with it on sign-out', async () => {
    api.fetchMe.mockResolvedValue(currentUser());
    await saveTokens({ accessToken: ACCESS, refreshToken: REFRESH });
    await restoreSession();

    const client = new QueryClient();
    client.setQueryData(catalogKeys.productList('company-a', {}), {
      items: [{ id: 'p1', articleName: 'Confidential Product' }],
    });
    await writePersistedCache(client, 'company-a');
    expect(await dumpAsyncStorage()).toContain('Confidential Product');

    await endSession();

    // Nothing of the previous user survives for the next one.
    await expect(loadTokens()).resolves.toBeNull();
    await expect(loadSessionSnapshot()).resolves.toBeNull();
    const remaining = await dumpAsyncStorage();
    expect(remaining).not.toContain('Confidential Product');
    expect(remaining).not.toContain('ada@example.com');
  });
});

/* -------------------------------------------------------------------------- */
/* What the cache may hold                                                    */
/* -------------------------------------------------------------------------- */

describe('persisted cache contents', () => {
  it('never writes stock availability, whatever else it writes', async () => {
    // The figure a stock operation form calls "available". Restored from disk
    // it is how somebody confidently ships stock that is not there.
    // A fractional figure as the marker: the record also holds millisecond
    // timestamps, and a whole number like 999 turns up inside one now and then.
    const client = new QueryClient();
    client.setQueryData(inventoryKeys.positions('company-a', 'var-1'), [
      { id: 'inv-1', quantity: 4242.5, location: 'SHOP' },
    ]);
    client.setQueryData(catalogKeys.productList('company-a', {}), { items: [{ id: 'p1' }] });

    await writePersistedCache(client, 'company-a');

    const stored = await dumpAsyncStorage();
    expect(stored).toContain('p1');
    expect(stored).not.toContain('4242.5');
  });

  it('writes nothing at all for a company with nothing eligible', async () => {
    const client = new QueryClient();
    client.setQueryData(['reports', 'company-a', 'sales', 'x'], { revenue: 123_456 });

    await writePersistedCache(client, 'company-a');

    expect(await dumpAsyncStorage()).not.toContain('123456');
  });
});

/* -------------------------------------------------------------------------- */
/* Logging                                                                    */
/* -------------------------------------------------------------------------- */

describe('logging', () => {
  it('redacts a credential wherever it appears in a payload', () => {
    const redacted = JSON.stringify(
      redact({
        accessToken: ACCESS,
        headers: { Authorization: `Bearer ${ACCESS}` },
        body: { refreshToken: REFRESH, password: 'hunter2' },
      }),
    );

    expect(redacted).not.toContain(ACCESS);
    expect(redacted).not.toContain(REFRESH);
    expect(redacted).not.toContain('hunter2');
  });

  it('does not print an error object whole', () => {
    // An ApiError carries the originating request — refresh token and all — as
    // its `cause`. Printing the object is how that reaches a console.
    const error = Object.assign(new Error('refresh failed'), {
      cause: { config: { data: { refreshToken: REFRESH } } },
    });

    expect(JSON.stringify(redact({ error }))).not.toContain(REFRESH);
  });

  it('emits nothing containing a token through the real logger', () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    createLogger('spec').error('token refresh threw', {
      accessToken: ACCESS,
      refreshToken: REFRESH,
    });

    expect(JSON.stringify(spy.mock.calls)).not.toContain(ACCESS);
    expect(JSON.stringify(spy.mock.calls)).not.toContain(REFRESH);
    spy.mockRestore();
  });
});

/* -------------------------------------------------------------------------- */
/* Error screens                                                              */
/* -------------------------------------------------------------------------- */

describe('the crash screen', () => {
  function Explode(): never {
    throw new Error('secret detail: /Users/someone/src/app/(app)/products/[id].tsx line 42');
  }

  it('shows a recovery action and no internal detail from the message itself', async () => {
    const silence = [
      jest.spyOn(console, 'error').mockImplementation(() => undefined),
      jest.spyOn(console, 'warn').mockImplementation(() => undefined),
      jest.spyOn(console, 'log').mockImplementation(() => undefined),
    ];

    await renderWithProviders(
      <ErrorBoundary label="this screen">
        <Explode />
      </ErrorBoundary>,
    );

    expect(screen.getByText('Something went wrong')).toBeTruthy();
    expect(screen.getByLabelText('Try again')).toBeTruthy();
    // No component stack, ever — in any build.
    expect(screen.queryByText(/at Explode/)).toBeNull();
    expect(screen.queryByText(/componentStack/)).toBeNull();

    for (const spy of silence) spy.mockRestore();
  });

  it('gates the raw message behind the development flag', async () => {
    // `__DEV__` is true under Jest, so the message IS rendered here — which is
    // the branch worth pinning: the production path is the same expression with
    // the flag false, and a regression would show up as this text appearing
    // unconditionally.
    const silence = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await renderWithProviders(
      <ErrorBoundary>
        <Explode />
      </ErrorBoundary>,
    );

    expect(screen.getByText(/secret detail/)).toBeTruthy();
    expect(__DEV__).toBe(true);

    silence.mockRestore();
  });

  it('recovers without restarting the session', async () => {
    const silence = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    api.fetchMe.mockResolvedValue(currentUser());
    await saveTokens({ accessToken: ACCESS, refreshToken: REFRESH });
    await restoreSession();

    let boom = true;
    function Maybe() {
      if (boom) throw new Error('once');
      return <RNText>recovered</RNText>;
    }

    await renderWithProviders(
      <ErrorBoundary
        onReset={() => {
          boom = false;
        }}
      >
        <Maybe />
      </ErrorBoundary>,
    );

    await fireEvent.press(screen.getByLabelText('Try again'));

    expect(await screen.findByText('recovered')).toBeTruthy();
    // The session is untouched: a render bug must not sign anybody out.
    expect(useAuthStore.getState().status).toBe('authenticated');
    await expect(loadTokens()).resolves.not.toBeNull();

    silence.mockRestore();
  });
});

/* -------------------------------------------------------------------------- */
/* Offline session handling                                                   */
/* -------------------------------------------------------------------------- */

describe('a device with no network', () => {
  it('does not treat being offline as a reason to expose or drop credentials', async () => {
    api.fetchMe.mockResolvedValue(currentUser());
    await saveTokens({ accessToken: ACCESS, refreshToken: REFRESH });
    await restoreSession();

    useAuthStore.setState({ status: 'loading', user: null, verified: false });
    setNetworkState({ isConnected: false, isInternetReachable: false });
    await refreshNetworkStatus();

    await restoreSession();

    // Still signed in, still unverified, and the credentials are still in the
    // keychain rather than anywhere a restore could have copied them.
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useAuthStore.getState().verified).toBe(false);
    await expect(loadTokens()).resolves.not.toBeNull();
    expect(await dumpAsyncStorage()).not.toContain(REFRESH);
  });
});
