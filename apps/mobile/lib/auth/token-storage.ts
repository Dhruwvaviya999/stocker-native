/**
 * The only module in the app that touches `expo-secure-store`.
 *
 * Tokens live here and nowhere else: the Zustand store drives UI, this file
 * holds credentials. Nothing is ever logged but the fact that an operation
 * failed — never a key's value.
 */

import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';

import { createLogger } from '@/lib/logger';

/**
 * Through the shared logger, not `console` directly.
 *
 * Two reasons, and the second is the one that matters. A release build silences
 * everything below `warn`, so keychain chatter does not ship. And every payload
 * passes through `redact`, so a future line that reaches for context cannot put
 * a token on a console — which in this file, of all files, is the failure worth
 * making structurally difficult.
 *
 * Nothing here has ever logged a VALUE: the messages carry only the SecureStore
 * failure reason. This makes that a property of the seam rather than of each
 * call site remembering.
 */
const log = createLogger('auth-storage');

/**
 * SecureStore keys accept alphanumerics plus `.`, `-` and `_` only.
 */
const ACCESS_TOKEN_KEY = 'stocker.accessToken';
const REFRESH_TOKEN_KEY = 'stocker.refreshToken';

/**
 * Which company the user last had open.
 *
 * NOT a secret, and not a credential — it is a remembered preference, and it
 * grants nothing: the server verifies membership on every request, so a device
 * with a tampered value simply gets refused. It lives here because SecureStore
 * is the only persistence this app has (no AsyncStorage dependency), and
 * keeping one storage module is better than adding a second for one string.
 */
const ACTIVE_COMPANY_KEY = 'stocker.activeCompanyId';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

/**
 * expo-secure-store has no web implementation, and `pnpm build` exports a
 * static web bundle — so every call is routed around on web.
 *
 * THE WEB PATH IS A DEVELOPMENT CONVENIENCE ONLY AND PROVIDES NO SECURE
 * STORAGE: this Map lives in JS memory, is readable by any script on the page
 * and is wiped on reload. Do not ship the web target as a real client.
 */
const isWeb = Platform.OS === 'web';
const memoryStore = new Map<string, string>();

let hasWarnedAboutWebStorage = false;

function warnAboutWebStorageOnce(): void {
  if (hasWarnedAboutWebStorage || !__DEV__) return;
  hasWarnedAboutWebStorage = true;
  log.warn(
    'Running on web: tokens are kept in memory only and are NOT securely stored. ' +
      'Use a native build for anything beyond local development.',
  );
}

/** Error text for a log line. SecureStore describes the keychain failure, never the value. */
function describeFailure(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error';
}

async function setItem(key: string, value: string): Promise<void> {
  if (isWeb) {
    warnAboutWebStorageOnce();
    memoryStore.set(key, value);
    return;
  }
  // `requireAuthentication` is deliberately not set — it would prompt for
  // biometrics on every single request that needs the access token.
  await SecureStore.setItemAsync(key, value);
}

async function getItem(key: string): Promise<string | null> {
  if (isWeb) {
    return memoryStore.get(key) ?? null;
  }
  return SecureStore.getItemAsync(key);
}

async function deleteItem(key: string): Promise<void> {
  if (isWeb) {
    memoryStore.delete(key);
    return;
  }
  await SecureStore.deleteItemAsync(key);
}

/**
 * Best-effort persistence: a keychain write can fail (locked device, corrupt
 * entry) and that must never take the app down. The caller is told nothing,
 * because there is no useful recovery beyond signing in again — the next
 * request simply goes out unauthenticated and the 401 path takes over.
 */
export async function saveTokens(tokens: AuthTokens): Promise<void> {
  try {
    await Promise.all([
      setItem(ACCESS_TOKEN_KEY, tokens.accessToken),
      setItem(REFRESH_TOKEN_KEY, tokens.refreshToken),
    ]);
  } catch (error) {
    log.error(`failed to store tokens: ${describeFailure(error)}`);
    // One half of the pair may have landed. `loadTokens` would reject it
    // anyway, so drop both rather than leave an orphaned credential on the
    // device.
    await clearTokens();
  }
}

/**
 * Both tokens or nothing: a half-written pair cannot refresh and cannot
 * authenticate, so it is not a session.
 */
export async function loadTokens(): Promise<AuthTokens | null> {
  try {
    const [accessToken, refreshToken] = await Promise.all([
      getItem(ACCESS_TOKEN_KEY),
      getItem(REFRESH_TOKEN_KEY),
    ]);

    if (!accessToken || !refreshToken) return null;

    return { accessToken, refreshToken };
  } catch (error) {
    log.error(`failed to read tokens: ${describeFailure(error)}`);
    return null;
  }
}

/**
 * Clears the whole persisted session, the remembered company included.
 *
 * Leaving the company behind would mean the next person to sign in on this
 * device starts pointed at a tenant they may have nothing to do with.
 */
export async function clearTokens(): Promise<void> {
  try {
    await Promise.all([
      deleteItem(ACCESS_TOKEN_KEY),
      deleteItem(REFRESH_TOKEN_KEY),
      deleteItem(ACTIVE_COMPANY_KEY),
    ]);
  } catch (error) {
    log.error(`failed to clear tokens: ${describeFailure(error)}`);
  }
}

/**
 * Remembers the selected company across launches, so a single-company user and
 * a returning multi-company user both land straight in the app.
 *
 * Best effort in both directions: a failure here costs the user one extra tap
 * at the company selector, which is not worth an error state.
 */
export async function saveActiveCompanyId(companyId: string): Promise<void> {
  try {
    await setItem(ACTIVE_COMPANY_KEY, companyId);
  } catch (error) {
    log.error(`failed to store the active company: ${describeFailure(error)}`);
  }
}

export async function getActiveCompanyId(): Promise<string | null> {
  try {
    const value = await getItem(ACTIVE_COMPANY_KEY);
    return value ? value : null;
  } catch (error) {
    log.error(`failed to read the active company: ${describeFailure(error)}`);
    return null;
  }
}

export async function clearActiveCompanyId(): Promise<void> {
  try {
    await deleteItem(ACTIVE_COMPANY_KEY);
  } catch (error) {
    log.error(`failed to clear the active company: ${describeFailure(error)}`);
  }
}

export async function getAccessToken(): Promise<string | null> {
  try {
    const token = await getItem(ACCESS_TOKEN_KEY);
    return token ? token : null;
  } catch (error) {
    log.error(`failed to read the access token: ${describeFailure(error)}`);
    return null;
  }
}

export async function getRefreshToken(): Promise<string | null> {
  try {
    const token = await getItem(REFRESH_TOKEN_KEY);
    return token ? token : null;
  } catch (error) {
    log.error(`failed to read the refresh token: ${describeFailure(error)}`);
    return null;
  }
}
