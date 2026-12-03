/**
 * The fake network, and the seam that makes connectivity testable.
 *
 * `expo-network` is a native module with no JS implementation under Jest, so
 * something has to stand in. This stand-in is deliberately more than a stub: it
 * holds a state, it notifies listeners, and it COUNTS its subscriptions — which
 * is what lets the listener-leak tests assert that mounting, backgrounding,
 * navigating and unmounting leave exactly zero behind.
 *
 * Everything above the module boundary — the monitor, the banner, the query
 * layer's online manager, the offline session restore — runs for real against
 * this, so a passing test says something about the shipped code.
 */

export enum NetworkStateType {
  NONE = 'NONE',
  UNKNOWN = 'UNKNOWN',
  CELLULAR = 'CELLULAR',
  WIFI = 'WIFI',
  BLUETOOTH = 'BLUETOOTH',
  ETHERNET = 'ETHERNET',
  WIMAX = 'WIMAX',
  VPN = 'VPN',
  OTHER = 'OTHER',
}

export interface NetworkState {
  type?: NetworkStateType;
  isConnected?: boolean;
  isInternetReachable?: boolean;
}

type Listener = (event: NetworkState) => void;

export interface MockNetworkState {
  /** What `getNetworkStateAsync` will report. */
  current: NetworkState;
  /** Live listeners. Its SIZE is the leak assertion. */
  listeners: Set<Listener>;
  /** Makes the next `getNetworkStateAsync` reject, once. */
  failNextRead: boolean;
}

export const __state: MockNetworkState = {
  current: {
    type: NetworkStateType.WIFI,
    isConnected: true,
    isInternetReachable: true,
  },
  listeners: new Set<Listener>(),
  failNextRead: false,
};

export function getNetworkStateAsync(): Promise<NetworkState> {
  if (__state.failNextRead) {
    __state.failNextRead = false;
    return Promise.reject(new Error('network state unavailable'));
  }
  return Promise.resolve({ ...__state.current });
}

export function addNetworkStateListener(listener: Listener): { remove: () => void } {
  __state.listeners.add(listener);
  return {
    remove: () => {
      __state.listeners.delete(listener);
    },
  };
}

export function getIpAddressAsync(): Promise<string> {
  return Promise.resolve('0.0.0.0');
}

export function isAirplaneModeEnabledAsync(): Promise<boolean> {
  return Promise.resolve(false);
}

/**
 * Changes the device's connectivity and notifies every listener, exactly as the
 * native module does.
 */
export function __setNetworkState(next: NetworkState): void {
  __state.current = { ...next };
  for (const listener of [...__state.listeners]) {
    listener({ ...__state.current });
  }
}

/** Back to a healthy Wi-Fi connection, with no listeners. */
export function __reset(): void {
  __state.current = {
    type: NetworkStateType.WIFI,
    isConnected: true,
    isInternetReachable: true,
  };
  __state.listeners.clear();
  __state.failNextRead = false;
}
