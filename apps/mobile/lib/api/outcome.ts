/**
 * "Did that actually happen?" — the one question a failed mutation must answer
 * honestly.
 *
 * When a POST fails there are exactly two truths a client can hold:
 *
 *   UNAPPLIED  the server refused, or the request never left the device.
 *              Nothing changed. Saying so is safe and useful.
 *
 *   UNKNOWN    the request may have been received, executed and committed, and
 *              only the RESPONSE was lost. A timeout is the textbook case.
 *
 * Telling a warehouse "Stock out failed" when the stock did in fact leave is
 * how a count goes wrong, and telling them "Stock out succeeded" when it did
 * not is how a customer is promised something that is not there. The honest
 * third answer — "we could not confirm this" — is the whole point of this file.
 *
 * Note what is NOT here: a retry. Whether an unknown result may be retried
 * depends on whether the operation carries an idempotency key, which is a
 * property of the CALL, not of the error. See `features/inventory/idempotency`.
 */

import { ApiError, normalizeError } from './errors';

export type MutationCertainty =
  /** Provably nothing changed on the server. */
  | 'unapplied'
  /** The server may or may not have applied it. Say so. */
  | 'unknown';

/**
 * The ONLY codes that leave the outcome genuinely open.
 *
 * An inverted list, and deliberately so. Every other code in `ApiErrorCode` is
 * something the SERVER chose to say — `INSUFFICIENT_STOCK`, `SALE_INVALID_STATUS`,
 * `IDEMPOTENCY_KEY_REUSED`, `RECEIVING_EXCEEDS_ORDERED` and the rest are all
 * refusals decided before any write, or inside a transaction that rolled back as
 * a whole. Listing those instead would mean every new domain code silently
 * defaulted to "we cannot tell", which is the more alarming answer and would be
 * wrong for nearly all of them.
 *
 * The five here are the ones where the server either never spoke or did not
 * finish its sentence:
 *
 *   NETWORK_ERROR           no answer came back. Unless we KNOW the device was
 *                           offline when the request was dispatched, the request
 *                           may well have arrived and been carried out.
 *   TIMEOUT                 the textbook case: we stopped waiting, the server
 *                           did not stop working.
 *   INTERNAL_SERVER_ERROR   a 500 can be thrown after a partial write.
 *   SERVICE_UNAVAILABLE     503/504 from a proxy says nothing about whether the
 *                           application behind it ran. (`TRANSACTION_UNAVAILABLE`
 *                           is NOT this: it is our own code, and it means the
 *                           write was refused up front.)
 *   UNKNOWN                 by definition.
 */
const UNCERTAIN_CODES: ReadonlySet<string> = new Set([
  'NETWORK_ERROR',
  'TIMEOUT',
  'INTERNAL_SERVER_ERROR',
  'SERVICE_UNAVAILABLE',
  'UNKNOWN',
]);

/**
 * How sure we are that a failed mutation changed nothing.
 *
 * The rules, in order:
 *
 *   1. A cancellation is the app's own doing, and nothing in this app cancels a
 *      mutation — only queries — so it cannot mislead anybody about stock.
 *   2. Any code the server chose to send is a refusal it decided. See
 *      {@link UNCERTAIN_CODES} for the five exceptions.
 *   3. For those five: a 4xx still means the server looked and refused; a 5xx is
 *      unknown; and no status at all is unknown UNLESS the device was already
 *      known to be offline when the request was dispatched, in which case it
 *      never left.
 */
export function mutationCertainty(error: unknown): MutationCertainty {
  const apiError: ApiError = normalizeError(error);

  if (apiError.isCancelled) return 'unapplied';
  if (!UNCERTAIN_CODES.has(apiError.code)) return 'unapplied';

  const status = apiError.status;
  if (status !== undefined) {
    return status >= 400 && status < 500 ? 'unapplied' : 'unknown';
  }

  // A request the transport refused to send because there was no network is
  // the one transport failure we can be certain about.
  if (apiError.dispatchedOffline && apiError.isNetworkError) return 'unapplied';

  return 'unknown';
}

/** Convenience: `mutationCertainty(error) === 'unknown'`. */
export function isUnknownMutationResult(error: unknown): boolean {
  return mutationCertainty(error) === 'unknown';
}

/**
 * The heading for a failed mutation.
 *
 * "Failed" is a claim, and one this app is only allowed to make when it is
 * true. Anything unknown gets a heading that says exactly that instead.
 */
export function mutationOutcomeTitle(error: unknown, failedTitle: string): string {
  return mutationCertainty(error) === 'unknown' ? "Couldn't confirm the result" : failedTitle;
}

/**
 * The sentence under an unknown result.
 *
 * Deliberately tells the user what to DO — check, then retry — rather than
 * apologising. `retrySafe` is true for operations that carry an idempotency
 * key, where retrying with the same key cannot double-apply.
 */
export function unknownResultAdvice(retrySafe: boolean): string {
  return retrySafe
    ? 'Your connection was interrupted before the server answered. Trying again is safe — this operation will not be recorded twice.'
    : 'Your connection was interrupted before the server answered. Check before trying again, in case it went through.';
}
