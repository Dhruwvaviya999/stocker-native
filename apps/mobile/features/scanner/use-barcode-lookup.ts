import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { ApiError, getUserMessage, normalizeError } from '@/lib/api';
import { scannerKeys } from '@/lib/query';
import { useActiveCompanyId } from '@/store/company-store';

import { fetchVariantByBarcode } from './api';
import type { BarcodeLookup } from './types';

/**
 * How long a scan result may be reused.
 *
 * SHORT. Long enough that holding a label steady, or scanning the same item
 * twice in a row onto a sale, does not pay for a second round trip — and short
 * enough that a price corrected in the catalog reaches the counter promptly.
 * This is the one cache in the app whose staleness a person would notice while
 * standing still.
 */
const SCAN_STALE_MS = 30_000;

/**
 * How long an unused scan result is kept before collection.
 *
 * Shorter than the app-wide five minutes on purpose. A day at a counter is
 * thousands of scans, and the default would hold every one of them until
 * something evicted it. Nothing needs a scan result after the item has been
 * dealt with.
 */
const SCAN_GC_MS = 60_000;

/** What a lookup can answer, as data rather than as an exception. */
export type BarcodeLookupOutcome =
  | { readonly kind: 'found'; readonly lookup: BarcodeLookup }
  | { readonly kind: 'not_found' }
  | {
      readonly kind: 'failed';
      readonly message: string;
      /**
       * True when the request never got an answer — no signal, or a server that
       * is not there. The scanner presents these differently from a refusal.
       */
      readonly offline: boolean;
    }
  /**
   * The caller abandoned this lookup — the sheet closed, the screen blurred, a
   * different code was scanned.
   *
   * Its own outcome rather than a `failed` with a quiet message, because the
   * difference is not cosmetic: a failure buzzes, shows a notice and stops the
   * scanner, and doing any of that for a request the app itself cancelled would
   * blame the user's network for the user's own tap.
   */
  | { readonly kind: 'cancelled' };

export interface BarcodeLookupApi {
  /** Resolves one barcode. Never rejects — every outcome is a value. */
  lookup: (barcode: string, options?: { signal?: AbortSignal }) => Promise<BarcodeLookupOutcome>;
  /** Drops every cached scan for this company. */
  forget: () => void;
}

/**
 * The scanner's read path.
 *
 * NOT `useQuery`. A query is a standing subscription — it refetches on focus,
 * on reconnect, and whenever its key changes — and a scanner's key changes with
 * every code that crosses the lens. Wired that way, sweeping a shelf would
 * queue a request per barcode and keep every one of them subscribed. `useQuery`
 * with `enabled` is the same thing wearing a coat: the key still has to be
 * state, and setting that state is what fires the request, so "explicit" and
 * "declarative" end up fighting over who owns the trigger.
 *
 * `fetchQuery` is the imperative half of the same cache. The scan handler asks
 * for exactly one barcode, exactly when a person scanned it, and gets the
 * cached answer for free if that code was read moments ago — which is precisely
 * the "hold it still and it re-reads" case. Nothing stays subscribed.
 *
 * IT DOES NOT THROW. A scanner that raised on a 404 would put its unhappiest,
 * most common path through a `catch`, and "this barcode is not in the catalog"
 * is an ordinary answer rather than a failure. The three outcomes are values,
 * so the state machine can switch on them.
 */
export function useBarcodeLookup(): BarcodeLookupApi {
  const client = useQueryClient();
  const companyId = useActiveCompanyId();

  const lookup = useCallback(
    async (barcode: string, options?: { signal?: AbortSignal }): Promise<BarcodeLookupOutcome> => {
      // Reached only if a scanner were mounted with no company selected, which
      // the layout redirect prevents. Answered rather than thrown, because the
      // caller has no better move than to show the message either way.
      if (companyId === null) {
        return { kind: 'failed', message: 'Select a company before scanning.', offline: false };
      }

      try {
        const data = await client.fetchQuery({
          queryKey: scannerKeys.barcode(companyId, barcode),
          // The signal is the caller's, not React Query's: a scanner sheet that
          // closes mid-lookup should stop the request there and then rather
          // than pay for an answer nothing will read.
          queryFn: ({ signal }) =>
            fetchVariantByBarcode(barcode, { signal: options?.signal ?? signal }),
          staleTime: SCAN_STALE_MS,
          gcTime: SCAN_GC_MS,
          // No retry. Somebody is standing still holding a phone; two silent
          // retries is several seconds of nothing happening, and the honest
          // answer is a "Try again" button they control. A network blip is
          // one more press away, not one more hidden wait.
          retry: false,
        });
        return { kind: 'found', lookup: data };
      } catch (error: unknown) {
        const apiError = normalizeError(error);

        // Checked FIRST. An abort is not a lookup failure and must not be
        // rendered as one.
        if (apiError.isCancelled || options?.signal?.aborted === true) {
          return { kind: 'cancelled' };
        }

        // NOT_FOUND is the server's answer for both "no such barcode" and "that
        // barcode belongs to another company" — deliberately indistinguishable,
        // so this branch must not try to tell them apart either.
        if (apiError.status === 404) {
          return { kind: 'not_found' };
        }

        return {
          kind: 'failed',
          message: describeLookupFailure(apiError),
          offline: apiError.isTransportFailure,
        };
      }
    },
    [client, companyId],
  );

  const forget = useCallback(() => {
    if (companyId === null) return;
    client.removeQueries({ queryKey: scannerKeys.company(companyId) });
  }, [client, companyId]);

  return { lookup, forget };
}

/**
 * The sentence shown under a failed scan.
 *
 * Offline is called out by name because it is the one cause the person can
 * actually do something about, and because a scanner that said "something went
 * wrong" in a stockroom with no signal would be blamed for the wrong thing.
 */
export function describeLookupFailure(error: ApiError): string {
  if (error.isNetworkError || error.isTimeout) {
    return 'No connection. The barcode was read, but the product could not be loaded.';
  }
  if (error.status === 403) {
    return 'You do not have permission to look up products.';
  }
  return getUserMessage(error);
}
