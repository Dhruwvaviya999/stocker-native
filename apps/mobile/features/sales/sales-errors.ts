/**
 * Turning a refused sale operation into a sentence worth reading.
 *
 * The generic mapping in `lib/api/errors.ts` covers every code the server can
 * emit. Two of them deserve better here.
 *
 * `INSUFFICIENT_STOCK` is the important one, and it is reused rather than
 * reimplemented: fulfilment refuses through the SAME inventory engine as a
 * manual stock issue, with the same `requested / available / location`
 * constraints, so `parseInsufficientStock` already reads it correctly. A second
 * parser would be a second thing to keep in step with the server.
 *
 * The one thing the server cannot tell us is WHICH line ran out — the refusal is
 * raised inside the inventory engine, which knows a variant and a location but
 * not the sale it is being asked on behalf of. So the caller says "check the
 * stock for these items" rather than inventing a line it cannot identify.
 */

import { getStockErrorMessage, parseInsufficientStock } from '@/features/inventory';
import { getUserMessage, normalizeError } from '@/lib/api';

/**
 * The message to show when a sale operation is refused.
 *
 * Falls back to the shared mapping for anything it has nothing better to say
 * about, so a new server code never leaves a blank error box.
 */
export function getSalesErrorMessage(error: unknown): string {
  const normalized = normalizeError(error);

  // Delegated, so "Only 4 units available at Shop" reads identically whether the
  // stock was refused to a sale or to a manual issue.
  if (parseInsufficientStock(normalized) !== null) {
    return getStockErrorMessage(normalized);
  }

  // The server's own message for a status refusal names the CURRENT state ("A
  // sale that is already fulfilled cannot be confirmed"), which is what tells
  // somebody whether they are too early or too late — far more useful than a
  // generic sentence, so it is preferred where it exists.
  if (normalized.code === 'SALE_INVALID_STATUS' || normalized.code === 'CUSTOMER_INACTIVE') {
    const message = normalized.message.trim();
    if (message !== '') return message;
  }

  return getUserMessage(normalized);
}

/**
 * Whether a refusal means "nothing was changed".
 *
 * Worth saying out loud for these, because the difference between "refused" and
 * "possibly half-applied" is the difference between trying again and going to
 * count the shelf. All of them are decided BEFORE any write, or inside a
 * transaction that rolled back.
 *
 * `IDEMPOTENCY_KEY_REUSED` is deliberately IN the list and worth explaining: it
 * means this key was already used for a DIFFERENT operation, so this request was
 * rejected outright — the earlier operation stands, and this one did nothing.
 */
export function isDefinitelyUnapplied(error: unknown): boolean {
  const code = normalizeError(error).code;
  return (
    code === 'INSUFFICIENT_STOCK' ||
    code === 'SALE_INVALID_STATUS' ||
    code === 'SALE_EMPTY' ||
    code === 'SALE_ITEM_DUPLICATE' ||
    code === 'SALE_NOT_FOUND' ||
    code === 'CUSTOMER_NOT_FOUND' ||
    code === 'CUSTOMER_INACTIVE' ||
    code === 'VARIANT_NOT_FOUND' ||
    code === 'VARIANT_INACTIVE' ||
    code === 'IDEMPOTENCY_KEY_REUSED' ||
    code === 'TRANSACTION_UNAVAILABLE' ||
    code === 'VALIDATION_ERROR' ||
    code === 'PERMISSION_DENIED' ||
    code === 'FORBIDDEN'
  );
}

/**
 * Whether retrying is safe WITHOUT changing the idempotency key.
 *
 * True for everything except a reused key, which is the one refusal that says
 * the key itself is the problem: the same key described a different operation
 * earlier, and sending it again with the same body will be refused again.
 */
export function canRetryWithSameKey(error: unknown): boolean {
  return normalizeError(error).code !== 'IDEMPOTENCY_KEY_REUSED';
}
