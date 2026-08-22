/**
 * The session bridge: secure storage <-> the axios seams <-> the auth store.
 *
 * Everything that knows how the three fit together lives here, and is wired
 * exactly once. Tokens never enter the Zustand store and are never logged — an
 * `ApiError` from an auth call carries the originating request (refresh token
 * included) as its `cause`, so the failures below are handled, never printed.
 */

import { setAuthTokenProvider, setTokenRefresher, setUnauthorizedHandler } from '@/lib/api';
import { clearTokens, getAccessToken, getRefreshToken, loadTokens, saveTokens } from '@/lib/auth';
import { getAuthStoreActions } from '@/store/auth-store';

import { fetchMe, refreshSession } from './api';
import { type AuthResponse } from './types';

let interceptorsInstalled = false;

/**
 * The in-flight refresh. `apiClient` already single-flights its own calls; this
 * covers any other caller and, more usefully, tells `handleUnauthorized` that a
 * rescue is still running.
 */
let refreshInFlight: Promise<boolean> | null = null;

/**
 * Wires the seams `@/lib/api` exposes. Idempotent: Fast Refresh re-runs module
 * bodies and effects, and installing twice would be wasted work.
 */
export function installAuthInterceptors(): void {
  if (interceptorsInstalled) return;
  interceptorsInstalled = true;

  // Read per request rather than cached in memory, so a rotation performed by
  // `refreshTokens` is picked up without re-installing anything.
  setAuthTokenProvider(() => getAccessToken());
  setTokenRefresher(refreshTokens);
  setUnauthorizedHandler(handleUnauthorized);
}

/**
 * Exchanges the stored refresh token for a new pair. Resolves `false` rather
 * than throwing — it runs inside an axios interceptor, where a throw would
 * replace the server's real error with this one.
 *
 * Safe from recursion because `apiClient` never attempts a refresh for
 * `/auth/refresh` itself.
 */
export function refreshTokens(): Promise<boolean> {
  refreshInFlight ??= runRefresh().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

async function runRefresh(): Promise<boolean> {
  const refreshToken = await getRefreshToken();
  if (!refreshToken) return false;

  try {
    const response = await refreshSession(refreshToken);
    // Rotation: the token just spent is already dead server-side, so persisting
    // the new pair is mandatory, not an optimisation.
    await saveTokens({
      accessToken: response.accessToken,
      refreshToken: response.refreshToken,
    });
    getAuthStoreActions().setSession(response.user);
    return true;
  } catch {
    await endSession();
    return false;
  }
}

/**
 * Terminal 401 handling: the session is gone and the user has to sign in again.
 *
 * A 401 a refresh could still rescue must not sign anyone out, so this defers
 * while a refresh is in flight or a refresh token survives in storage —
 * `runRefresh` clears storage the moment it gives up, which is what turns a
 * failed refresh into a real sign-out.
 */
async function handleUnauthorized(): Promise<void> {
  if (refreshInFlight) return;

  const refreshToken = await getRefreshToken();
  if (refreshToken) return;

  await endSession();
}

/** Sign-in and sign-up both land here: tokens to storage, user to the store. */
export async function startSession(response: AuthResponse): Promise<void> {
  await saveTokens({
    accessToken: response.accessToken,
    refreshToken: response.refreshToken,
  });
  getAuthStoreActions().setSession(response.user);
}

export async function endSession(): Promise<void> {
  await clearTokens();
  getAuthStoreActions().clearSession();
}

/**
 * Startup bootstrap. Stored tokens are only a hint that a session might exist;
 * the server decides, so a single `/auth/me` confirms it — the axios layer
 * refreshes and replays underneath if the access token has expired.
 *
 * Exactly one call, at app launch. Screens read the store, never this.
 */
export async function restoreSession(): Promise<void> {
  // `loadTokens` returns the pair or nothing: half a pair can neither
  // authenticate nor refresh, so `endSession` drops the orphan rather than
  // leaving a credential on the device that no code path will ever use.
  const tokens = await loadTokens();

  if (!tokens) {
    await endSession();
    return;
  }

  try {
    const user = await fetchMe();
    getAuthStoreActions().setSession(user);
  } catch {
    // Expired, revoked, tampered with — or simply offline. Either way there is
    // no confirmed session, and the user signs in again when they have signal.
    await endSession();
  }
}
