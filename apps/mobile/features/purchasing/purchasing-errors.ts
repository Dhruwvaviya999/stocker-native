/**
 * Turning a refused purchase operation into a sentence worth reading.
 *
 * The generic mapping in `lib/api/errors.ts` covers every code the server can
 * emit, but two of them carry data an operator actually needs.
 * `RECEIVING_EXCEEDS_ORDERED` is the important one: "that is more than remains"
 * tells somebody to stop, while "Only 10 units remain to be received" tells them
 * what to type instead.
 */

import { getUserMessage, normalizeError, type ApiError } from '@/lib/api';

export interface RemainingInfo {
  requested: number;
  remaining: number;
  ordered: number | null;
  received: number | null;
  purchaseOrderItem: string | null;
}

/**
 * Reads the structured figures out of a `RECEIVING_EXCEEDS_ORDERED` failure.
 *
 * The server sends them as `constraints: ['requested 50', 'remaining 40',
 * 'ordered 100', 'received 60', 'purchaseOrderItem <id>']`. Parsed defensively:
 * a missing or reshaped detail returns null and the caller falls back to the
 * generic message, because a half-parsed "Only NaN remain" would be worse than
 * the vague sentence it replaced.
 */
export function parseRemaining(error: ApiError): RemainingInfo | null {
  if (error.code !== 'RECEIVING_EXCEEDS_ORDERED') return null;

  const constraints = error.details?.find((detail) => detail.field === 'quantity')?.constraints;
  if (constraints === undefined) return null;

  const numbers: Record<string, number> = {};
  let purchaseOrderItem: string | null = null;

  for (const constraint of constraints) {
    const [key, value] = constraint.split(' ');
    if (key === undefined || value === undefined) continue;

    if (key === 'purchaseOrderItem') {
      purchaseOrderItem = value;
      continue;
    }

    const parsed = Number.parseInt(value, 10);
    if (!Number.isNaN(parsed)) numbers[key] = parsed;
  }

  const requested = numbers['requested'];
  const remaining = numbers['remaining'];
  if (requested === undefined || remaining === undefined) return null;

  return {
    requested,
    remaining,
    ordered: numbers['ordered'] ?? null,
    received: numbers['received'] ?? null,
    purchaseOrderItem,
  };
}

/**
 * The message to show when a purchase operation is refused.
 *
 * Falls back to the shared mapping for anything it has nothing better to say
 * about, so a new server code never leaves a blank error box.
 */
export function getPurchasingErrorMessage(error: unknown): string {
  const normalized = normalizeError(error);
  const shortfall = parseRemaining(normalized);

  if (shortfall !== null) {
    if (shortfall.remaining === 0) {
      return 'Nothing remains to be received on that line.';
    }
    // Both halves agree with the count, so "1 unit remains" and "4 units
    // remain" are each grammatical.
    const noun = shortfall.remaining === 1 ? 'unit remains' : 'units remain';
    return `Only ${String(shortfall.remaining)} ${noun} to be received. You entered ${String(shortfall.requested)}.`;
  }

  // The server's own message for a status refusal names the CURRENT state
  // ("A purchase order that is cancelled cannot be received"), which is far more
  // useful than a generic sentence — so it is preferred where it exists.
  if (
    normalized.code === 'RECEIVING_NOT_ALLOWED' ||
    normalized.code === 'PURCHASE_ORDER_INVALID_STATUS'
  ) {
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
 */
export function isDefinitelyUnapplied(error: unknown): boolean {
  const code = normalizeError(error).code;
  return (
    code === 'RECEIVING_EXCEEDS_ORDERED' ||
    code === 'RECEIVING_NOT_ALLOWED' ||
    code === 'RECEIVING_INVALID_QUANTITY' ||
    code === 'RECEIVING_EMPTY' ||
    code === 'PURCHASE_ORDER_INVALID_STATUS' ||
    code === 'PURCHASE_ITEM_NOT_FOUND' ||
    code === 'PURCHASE_ITEM_DUPLICATE' ||
    code === 'VARIANT_INACTIVE' ||
    code === 'TRANSACTION_UNAVAILABLE' ||
    code === 'VALIDATION_ERROR' ||
    code === 'PERMISSION_DENIED' ||
    code === 'FORBIDDEN'
  );
}
