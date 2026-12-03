/**
 * One implementation of pull-to-refresh for the whole app.
 *
 * Four things every refresh control has to get right, and each of them is a bug
 * somewhere in most apps:
 *
 *   1. A second pull while the first is still running must not fire a second
 *      request. Lists are the easiest place in a mobile app to accidentally
 *      hammer a server.
 *   2. Refreshing while offline must not produce an error box. Nothing failed —
 *      the request was never sent, and the saved data on screen is still the
 *      best answer available.
 *   3. The spinner must always stop, including on the paths where nothing was
 *      requested.
 *   4. The user asked a question by pulling, so they deserve an answer. Silence
 *      reads as "broken".
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { normalizeError } from '@/lib/api/errors';
import { getNetworkStatus, refreshNetworkStatus } from '@/lib/network/monitor';
import { useNetworkStatus } from '@/lib/network/network-provider';

/** Shown after a pull that could not reach the server. */
const OFFLINE_NOTICE = "You're offline. This is the last saved copy.";
const UNREACHABLE_NOTICE = "Couldn't reach the server. This is the last saved copy.";

export interface RefreshHandle {
  /** Wire straight to `RefreshControl`'s `refreshing`. */
  readonly refreshing: boolean;
  /** Wire straight to `RefreshControl`'s `onRefresh`. */
  readonly onRefresh: () => void;
  /**
   * A sentence explaining why the last pull did not update anything, or `null`.
   * Clears itself as soon as the app is online again.
   */
  readonly notice: string | null;
}

/**
 * @param refetch what to run when there is a network to run it on. Usually
 *                `query.refetch`, or a function that refetches several.
 */
export function useRefreshHandle(refetch: () => Promise<unknown>): RefreshHandle {
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const status = useNetworkStatus();

  // A ref, not the state: `refreshing` is a render value and two taps in the
  // same frame would both read `false` from it.
  const inFlight = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // The reason for the notice has gone away; so should the notice. Doing this
  // from the live status rather than on a timer means it disappears exactly
  // when it stops being true. Adjusted during render on the change of status,
  // not by a setState inside an effect.
  const [lastState, setLastState] = useState(status.state);
  if (status.state !== lastState) {
    setLastState(status.state);
    if (status.state === 'online') setNotice(null);
  }

  const onRefresh = useCallback(() => {
    if (inFlight.current) return;
    inFlight.current = true;
    setRefreshing(true);

    void (async () => {
      try {
        // Read live rather than from the render closure: the pull may be the
        // first thing to happen after connectivity changed.
        if (getNetworkStatus().state !== 'online') {
          // Do not send. Instead, take the user's "check again" literally and
          // re-ask the OS and the server whether we are back — which is the
          // only useful work available in this state.
          const next = await refreshNetworkStatus();
          if (!mounted.current) return;

          if (next.state === 'online') {
            await refetch();
            if (mounted.current) setNotice(null);
            return;
          }

          setNotice(next.isOffline ? OFFLINE_NOTICE : UNREACHABLE_NOTICE);
          return;
        }

        await refetch();
        if (mounted.current) setNotice(null);
      } catch (error) {
        if (!mounted.current) return;
        const apiError = normalizeError(error);
        // Only transport failures earn the saved-data notice. A 403 or a 500 is
        // a real error and belongs to the screen's own error handling, which
        // still has the query's `error` to work with.
        if (apiError.isTransportFailure) {
          setNotice(apiError.dispatchedOffline ? OFFLINE_NOTICE : UNREACHABLE_NOTICE);
        }
      } finally {
        inFlight.current = false;
        if (mounted.current) setRefreshing(false);
      }
    })();
  }, [refetch]);

  return { refreshing, onRefresh, notice };
}
