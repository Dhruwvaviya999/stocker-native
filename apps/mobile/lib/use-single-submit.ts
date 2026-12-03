/**
 * One submission per intent, however many times the button is pressed.
 *
 * WHY `isPending` IS NOT ENOUGH. A disabled button and a `!mutation.isPending`
 * guard both read RENDER state, and React does not re-render between two taps
 * that land in the same batch. On a mid-range Android phone a determined
 * double-tap is comfortably inside that window, and both taps see
 * `isPending === false` — so two stock movements go out, with the SAME
 * idempotency key, and the server correctly treats the second as a replay.
 *
 * That is a benign outcome for the operations that carry a key. It is not
 * benign for the ones that do not, and it is wasted network either way. A ref
 * flips synchronously, inside the handler, before React has been asked
 * anything — which is the only thing that closes the window.
 *
 * The idempotency key remains the real guarantee; this is the courtesy that
 * stops it having to be one.
 */

import { useCallback, useEffect, useRef } from 'react';

export interface SingleSubmit {
  /**
   * Claims the right to submit. Returns `false` when a submission is already
   * in flight, in which case the caller must do nothing at all.
   */
  readonly begin: () => boolean;
  /** Releases the claim. Call from `onSettled`, so a failure can be retried. */
  readonly end: () => void;
}

export function useSingleSubmit(): SingleSubmit {
  const inFlight = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const begin = useCallback((): boolean => {
    if (inFlight.current) return false;
    inFlight.current = true;
    return true;
  }, []);

  const end = useCallback((): void => {
    inFlight.current = false;
  }, []);

  return { begin, end };
}
