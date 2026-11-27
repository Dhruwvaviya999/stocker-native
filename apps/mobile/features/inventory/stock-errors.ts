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
  /** Which line of a multi-line transfer was short (0-based); null otherwise. */
  line: number | null;
}

/**
 * A count refused because the figure it was taken against has moved on.
 *
 * All three numbers matter and none is redundant:
 *
 *   expected  what the screen was showing when the count started
 *   current   what the shelf is recorded as now
 *   counted   what the person physically counted, which is still good
 *
 * Without `current` the only option is to go and look again. With it, the
 * person can see whether the change explains the discrepancy and decide in
 * place — which is what section 19 asks for, and why the figures travel on the
 * refusal rather than only in a log.
 */
export interface StockCountConflictInfo {
  expected: number;
  current: number;
  counted: number;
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
  let line: number | null = null;

  for (const constraint of constraints) {
    const [key, value] = constraint.split(' ');
    if (value === undefined) continue;

    if (key === 'requested') requested = Number.parseInt(value, 10);
    if (key === 'available') available = Number.parseInt(value, 10);
    if (key === 'location' && isLocation(value)) location = value;
    if (key === 'line') {
      const parsed = Number.parseInt(value, 10);
      line = Number.isNaN(parsed) ? null : parsed;
    }
  }

  if (requested === null || Number.isNaN(requested)) return null;
  if (available === null || Number.isNaN(available)) return null;

  return { requested, available, location, line };
}

/**
 * Reads the figures out of an `INVENTORY_CONFLICT` raised by a stale count.
 *
 * Same defensive parse as `parseInsufficientStock`: a missing or reshaped
 * detail returns null and the caller falls back to the plain sentence, because
 * a panel reading "Current stock: NaN" would be worse than the sentence it
 * replaced.
 */
export function parseStockCountConflict(error: ApiError): StockCountConflictInfo | null {
  if (error.code !== 'INVENTORY_CONFLICT') return null;

  const constraints = error.details?.find(
    (detail) => detail.field === 'physicalQuantity',
  )?.constraints;
  if (constraints === undefined) return null;

  const figures = new Map<string, string>();
  for (const constraint of constraints) {
    const [key, value] = constraint.split(' ');
    if (key !== undefined && value !== undefined) figures.set(key, value);
  }

  const read = (key: string): number | null => {
    const raw = figures.get(key);
    if (raw === undefined) return null;
    const parsed = Number.parseInt(raw, 10);
    return Number.isNaN(parsed) ? null : parsed;
  };

  const expected = read('expected');
  const current = read('current');
  const counted = read('counted');
  if (expected === null || current === null || counted === null) return null;

  const rawLocation = figures.get('location');
  const location = rawLocation !== undefined && isLocation(rawLocation) ? rawLocation : null;

  return { expected, current, counted, location };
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
