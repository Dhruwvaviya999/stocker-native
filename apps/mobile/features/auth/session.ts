/**
 * The session bridge: secure storage <-> the axios seams <-> the stores.
 *
 * Everything that knows how the pieces fit together lives here, and is wired
 * exactly once. Tokens never enter a Zustand store and are never logged — an
 * `ApiError` from an auth call carries the originating request (refresh token
 * included) as its `cause`, so the failures below are handled, never printed.
 */

import {
  setAuthTokenProvider,
  setCompanyProvider,
  setTokenRefresher,
  setUnauthorizedHandler,
} from '@/lib/api';
import {
  clearActiveCompanyId,
  clearTokens,
  getAccessToken,
  getActiveCompanyId,
  getRefreshToken,
  loadTokens,
  saveActiveCompanyId,
  saveTokens,
} from '@/lib/auth';
import { getAuthStoreActions } from '@/store/auth-store';
import {
  getActiveCompanyId as getActiveCompanyIdFromStore,
  getCompanyStoreActions,
} from '@/store/company-store';

import { fetchMe, refreshSession } from './api';
import { type AuthResponse, type CurrentUser } from './types';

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

  // Both read live state per request rather than a cached copy, so a rotated
  // token or a switched company is picked up without re-installing anything.
  setAuthTokenProvider(() => getAccessToken());
  setCompanyProvider(() => getActiveCompanyIdFromStore());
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

/**
 * `/auth/me`, surviving a company the device remembers but may no longer use.
 *
 * The axios layer puts the active company on every request, so a membership
 * revoked since last launch makes even this call fail with 403 — and treating
 * that as a dead session would sign out a user whose credentials are perfectly
 * good. One retry without the company distinguishes "your session ended" from
 * "that company is no longer yours".
 *
 * Costs a second request only in that uncommon case; the happy path stays one.
 */
async function fetchMeToleratingStaleCompany(): Promise<CurrentUser> {
  try {
    return await fetchMe();
  } catch (error) {
    if (getActiveCompanyIdFromStore() === null) {
      // No company was claimed, so the failure is about the session itself.
      throw error;
    }

    getCompanyStoreActions().setActiveCompanyId(null);
    await clearActiveCompanyId();
    return fetchMe();
  }
}

/**
 * Loads the company context and settles which company is active.
 *
 * Selection order, most specific first:
 *   1. the company already selected in this session, if still available
 *   2. the one remembered on this device from last time, if still available
 *   3. the only company there is — a single-company user never sees a selector
 *   4. nothing, which routes to the selector (or its empty state)
 *
 * "Still available" is decided by the server's list, so a revoked membership or
 * a suspended company silently stops being the active one instead of leaving
 * the app pointed somewhere every request is about to be refused for.
 */
export async function syncCompanyContext(): Promise<void> {
  const current = await fetchMeToleratingStaleCompany();
  const actions = getCompanyStoreActions();

  actions.setCompanies(current.companies);
  getAuthStoreActions().setSession(current.user);

  const available = new Set(current.companies.map((entry) => entry.company.id));
  const inSession = getActiveCompanyIdFromStore();
  const remembered = await getActiveCompanyId();
  const onlyOne = current.companies.length === 1 ? current.companies[0]?.company.id : undefined;

  const resolved =
    (inSession !== null && available.has(inSession) ? inSession : null) ??
    (remembered !== null && available.has(remembered) ? remembered : null) ??
    onlyOne ??
    null;

  if (resolved === null) {
    actions.setActiveCompanyId(null);
    actions.setPermissions([]);
    return;
  }

  // The permissions just fetched belong to whatever company the request carried,
  // which is only the right answer if that is the company we settled on.
  if (current.activeCompany?.company.id === resolved) {
    actions.setActiveCompanyId(resolved);
    actions.setPermissions(current.permissions);
    await saveActiveCompanyId(resolved);
    return;
  }

  try {
    await selectCompany(resolved);
  } catch {
    // Swallowed here, unlike in the UI: this runs during startup, and a company
    // that cannot be entered is not a reason to fail the whole session. The
    // selection has already been backed out, so the user lands on the picker.
  }
}

/**
 * Switches the active company and reloads what the user may do in it.
 *
 * The id is set BEFORE the round trip so the axios interceptor puts the new
 * company on the very request that asks for its permissions.
 *
 * THROWS if the company cannot be entered, after backing the selection out.
 * Rethrowing is what lets the selector report the failure and stay put — if
 * this resolved, the caller would read that as success and navigate into a
 * company the user is not in, only to be bounced straight back by the route
 * guard with nothing on screen to explain why.
 */
export async function selectCompany(companyId: string): Promise<void> {
  const actions = getCompanyStoreActions();
  actions.setActiveCompanyId(companyId);
  actions.setPermissions([]);

  await saveActiveCompanyId(companyId);

  try {
    const current = await fetchMe();
    actions.setCompanies(current.companies);
    getAuthStoreActions().setSession(current.user);
    actions.setPermissions(current.activeCompany === null ? [] : current.permissions);
  } catch (error) {
    // Revoked between the list being drawn and the tap, most likely.
    actions.setActiveCompanyId(null);
    actions.setPermissions([]);
    await clearActiveCompanyId();
    throw error;
  }
}

/**
 * Sign-in and sign-up both land here: tokens to storage, user to the store, and
 * then one `/auth/me` to discover which companies this account can enter.
 */
export async function startSession(response: AuthResponse): Promise<void> {
  await saveTokens({
    accessToken: response.accessToken,
    refreshToken: response.refreshToken,
  });
  getAuthStoreActions().setSession(response.user);

  try {
    await syncCompanyContext();
  } catch {
    // The credentials are valid and stored, so the user IS signed in. They land
    // on the company screen with an empty list and can retry from there —
    // better than refusing a sign-in that actually succeeded.
    getCompanyStoreActions().clear();
  }
}

export async function endSession(): Promise<void> {
  await clearTokens();
  getAuthStoreActions().clearSession();
  getCompanyStoreActions().clear();
}

/**
 * Startup bootstrap. Stored tokens are only a hint that a session might exist;
 * the server decides, so a single `/auth/me` confirms it — the axios layer
 * refreshes and replays underneath if the access token has expired.
 *
 * Exactly one call, at app launch. Screens read the stores, never this.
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

  // Seeded before the request so the interceptor can put the remembered company
  // on it, which is what lets a returning user land straight in the app with
  // their permissions already resolved.
  const remembered = await getActiveCompanyId();
  if (remembered !== null) {
    getCompanyStoreActions().setActiveCompanyId(remembered);
  }

  try {
    await syncCompanyContext();
  } catch {
    // Expired, revoked, tampered with — or simply offline. Either way there is
    // no confirmed session, and the user signs in again when they have signal.
    await endSession();
  }
}
