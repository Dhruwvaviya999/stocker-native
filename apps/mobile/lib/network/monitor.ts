/**
 * The one place that decides whether this app is online.
 *
 * A singleton rather than a hook, because three of its four callers are not
 * components: the axios interceptor reports what it observed, React Query's
 * `onlineManager` reads the answer, and the session layer asks before deciding
 * whether a failed `/auth/me` means "signed out" or "no signal". The React
 * binding in `network-provider.tsx` sits on top of this, not the other way
 * round.
 *
 * TWO SOURCES OF TRUTH, deliberately:
 *
 *   1. `expo-network` — what the OS believes about the link. Cheap, immediate,
 *      and wrong exactly when it matters (captive portal, VPN, dead uplink).
 *   2. Real requests — what actually happened when the app tried. Free, since
 *      the app was making the request anyway, and definitive.
 *
 * The monitor believes (1) about whether a packet can leave the device and (2)
 * about whether the server is answering, and only falls back to an explicit
 * `/health` probe when (2) has gone quiet and it needs to find out when to stop
 * showing a banner.
 */

import * as Network from 'expo-network';

import { subscribeToAppState } from '@/lib/app-state';
import { createLogger } from '@/lib/logger';

import { probeApiReachable } from './reachability';
import {
  INITIAL_NETWORK_STATUS,
  type ConnectionType,
  type NetworkFault,
  type NetworkState,
  type NetworkStatus,
} from './types';

const log = createLogger('network');

/* -------------------------------------------------------------------------- */
/* Probe scheduling                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Exponential backoff for the recovery probe: 2s, 4s, 8s, 16s, then every 30s.
 *
 * The first step is short because the common case is a two-second blip and the
 * banner should go away by itself; the cap exists because the uncommon case is
 * a server that is down for an hour, and polling it every two seconds from
 * every device is how a recovering server gets knocked over again.
 */
const PROBE_BACKOFF_MS: readonly number[] = [2_000, 4_000, 8_000, 16_000, 30_000];

const MAX_BACKOFF_MS = 30_000;

function backoffFor(attempt: number): number {
  const index = Math.min(attempt, PROBE_BACKOFF_MS.length - 1);
  return PROBE_BACKOFF_MS[index] ?? MAX_BACKOFF_MS;
}

/* -------------------------------------------------------------------------- */
/* Native type mapping                                                        */
/* -------------------------------------------------------------------------- */

const CONNECTION_TYPE: Record<string, ConnectionType> = {
  WIFI: 'wifi',
  CELLULAR: 'cellular',
  ETHERNET: 'ethernet',
  BLUETOOTH: 'bluetooth',
  VPN: 'vpn',
  WIMAX: 'other',
  OTHER: 'other',
  NONE: 'none',
  UNKNOWN: 'unknown',
};

function toConnectionType(value: Network.NetworkStateType | undefined): ConnectionType {
  if (value === undefined) return 'unknown';
  return CONNECTION_TYPE[value] ?? 'unknown';
}

/* -------------------------------------------------------------------------- */
/* Monitor state                                                              */
/* -------------------------------------------------------------------------- */

interface MonitorState {
  /** What the OS says about the link. `null` until the first read lands. */
  hasLink: boolean | null;
  /**
   * What the OS says about internet reachability over that link.
   *
   * `null` means "not reported" and must NOT be read as `false` — iOS never
   * distinguishes it from `hasLink`, and an Android device that has not yet
   * validated the network reports nothing rather than a negative.
   */
  internetReachable: boolean | null;
  connectionType: ConnectionType;
  /**
   * Whether the API is answering. Starts optimistic: the app has not tried yet,
   * and an "Offline" banner on a cold start that a first successful request
   * would immediately dismiss is worse than a moment of quiet confidence.
   */
  apiAnswering: boolean;
  lastContactAt: number | null;
}

const state: MonitorState = {
  hasLink: null,
  internetReachable: null,
  connectionType: 'unknown',
  apiAnswering: true,
  lastContactAt: null,
};

let status: NetworkStatus = INITIAL_NETWORK_STATUS;

const listeners = new Set<(next: NetworkStatus) => void>();

/** Live only while the monitor is started, and cleared by `stop`. */
let unsubscribeNative: (() => void) | null = null;
let unsubscribeAppState: (() => void) | null = null;
let probeTimer: ReturnType<typeof setTimeout> | null = null;
let probeAttempt = 0;
let probeInFlight = false;
let started = false;
let foregrounded = true;
let refCount = 0;

/* -------------------------------------------------------------------------- */
/* Derivation                                                                 */
/* -------------------------------------------------------------------------- */

function deriveFault(): NetworkFault | null {
  // `null` (unknown) is treated as "fine" — see the field comments. Only an
  // explicit negative from the OS is evidence of a problem.
  if (state.hasLink === false) return 'no-network';
  if (state.internetReachable === false) return 'no-internet';
  if (!state.apiAnswering) return 'api-unreachable';
  return null;
}

function stateFor(fault: NetworkFault | null): NetworkState {
  if (fault === null) return 'online';
  // Only the API being unreachable is "reconnecting": the user's own network is
  // fine, so there is nothing for them to fix and it may well come back on its
  // own. The other two faults are squarely offline.
  return fault === 'api-unreachable' ? 'reconnecting' : 'offline';
}

function publish(): void {
  const fault = deriveFault();
  const next: NetworkStatus = {
    state: stateFor(fault),
    isOnline: fault === null,
    isOffline: fault === 'no-network' || fault === 'no-internet',
    isReconnecting: fault === 'api-unreachable',
    fault,
    connectionType: state.connectionType,
    lastContactAt: state.lastContactAt,
  };

  const unchanged =
    next.state === status.state &&
    next.fault === status.fault &&
    next.connectionType === status.connectionType &&
    next.lastContactAt === status.lastContactAt;

  if (unchanged) return;

  const previous = status;
  status = next;

  if (previous.state !== next.state) {
    log.info('state changed', { from: previous.state, to: next.state, fault: next.fault });
  }

  for (const listener of [...listeners]) {
    try {
      listener(next);
    } catch (error) {
      log.error('subscriber threw', { error });
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Recovery probe                                                             */
/* -------------------------------------------------------------------------- */

function clearProbe(): void {
  if (probeTimer !== null) {
    clearTimeout(probeTimer);
    probeTimer = null;
  }
}

/**
 * Keeps asking `/health` until it answers, then stops.
 *
 * Only ever runs while the app is FOREGROUNDED and the device believes it has a
 * connection. Probing in the background would burn battery to learn something
 * nobody is looking at, and probing with no link would fail by definition.
 */
function scheduleProbe(): void {
  clearProbe();

  if (!started || !foregrounded) return;
  if (state.hasLink === false || state.internetReachable === false) return;
  if (state.apiAnswering) return;

  const delay = backoffFor(probeAttempt);
  probeTimer = setTimeout(() => {
    probeTimer = null;
    void runProbe();
  }, delay);
}

async function runProbe(): Promise<void> {
  if (probeInFlight) return;
  probeInFlight = true;

  try {
    const reachable = await probeApiReachable();

    if (reachable) {
      probeAttempt = 0;
      reportApiSuccess();
      return;
    }

    probeAttempt += 1;
    scheduleProbe();
  } finally {
    probeInFlight = false;
  }
}

/* -------------------------------------------------------------------------- */
/* Native reads                                                               */
/* -------------------------------------------------------------------------- */

function applyNativeState(native: Network.NetworkState): void {
  const hasLink = native.isConnected ?? null;
  state.hasLink = hasLink;
  state.internetReachable = native.isInternetReachable ?? null;
  state.connectionType = toConnectionType(native.type);

  if (hasLink === false) {
    // Nothing to probe for: there is no path. The banner is already correct.
    clearProbe();
  } else if (!state.apiAnswering) {
    // Coming back onto a network is the moment to find out whether the server
    // is there, rather than waiting for the user to tap something and fail.
    probeAttempt = 0;
    scheduleProbe();
  }

  publish();
}

/**
 * Reads the OS state and applies it, whether or not the monitor is started.
 *
 * NOT guarded on `started` on purpose. The session bridge asks this question
 * during boot, before any provider has mounted — "am I offline?" is the first
 * thing `restoreSession` needs to know, and answering "probably online" because
 * nobody had subscribed yet is how an offline start turns into a sign-out. The
 * probe scheduling that follows is still guarded, so nothing is left running.
 */
async function readNativeState(): Promise<void> {
  try {
    const native = await Network.getNetworkStateAsync();
    applyNativeState(native);
  } catch (error) {
    // A device that cannot report its own connectivity is not evidence of being
    // offline — the app falls back to learning from real requests, which is the
    // more reliable source anyway.
    log.warn('could not read network state', { error });
  }
}

/* -------------------------------------------------------------------------- */
/* Public surface                                                             */
/* -------------------------------------------------------------------------- */

/**
 * A request reached the server and got an answer.
 *
 * Called from the axios response interceptor for BOTH successes and server-sent
 * errors: a 403 proves the network works just as well as a 200 does.
 */
export function reportApiSuccess(): void {
  state.lastContactAt = Date.now();

  if (!state.apiAnswering) {
    state.apiAnswering = true;
    probeAttempt = 0;
    clearProbe();
  }

  publish();
}

/**
 * A request failed WITHOUT an answer — a timeout, a refused connection, DNS.
 *
 * Not called for anything the server said, and not called for a cancellation:
 * both of those prove the opposite of what this reports.
 */
export function reportApiFailure(): void {
  if (!state.apiAnswering) {
    // Already known; just keep the probe alive if the app is foregrounded.
    if (probeTimer === null && !probeInFlight) scheduleProbe();
    return;
  }

  state.apiAnswering = false;
  probeAttempt = 0;
  publish();
  scheduleProbe();
}

export function getNetworkStatus(): NetworkStatus {
  return status;
}

/** Subscribes to status changes. Returns the unsubscribe function. */
export function subscribeToNetworkStatus(listener: (next: NetworkStatus) => void): () => void {
  listeners.add(listener);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    listeners.delete(listener);
  };
}

/**
 * Re-reads the OS state and, if the API is believed down, probes it immediately.
 *
 * This is what pull-to-refresh calls while offline: the user asking "check
 * again" deserves an answer now rather than at the next backoff step.
 */
export async function refreshNetworkStatus(): Promise<NetworkStatus> {
  await readNativeState();
  if (!state.apiAnswering && state.hasLink !== false) {
    clearProbe();
    await runProbe();
  }
  return status;
}

/**
 * Starts the monitor. Reference-counted, so nesting providers (or a StrictMode
 * double-mount) opens exactly one native listener.
 *
 * Returns the stop function.
 */
export function startNetworkMonitor(): () => void {
  refCount += 1;

  if (!started) {
    started = true;
    foregrounded = true;

    // One subscription each, both released in `stop`.
    const subscription = Network.addNetworkStateListener((event) => {
      if (!started) return;
      applyNativeState(event);
    });
    unsubscribeNative = () => {
      subscription.remove();
    };

    unsubscribeAppState = subscribeToAppState((appState) => {
      foregrounded = appState === 'active';
      if (!foregrounded) {
        // Nothing is watching the banner and nothing can act on the answer.
        clearProbe();
        return;
      }

      // Connectivity very often changed while the app was away, and the OS does
      // not replay the events we missed.
      void readNativeState();
      scheduleProbe();
    });

    void readNativeState();
  }

  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    refCount -= 1;
    if (refCount <= 0) stop();
  };
}

function stop(): void {
  refCount = 0;
  started = false;
  clearProbe();
  probeAttempt = 0;
  unsubscribeNative?.();
  unsubscribeNative = null;
  unsubscribeAppState?.();
  unsubscribeAppState = null;
}

/** Test seam: stops the monitor and returns every field to its initial value. */
export function resetNetworkMonitorForTests(): void {
  stop();
  listeners.clear();
  state.hasLink = null;
  state.internetReachable = null;
  state.connectionType = 'unknown';
  state.apiAnswering = true;
  state.lastContactAt = null;
  probeInFlight = false;
  status = INITIAL_NETWORK_STATUS;
}

/** Exposed for the listener-leak tests only. */
export function networkMonitorIsRunning(): boolean {
  return started;
}

export function networkSubscriberCount(): number {
  return listeners.size;
}
