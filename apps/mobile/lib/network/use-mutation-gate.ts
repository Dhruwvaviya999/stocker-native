/**
 * Whether a stock-changing operation may be attempted right now.
 *
 * THE RULE THIS ENFORCES, and the reason this file exists:
 *
 *   A stock movement is never queued. If the device cannot reach the server,
 *   the operation does not happen and the user is told so — plainly, before
 *   they tap, not afterwards.
 *
 * The alternative, which several offline libraries make the default, is to
 * accept the tap and replay it later. For a shelf count that is catastrophic:
 * the app would say "Stock out recorded", the stock would not move, and the
 * discrepancy would surface days later as a number nobody can explain. Every
 * mutation in this app therefore runs with React Query's `networkMode: 'always'`
 * so it fails immediately rather than pausing, and this gate stops it being
 * attempted at all when we already know it cannot succeed.
 *
 * NOT a security control and not a correctness guarantee — the server is both.
 * It is the difference between an honest refusal and a confusing failure.
 */

import { useMemo } from 'react';

import { useNetworkStatus } from './network-provider';

export interface MutationGate {
  /** False when the app already knows the request cannot reach the server. */
  readonly canSubmit: boolean;
  /**
   * Why not, as a sentence to render next to the disabled button. `null` when
   * there is nothing in the way.
   */
  readonly blockedReason: string | null;
}

const OFFLINE_REASON =
  "You're offline. Stock changes are recorded on the server, so this needs a connection — nothing is saved on this device.";

const UNREACHABLE_REASON =
  "The server isn't answering right now. Stock changes are recorded there, so this has to wait until it is back.";

export function useMutationGate(): MutationGate {
  const status = useNetworkStatus();

  return useMemo(() => {
    if (status.state === 'online') return { canSubmit: true, blockedReason: null };

    return {
      canSubmit: false,
      // Two sentences rather than one, because the remedies differ: one is
      // "find some signal", the other is "wait, or tell somebody".
      blockedReason: status.isOffline ? OFFLINE_REASON : UNREACHABLE_REASON,
    };
  }, [status.state, status.isOffline]);
}
