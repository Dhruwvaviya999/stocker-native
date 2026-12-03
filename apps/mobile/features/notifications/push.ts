/**
 * Getting an Expo push address for this device, and telling the server about it.
 *
 * ==================== WHAT THIS IS NOT ====================
 * This file does not display notifications, does not decide who gets alerted,
 * and does not know what a reorder point is. It answers one question — "where
 * can this device be reached?" — and hands the answer to the API.
 *
 * ==================== WHAT CAN GO WRONG, AND WHAT HAPPENS ====================
 * Almost everything here can fail for reasons that are nobody's fault:
 *
 *   the user declines the OS permission        expected, and permanent until
 *                                              they change it in Settings
 *   the app is running in a simulator          Expo issues no address
 *   the app is running on the web              no push transport at all
 *   the build has no EAS project id            a development build, usually
 *   the device is offline                      the registration request fails
 *
 * NONE of these is an error the person using the app should be shown, and none
 * of them may break anything. Every function below reports a RESULT rather than
 * throwing, and the caller decides whether to mention it. The in-app
 * notification centre works identically without a push address — push is a
 * convenience layered on top of it, never the mechanism.
 *
 * ==================== THE RAW TOKEN ====================
 * The address is a credential of sorts: anyone holding it can send a
 * notification that appears to come from this app. It is passed to the API and
 * kept in memory for the length of the session so sign-out can retire it. It is
 * NEVER logged, never written to storage by this app, and never rendered.
 * `describeToken` exists for the one case where a log line genuinely helps.
 */

import Constants, { ExecutionEnvironment } from 'expo-constants';
import { Platform } from 'react-native';

import { createLogger } from '@/lib/logger';

import { deactivatePushToken, registerPushToken } from './api';
import type { PushPlatform } from './types';

const log = createLogger('push');

/**
 * Why a device has no push address.
 *
 * Every member is a normal state, not a fault. They are distinguished because
 * the settings screen says something different for each: "turn it on in
 * Settings" is useful advice; "this platform has no push notifications" is a
 * fact; "not supported in this build" is a note for a developer.
 */
export type PushUnavailableReason =
  | 'unsupported-platform'
  | 'permission-denied'
  | 'no-project-id'
  | 'unavailable';

export type PushTokenResult =
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly reason: PushUnavailableReason };

/** `…AbCdEf (41 chars)` — enough to correlate, useless to an attacker. */
export function describeToken(token: string): string {
  return `…${token.slice(-6)} (${String(token.length)} chars)`;
}

function currentPlatform(): PushPlatform {
  if (Platform.OS === 'ios') return 'ios';
  if (Platform.OS === 'android') return 'android';
  return 'web';
}

/**
 * The EAS project id, which `getExpoPushTokenAsync` requires.
 *
 * Read from whichever of the two places the config puts it — `easConfig` in a
 * built app, `expoConfig.extra.eas` in development. Returning null rather than
 * guessing means the failure is reported as `no-project-id`, which is a true
 * and actionable message, instead of an opaque native error.
 */
function projectId(): string | null {
  const fromEas = Constants.easConfig?.projectId;
  if (typeof fromEas === 'string' && fromEas !== '') return fromEas;

  const extra = Constants.expoConfig?.extra as { eas?: { projectId?: unknown } } | undefined;
  const fromExtra = extra?.eas?.projectId;
  if (typeof fromExtra === 'string' && fromExtra !== '') return fromExtra;

  return null;
}

/**
 * True inside the Expo Go app on Android.
 *
 * Expo Go dropped Android remote push in SDK 53, and merely EVALUATING the
 * `expo-notifications` module there prints a red "removed from Expo Go" error.
 * So on that one combination the module is never loaded and push reports
 * itself as unavailable. A development build (`expo run:android`, EAS) is
 * unaffected and gets full push.
 */
export function isExpoGoOnAndroid(): boolean {
  return (
    Platform.OS === 'android' &&
    Constants.executionEnvironment === ExecutionEnvironment.StoreClient
  );
}

/**
 * Loads `expo-notifications` lazily.
 *
 * ============ WHY THIS IS NOT A TOP-LEVEL IMPORT ============
 * Two reasons, and the second is the important one.
 *
 * It keeps a native module out of the web bundle and out of the Jest
 * environment, where importing it would need a mock in every suite that
 * happens to render a screen that happens to touch this file.
 *
 * And it means a build WITHOUT the module still runs. `expo-notifications`
 * needs a development build; in Expo Go on SDK 53+ push registration is not
 * available at all. A top-level import would turn that from "push is off" into
 * "the app does not start".
 * ============================================================
 */
export async function loadNotifications(): Promise<typeof import('expo-notifications') | null> {
  if (isExpoGoOnAndroid()) {
    return null;
  }
  try {
    return await import('expo-notifications');
  } catch {
    return null;
  }
}

/**
 * Asks the OS for permission and Expo for an address.
 *
 * ASKS ONLY ONCE PER CALL, and only when the permission is undetermined. A
 * repeated prompt is how a person learns to dismiss prompts, and on both
 * platforms a denial is sticky anyway — asking again does nothing except
 * on iOS, where it does not even prompt.
 */
export async function acquirePushToken(): Promise<PushTokenResult> {
  if (Platform.OS === 'web') {
    return { ok: false, reason: 'unsupported-platform' };
  }

  const notifications = await loadNotifications();
  if (notifications === null) {
    return { ok: false, reason: 'unavailable' };
  }

  try {
    const existing = await notifications.getPermissionsAsync();
    let granted = existing.granted;

    if (!granted && existing.canAskAgain) {
      const requested = await notifications.requestPermissionsAsync();
      granted = requested.granted;
    }

    if (!granted) {
      return { ok: false, reason: 'permission-denied' };
    }

    const id = projectId();
    if (id === null) {
      // Reported rather than attempted: without a project id the native call
      // fails with a message that means nothing to anybody.
      return { ok: false, reason: 'no-project-id' };
    }

    const { data } = await notifications.getExpoPushTokenAsync({ projectId: id });
    if (typeof data !== 'string' || data === '') {
      return { ok: false, reason: 'unavailable' };
    }

    return { ok: true, token: data };
  } catch (error: unknown) {
    // A simulator, a missing entitlement, a network failure reaching Expo.
    // Logged without the address, and reported as "no push" rather than thrown.
    log.warn('could not obtain a push address', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return { ok: false, reason: 'unavailable' };
  }
}

/**
 * The address this session registered, held so sign-out can retire it.
 *
 * MODULE-SCOPED rather than component state, and never persisted. It has to
 * outlive every screen — registration happens once at sign-in and retirement
 * happens at sign-out, with the whole app in between — and writing it to disk
 * would put a credential on the device for no benefit, since Expo will hand out
 * the same address again next launch.
 */
let activeToken: string | null = null;

export function currentPushToken(): string | null {
  return activeToken;
}

/** Test seam. Never called by application code. */
export function resetPushTokenForTesting(): void {
  activeToken = null;
}

export interface PushRegistration {
  readonly registered: boolean;
  readonly reason: PushUnavailableReason | null;
}

/**
 * Acquires an address if there is one to be had, and registers it.
 *
 * BEST EFFORT, ALWAYS. A failure here leaves the app fully usable: alerts still
 * arrive in the notification centre, the badge still counts them, and the only
 * thing missing is the buzz. Nothing above this may branch on the result except
 * to explain the state on the settings screen.
 *
 * Re-registering an address already registered is harmless — the server upserts
 * on `(user, token)` — but it is skipped anyway, because the endpoint is rate
 * limited and an app that re-registers on every foreground would spend that
 * budget on nothing.
 */
export async function ensurePushRegistration(): Promise<PushRegistration> {
  if (activeToken !== null) {
    return { registered: true, reason: null };
  }

  const result = await acquirePushToken();
  if (!result.ok) {
    return { registered: false, reason: result.reason };
  }

  try {
    await registerPushToken(result.token, currentPlatform());
    activeToken = result.token;
    log.info('device registered for push', { token: describeToken(result.token) });
    return { registered: true, reason: null };
  } catch (error: unknown) {
    // Offline, or the rate limit. Not fatal, and not worth telling anybody:
    // the next sign-in tries again.
    log.warn('could not register this device for push', {
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return { registered: false, reason: 'unavailable' };
  }
}

/**
 * Retires this device's address. Called on sign-out.
 *
 * THE LOCAL STATE IS CLEARED FIRST AND UNCONDITIONALLY. Signing out has to work
 * offline, so a failed request must not leave the app believing it is still
 * registered — the server row simply stays active until that device signs in
 * again, which is the same state a lost phone leaves behind and is why the
 * server retires addresses Expo reports as dead.
 */
export async function retirePushRegistration(): Promise<void> {
  const token = activeToken;
  activeToken = null;

  if (token === null) return;

  try {
    await deactivatePushToken(token);
  } catch {
    // Deliberately silent. See above.
  }
}
