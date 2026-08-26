/**
 * Turning a refused stock operation into a sentence worth reading.
 *
 * The generic mapping in `lib/api/errors.ts` covers every code the server can
 * emit, but two of them carry data a person standing at a shelf actually needs.
 * `INSUFFICIENT_STOCK` is the important one: "There is not enough stock" tells
 * somebody to stop, while "Only 4 available at Shop" tells them what to do next.
 */

import { getUserMessage, mutationCertainty, normalizeError, type ApiError } from '@/lib/api';

import { LOCATION_LABEL, type InventoryLocation } from './types';

export interface InsufficientStockInfo {
  requested: number;
  available: number;
  location: InventoryLocation | null;
}

function isLocation(value: string): value is InventoryLocation {
  return value === 'SHOP' || value === 'GODOWN';
}

/**
 * Reads the structured figures out of an `INSUFFICIENT_STOCK` failure.
 *
 * The server sends them as `constraints: ['requested 30', 'available 4',
 * 'location SHOP']`. Parsed defensively: a missing or reshaped detail returns
 * null and the caller falls back to the generic message, because a half-parsed
 * "Only NaN available" would be worse than the vague sentence it replaced.
 */
export function parseInsufficientStock(error: ApiError): InsufficientStockInfo | null {
  if (error.code !== 'INSUFFICIENT_STOCK') return null;

  const constraints = error.details?.find((detail) => detail.field === 'quantity')?.constraints;
  if (constraints === undefined) return null;

  let requested: number | null = null;
  let available: number | null = null;
  let location: InventoryLocation | null = null;

  for (const constraint of constraints) {
    const [key, value] = constraint.split(' ');
    if (value === undefined) continue;

    if (key === 'requested') requested = Number.parseInt(value, 10);
    if (key === 'available') available = Number.parseInt(value, 10);
    if (key === 'location' && isLocation(value)) location = value;
  }

  if (requested === null || Number.isNaN(requested)) return null;
  if (available === null || Number.isNaN(available)) return null;

  return { requested, available, location };
}

/**
 * The message to show when a stock operation is refused.
 *
 * Falls back to the shared mapping for everything it has nothing better to say
 * about, so adding a new server code never leaves a blank error box.
 */
export function getStockErrorMessage(error: unknown): string {
  const normalized = normalizeError(error);
  const shortfall = parseInsufficientStock(normalized);

  if (shortfall !== null) {
    const where = shortfall.location === null ? '' : ` at ${LOCATION_LABEL[shortfall.location]}`;
    const unit = shortfall.available === 1 ? 'unit' : 'units';

    return shortfall.available === 0
      ? `There is no stock${where}. You asked for ${String(shortfall.requested)}.`
      : `Only ${String(shortfall.available)} ${unit} available${where}. You asked for ${String(shortfall.requested)}.`;
  }

  return getUserMessage(normalized);
}

/**
 * Whether a refusal means "nothing was changed".
 *
 * Delegates to the shared `mutationCertainty`, which knows two things this file
 * used to have to enumerate:
 *
 *   - every 4xx is a refusal the server decided before doing any work, so the
 *     domain codes below no longer need listing one by one;
 *   - a request DISPATCHED WHILE OFFLINE never left the device, which is the
 *     one transport failure that can be reported as definitely unapplied.
 *
 * That second point is the Phase 10 addition and it matters at the shelf: "no
 * connection, nothing was changed" is actionable, while "we cannot be sure"
 * sends somebody to go and count.
 */
export function isDefinitelyUnapplied(error: unknown): boolean {
  return mutationCertainty(error) === 'unapplied';
}
