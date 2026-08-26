/**
 * What "connected" means in this app, as a type.
 *
 * THREE states, not two. A phone that is on a café Wi-Fi with a captive portal
 * reports a perfectly good link and cannot reach anything; a phone in a
 * stockroom has a link, has internet, and still cannot reach an API that is
 * being redeployed. Collapsing all of that into `isOnline: boolean` is what
 * produces the two worst messages a mobile app can show — "no internet" to
 * somebody whose internet is fine, and a spinner to somebody who has none.
 */

/** Why the app is not talking to the server. `null` when it is. */
export type NetworkFault =
  /** The device reports no active connection at all. */
  | 'no-network'
  /** There is a link, but the OS says the internet is not reachable over it. */
  | 'no-internet'
  /** Link and internet look fine; our API is the thing not answering. */
  | 'api-unreachable';

export type NetworkState =
  /** The API answered recently, and the device has a usable connection. */
  | 'online'
  /** Nothing will get through: no link, or a link with no internet. */
  | 'offline'
  /**
   * The device is connected but the API is not answering. Distinct from
   * `offline` because the user's own network is not the problem, and distinct
   * from `online` because a request is unlikely to succeed right now.
   */
  | 'reconnecting';

/**
 * Normalised connection type. Mirrors `expo-network`'s `NetworkStateType` minus
 * the platform-specific members this app has no use for, so a screen never
 * imports the native enum.
 */
export type ConnectionType =
  | 'wifi'
  | 'cellular'
  | 'ethernet'
  | 'bluetooth'
  | 'vpn'
  | 'other'
  | 'none'
  | 'unknown';

export interface NetworkStatus {
  readonly state: NetworkState;
  /** `state === 'online'`. */
  readonly isOnline: boolean;
  /** `state === 'offline'` — nothing will get through. */
  readonly isOffline: boolean;
  /** `state === 'reconnecting'` — the API specifically is not answering. */
  readonly isReconnecting: boolean;
  /**
   * Why, when the state is not `online`. `null` while online.
   *
   * This is the field that separates "check your connection" from "the server
   * is not answering", which are different problems with different remedies.
   */
  readonly fault: NetworkFault | null;
  readonly connectionType: ConnectionType;
  /**
   * When the API last answered anything at all, as an epoch millisecond value,
   * or `null` if it never has in this app session.
   *
   * Drives "Last updated 10:42" rather than any decision — a clock the user can
   * change is not something to branch on.
   */
  readonly lastContactAt: number | null;
}

export const INITIAL_NETWORK_STATUS: NetworkStatus = {
  // Optimistic on purpose. The first read from the OS is asynchronous, and
  // opening the app behind an "Offline" banner that disappears a tick later is
  // worse than being briefly wrong in the direction of "carry on".
  state: 'online',
  isOnline: true,
  isOffline: false,
  isReconnecting: false,
  fault: null,
  connectionType: 'unknown',
  lastContactAt: null,
};
