/**
 * Connectivity detection (sections 4, 5, 6, 8 and 50).
 *
 * The real monitor runs against the fake `expo-network` from `jest.setup.ts`,
 * which holds a state and counts its subscriptions — so these tests assert on
 * the shipped derivation and the shipped listener lifecycle, not on a stub.
 *
 * The `/health` probe is the one thing mocked, because a test that made a real
 * request would be measuring the machine it runs on.
 */

import { networkListenerCount, setNetworkState } from '@/jest.setup';
import { appStateSubscriberCount, isAppStateListenerOpen } from '@/lib/app-state';

import {
  getNetworkStatus,
  networkSubscriberCount,
  refreshNetworkStatus,
  reportApiFailure,
  reportApiSuccess,
  startNetworkMonitor,
  subscribeToNetworkStatus,
} from './monitor';
import { probeApiReachable } from './reachability';
import { NetworkStateType } from '@/network-mock';

jest.mock('./reachability', () => ({
  probeApiReachable: jest.fn(async () => true),
  PROBE_TIMEOUT_MS: 5_000,
}));

const probe = probeApiReachable as jest.MockedFunction<typeof probeApiReachable>;

/** Lets the monitor's own async native read settle. */
async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

beforeEach(() => {
  probe.mockResolvedValue(true);
});

describe('deriving a state from the device and the server', () => {
  it('is online when the device is connected and the API is answering', async () => {
    const stop = startNetworkMonitor();
    await settle();

    expect(getNetworkStatus().state).toBe('online');
    expect(getNetworkStatus().fault).toBeNull();
    expect(getNetworkStatus().connectionType).toBe('wifi');
    stop();
  });

  it('is offline when the device reports no connection', async () => {
    const stop = startNetworkMonitor();
    await settle();

    setNetworkState({ type: NetworkStateType.NONE, isConnected: false, isInternetReachable: false });

    expect(getNetworkStatus().state).toBe('offline');
    expect(getNetworkStatus().fault).toBe('no-network');
    stop();
  });

  it('distinguishes Wi-Fi with no internet from no Wi-Fi at all', async () => {
    // The captive-portal case, and the reason `isConnected` alone is not enough:
    // the device is delighted with its connection and nothing will get through.
    const stop = startNetworkMonitor();
    await settle();

    setNetworkState({
      type: NetworkStateType.WIFI,
      isConnected: true,
      isInternetReachable: false,
    });

    expect(getNetworkStatus().state).toBe('offline');
    expect(getNetworkStatus().fault).toBe('no-internet');
    stop();
  });

  it('treats an unreported reachability as fine rather than as a negative', async () => {
    // iOS never reports it separately, and Android omits it before the network
    // has been validated. Reading `undefined` as `false` would put half the
    // installed base behind a permanent offline banner.
    const stop = startNetworkMonitor();
    await settle();

    setNetworkState({ type: NetworkStateType.CELLULAR, isConnected: true });

    expect(getNetworkStatus().state).toBe('online');
    expect(getNetworkStatus().connectionType).toBe('cellular');
    stop();
  });

  it('is RECONNECTING when the device is fine but the API is not answering', async () => {
    // Its own state because the remedy is different: there is nothing for the
    // user to fix, and it may well come back on its own.
    const stop = startNetworkMonitor();
    await settle();

    reportApiFailure();

    expect(getNetworkStatus().state).toBe('reconnecting');
    expect(getNetworkStatus().fault).toBe('api-unreachable');
    expect(getNetworkStatus().isOffline).toBe(false);
    stop();
  });

  it('returns to online as soon as any request gets an answer', async () => {
    const stop = startNetworkMonitor();
    await settle();

    reportApiFailure();
    expect(getNetworkStatus().state).toBe('reconnecting');

    // A 403 proves the network works exactly as well as a 200 does, which is
    // why the interceptor reports contact for both.
    reportApiSuccess();

    expect(getNetworkStatus().state).toBe('online');
    expect(getNetworkStatus().lastContactAt).not.toBeNull();
    stop();
  });

  it('prefers the device report over the API report when both are bad', async () => {
    // "No connection" is the more useful sentence: it names something the user
    // can act on, and the server being unreachable is a consequence of it.
    const stop = startNetworkMonitor();
    await settle();

    reportApiFailure();
    setNetworkState({ type: NetworkStateType.NONE, isConnected: false });

    expect(getNetworkStatus().fault).toBe('no-network');
    stop();
  });
});

describe('recovery', () => {
  it('probes /health and comes back online when it answers', async () => {
    const stop = startNetworkMonitor();
    await settle();

    reportApiFailure();
    expect(getNetworkStatus().state).toBe('reconnecting');

    await refreshNetworkStatus();

    expect(probe).toHaveBeenCalled();
    expect(getNetworkStatus().state).toBe('online');
    stop();
  });

  it('stays reconnecting while the probe keeps failing', async () => {
    probe.mockResolvedValue(false);

    const stop = startNetworkMonitor();
    await settle();

    reportApiFailure();
    await refreshNetworkStatus();

    expect(getNetworkStatus().state).toBe('reconnecting');
    stop();
  });

  it('does not probe when the device has no connection at all', async () => {
    const stop = startNetworkMonitor();
    await settle();

    setNetworkState({ type: NetworkStateType.NONE, isConnected: false });
    probe.mockClear();

    await refreshNetworkStatus();

    // There is no path to probe over. Asking anyway would burn battery to learn
    // something the OS already said.
    expect(probe).not.toHaveBeenCalled();
    stop();
  });
});

describe('listener lifecycle', () => {
  it('opens exactly one native listener however many times it is started', async () => {
    const first = startNetworkMonitor();
    const second = startNetworkMonitor();
    await settle();

    expect(networkListenerCount()).toBe(1);

    first();
    // Still one: the second holder has not let go.
    expect(networkListenerCount()).toBe(1);

    second();
    expect(networkListenerCount()).toBe(0);
  });

  it('leaves nothing behind after start, background, resume and stop', async () => {
    const stop = startNetworkMonitor();
    await settle();

    expect(networkListenerCount()).toBe(1);
    expect(appStateSubscriberCount()).toBe(1);
    expect(isAppStateListenerOpen()).toBe(true);

    stop();

    expect(networkListenerCount()).toBe(0);
    expect(appStateSubscriberCount()).toBe(0);
    expect(isAppStateListenerOpen()).toBe(false);
  });

  it('releases a status subscriber when it unsubscribes, and is idempotent', () => {
    const seen: string[] = [];
    const unsubscribe = subscribeToNetworkStatus((next) => seen.push(next.state));

    expect(networkSubscriberCount()).toBe(1);

    unsubscribe();
    unsubscribe();

    expect(networkSubscriberCount()).toBe(0);
    expect(seen).toEqual([]);
  });

  it('notifies subscribers only when something actually changed', async () => {
    const stop = startNetworkMonitor();
    await settle();

    const seen: string[] = [];
    const unsubscribe = subscribeToNetworkStatus((next) => seen.push(next.state));

    // Two identical reports. A provider that re-rendered on every one of these
    // would re-render on every successful request in the app.
    setNetworkState({ type: NetworkStateType.NONE, isConnected: false });
    setNetworkState({ type: NetworkStateType.NONE, isConnected: false });

    expect(seen).toEqual(['offline']);

    unsubscribe();
    stop();
  });
});
