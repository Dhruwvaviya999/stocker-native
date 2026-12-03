/**
 * The session bridge: secure storage <-> the axios seams <-> the stores.
 *
 * Everything that knows how the pieces fit together lives here, and is wired
 * exactly once. Tokens never enter a Zustand store and are never logged — an
 * `ApiError` from an auth call carries the originating request (refresh token
 * included) as its `cause`, so the failures below are handled, never printed.
 */

import {
  normalizeError,
  setAuthTokenProvider,
  setCompanyProvider,
  setTokenRefresher,
  setUnauthorizedHandler,
  TIMEOUTS,
} from '@/lib/api';
import {
  clearActiveCompanyId,
  clearSessionSnapshot,
  clearTokens,
  getAccessToken,
  getActiveCompanyId,
  getRefreshToken,
  loadSessionSnapshot,
  loadTokens,
  saveActiveCompanyId,
  saveSessionSnapshot,
  saveTokens,
} from '@/lib/auth';
import { createLogger } from '@/lib/logger';
import { getNetworkStatus, refreshNetworkStatus } from '@/lib/network/monitor';
import { clearPersistedCaches } from '@/lib/query/persist';
import { getAuthStoreActions, isSessionVerified } from '@/store/auth-store';
import {
  getActiveCompanyId as getActiveCompanyIdFromStore,
  getCompanyStoreActions,
} from '@/store/company-store';

import { fetchMe, refreshSession } from './api';
import { currentUserSchema, type AuthResponse, type CurrentUser } from './types';

const log = createLogger('session');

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

  // Refusing to even try while offline is the fix for a nasty loop: every
  // failed request would otherwise attempt a refresh, every refresh would fail
  // on the network, and — before this — every failure ended the session. A user
  // walking into a cold store would come back to a sign-in screen.
  if (getNetworkStatus().isOffline) return false;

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
  } catch (error) {
    // THE DISTINCTION THAT MATTERS. A server that answered "this refresh token
    // is dead" ends the session. A request that never got an answer proves
    // nothing about the token, and throwing the credentials away over it would
    // turn a tunnel into a sign-out.
    if (normalizeError(error).isTransportFailure) {
      log.warn('refresh could not reach the server; keeping the session');
      return false;
    }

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

/* -------------------------------------------------------------------------- */
/* Session snapshot                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Applies a `/auth/me` payload to the stores.
 *
 * Shared by the live path and the offline restore so there is one definition of
 * what a session looks like in memory, and no chance of the offline one drifting
 * into a subtly different shape.
 */
function applyCurrentUser(current: CurrentUser, verified: boolean): void {
  const actions = getCompanyStoreActions();
  actions.setCompanies(current.companies);

  if (verified) {
    getAuthStoreActions().setSession(current.user);
  } else {
    getAuthStoreActions().setUnverifiedSession(current.user);
  }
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
async function fetchMeToleratingStaleCompany(options?: {
  timeoutMs?: number;
}): Promise<CurrentUser> {
  const request = options?.timeoutMs === undefined ? undefined : { timeoutMs: options.timeoutMs };

  try {
    return await fetchMe(request);
  } catch (error) {
    // A request that never reached the server says nothing about the company —
    // retrying without it would just fail again, one timeout later.
    if (normalizeError(error).isTransportFailure) throw error;

    if (getActiveCompanyIdFromStore() === null) {
      // No company was claimed, so the failure is about the session itself.
      throw error;
    }

    getCompanyStoreActions().setActiveCompanyId(null);
    await clearActiveCompanyId();
    return fetchMe(request);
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
export async function syncCompanyContext(options?: { timeoutMs?: number }): Promise<void> {
  const current = await fetchMeToleratingStaleCompany(options);
  const actions = getCompanyStoreActions();

  actions.setCompanies(current.companies);
  getAuthStoreActions().setSession(current.user);

  // Captured on every successful confirmation, so the offline start always has
  // the freshest membership and permission set this device has ever seen.
  void saveSessionSnapshot(current.user.id, current);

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
 * Company and platform sign-in both land here: tokens to storage, user to the
 * store, and then one `/auth/me` to discover which companies this account can
 * enter.
 *
 * A COMPANY sign-in names the company the user signed into. It is made the
 * active one before the `/auth/me` round trip, so `syncCompanyContext` picks it
 * (rule 1, "already selected in this session") and the request carries it —
 * someone who typed STEP lands in STEP, not in whatever this device remembered.
 */
export async function startSession(response: AuthResponse): Promise<void> {
  await saveTokens({
    accessToken: response.accessToken,
    refreshToken: response.refreshToken,
  });
  getAuthStoreActions().setSession(response.user);

  if (response.company !== undefined) {
    getCompanyStoreActions().setActiveCompanyId(response.company.company.id);
    await saveActiveCompanyId(response.company.company.id);
  }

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

  // Everything else this device remembers about the person who was signed in.
  // Awaited, not fired and forgotten: "signed out" has to mean the data is
  // gone, not that its deletion has been scheduled.
  await Promise.all([clearSessionSnapshot(), clearPersistedCaches()]);
}

/**
 * Startup bootstrap. Stored tokens are only a hint that a session might exist;
 * the server decides, so a single `/auth/me` confirms it — the axios layer
 * refreshes and replays underneath if the access token has expired.
 *
 * Exactly one call, at app launch. Screens read the stores, never this.
 */
export async function restoreSession(): Promise<void> {
  // Ask the OS FIRST. The monitor starts optimistic, and every decision below
  // turns on whether there is a network — deciding it from an unread default
  // would send a phone in aeroplane mode down the online path, wait out the
  // boot timeout, and only then discover what one native call would have said
  // in a millisecond.
  await refreshNetworkStatus();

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

  // Starting with no connection is not a reason to sign anybody out. There are
  // valid credentials in the keychain; the only thing missing is confirmation,
  // and confirmation is exactly what a network outage withholds.
  //
  // Nothing is attempted in this branch. Trying anyway would hold the splash
  // screen for the whole boot timeout to learn what the OS has already said,
  // and the answer would be the same at the end of it.
  if (getNetworkStatus().isOffline) {
    const restored = await restoreFromSnapshot(remembered);
    if (!restored) {
      // Nothing to show yet, but still not a sign-out: the user lands on the
      // company selector behind an offline banner rather than on a login form
      // they have no network to submit.
      getAuthStoreActions().setUnverifiedSession(null);
    }
    return;
  }

  try {
    // A tighter budget than an ordinary request, because this one holds the
    // splash screen. Reaching a usable offline app in eight seconds beats
    // staring at a logo for fifteen.
    await syncCompanyContext({ timeoutMs: TIMEOUTS.boot });
  } catch (error) {
    if (normalizeError(error).isTransportFailure) {
      // The server never answered. The session may well be perfectly good, so
      // fall back to what this device remembers and revalidate later.
      const restored = await restoreFromSnapshot(remembered);
      if (restored) return;

      // Nothing to fall back on. Still not a sign-out: the credentials are
      // valid as far as anyone knows, and the user lands on the company
      // selector behind an offline banner rather than on a login form they
      // cannot complete.
      getAuthStoreActions().setUnverifiedSession(null);
      return;
    }

    // The server answered, and the answer was no. Expired, revoked, tampered
    // with — the user signs in again.
    await endSession();
  }
}

/**
 * Brings the app up from the last confirmed `/auth/me`, without a network.
 *
 * Returns `false` when there is nothing usable to restore, which leaves the
 * caller to decide what to do instead.
 */
async function restoreFromSnapshot(rememberedCompanyId: string | null): Promise<boolean> {
  const snapshot = await loadSessionSnapshot();
  if (snapshot === null) return false;

  // Re-parsed rather than trusted. A snapshot written by an older build, or one
  // that has been edited, must fail here and not two screens later.
  const parsed = currentUserSchema.safeParse(snapshot.payload);
  if (!parsed.success) {
    await clearSessionSnapshot();
    return false;
  }

  const current = parsed.data;
  applyCurrentUser(current, false);

  const actions = getCompanyStoreActions();
  const available = new Set(current.companies.map((entry) => entry.company.id));
  const onlyOne = current.companies.length === 1 ? current.companies[0]?.company.id : undefined;
  const resolved =
    (rememberedCompanyId !== null && available.has(rememberedCompanyId)
      ? rememberedCompanyId
      : null) ??
    onlyOne ??
    null;

  actions.setActiveCompanyId(resolved);

  // Permissions come from the snapshot ONLY when it is about the same company
  // it was captured in — the recorded set belongs to whichever company was
  // active at the time, and using it for a different one would show buttons the
  // server is about to refuse.
  actions.setPermissions(
    resolved !== null && current.activeCompany?.company.id === resolved ? current.permissions : [],
  );

  log.info('restored from snapshot', { savedAt: snapshot.savedAt, verified: false });
  return true;
}

/**
 * Confirms a session that was restored from the device.
 *
 * Called when connectivity returns while the session is still unverified. This
 * is what closes the loop opened by the offline start: the server gets its say,
 * and a session that turns out to be dead ends here rather than at the first
 * screen the user taps.
 */
export async function revalidateSession(): Promise<void> {
  if (isSessionVerified()) return;
  if (getNetworkStatus().state !== 'online') return;

  const tokens = await loadTokens();
  if (!tokens) {
    await endSession();
    return;
  }

  try {
    await syncCompanyContext();
  } catch (error) {
    if (normalizeError(error).isTransportFailure) {
      // Still no answer. Stay as we are and try again on the next transition —
      // there is nothing new to learn from a failure that reached nobody.
      return;
    }
    log.info('revalidation refused; ending the session');
    await endSession();
  }
}
