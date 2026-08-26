/**
 * ONE AppState subscription for the whole app.
 *
 * Three separate subsystems care when the app comes back to the foreground —
 * React Query's focus manager, the camera, and the network monitor — and before
 * this file each of them called `AppState.addEventListener` itself. That works,
 * but it means the number of native subscriptions is a function of how many
 * things happen to be mounted, and a leak in any one of them is invisible from
 * the others.
 *
 * Here there is exactly one native listener, opened lazily on the first
 * subscriber and CLOSED again when the last one leaves, with a fan-out list in
 * between. A subscriber that fails to clean up is a bug in that subscriber, not
 * a duplicate native listener.
 */

import { AppState, type AppStateStatus } from 'react-native';

import { createLogger } from './logger';

const log = createLogger('app-state');

/**
 * `inactive` is iOS-only and means "transitioning" — the app switcher, an
 * incoming call, the control centre. Treating it as backgrounded is the safe
 * reading: a camera should stop and a refetch should wait.
 */
const FOREGROUND: AppStateStatus = 'active';

export type AppStateListener = (status: AppStateStatus) => void;

const listeners = new Set<AppStateListener>();

let nativeSubscription: { remove: () => void } | null = null;

const KNOWN_STATUSES: readonly string[] = ['active', 'background', 'inactive', 'unknown', 'extension'];

/**
 * Reads `AppState.currentState` defensively.
 *
 * It is `null` before the native module has reported — and under some test
 * environments it is not a string at all. Anything unrecognised is read as
 * foreground, which is correct at launch and harmless afterwards: the first
 * real transition overwrites it.
 */
function readCurrentState(): AppStateStatus {
  const value: unknown = AppState.currentState;
  return typeof value === 'string' && KNOWN_STATUSES.includes(value)
    ? (value as AppStateStatus)
    : FOREGROUND;
}

/**
 * The last status we saw, so a late subscriber can be told where things stand
 * without waiting for the next transition.
 */
let current: AppStateStatus = readCurrentState();

function handleChange(status: AppStateStatus): void {
  current = status;
  // Iterated over a copy: a listener that unsubscribes itself while being
  // notified would otherwise mutate the set mid-iteration.
  for (const listener of [...listeners]) {
    try {
      listener(status);
    } catch (error) {
      // One bad subscriber must not stop the others from hearing about a
      // foreground transition — the camera not restarting because the query
      // layer threw would be a very confusing bug to chase.
      log.error('listener threw', { error });
    }
  }
}

function open(): void {
  if (nativeSubscription !== null) return;
  nativeSubscription = AppState.addEventListener('change', handleChange);
}

function close(): void {
  nativeSubscription?.remove();
  nativeSubscription = null;
}

/**
 * Subscribes to foreground/background transitions.
 *
 * Returns the unsubscribe function. Call it — the native listener is released
 * when the last subscriber goes, which is what makes the count observable in a
 * test rather than a matter of trust.
 */
export function subscribeToAppState(listener: AppStateListener): () => void {
  listeners.add(listener);
  open();

  let released = false;
  return () => {
    // Idempotent: React 19 runs effect cleanups twice in StrictMode, and a
    // second call must not remove a listener a later effect just added.
    if (released) return;
    released = true;

    listeners.delete(listener);
    if (listeners.size === 0) close();
  };
}

/** The current status, without subscribing. */
export function getAppStateStatus(): AppStateStatus {
  return current;
}

/** Whether the app is in the foreground right now. */
export function isAppForegrounded(): boolean {
  return current === FOREGROUND;
}

/**
 * How many subscribers are attached, and whether the native listener is open.
 * Exists for the listener-leak tests — nothing in the app reads it.
 */
export function appStateSubscriberCount(): number {
  return listeners.size;
}

export function isAppStateListenerOpen(): boolean {
  return nativeSubscription !== null;
}

/** Test seam: drops every subscriber and closes the native listener. */
export function resetAppStateForTests(): void {
  listeners.clear();
  close();
  current = readCurrentState();
}
