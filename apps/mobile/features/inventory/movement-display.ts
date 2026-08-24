/**
 * How a movement is presented: its direction, its label, its colour.
 *
 * Pure functions with no React in them, because this is the logic most worth
 * testing directly — a movement rendered with the wrong sign is a screen that
 * tells somebody stock went up when it went down.
 *
 * THE SIGN CONVENTION LIVES HERE AND NOWHERE ELSE. The server signs `quantity`
 * only for ADJUSTMENT and leaves every other type positive, taking direction
 * from `type`. Every screen goes through `movementDelta`, so no component has to
 * remember which rule applied to the row it happens to be holding.
 */

import type { BadgeTone } from '@/components/ui';

import { LOCATION_LABEL, type Movement, type MovementType } from './types';

/** Which way a movement moved the position it is attached to. */
export type MovementDirection = 'in' | 'out' | 'none';

export const MOVEMENT_TYPE_LABEL: Readonly<Record<MovementType, string>> = {
  PURCHASE: 'Stock in',
  SALE: 'Stock out',
  TRANSFER_OUT: 'Transfer out',
  TRANSFER_IN: 'Transfer in',
  ADJUSTMENT: 'Adjustment',
  RETURN: 'Return',
};

/**
 * Ionicon per type. Direction is carried by the arrow, so the icon still reads
 * correctly for anyone who cannot distinguish the colours.
 */
export const MOVEMENT_TYPE_ICON = {
  PURCHASE: 'arrow-down-circle',
  SALE: 'arrow-up-circle',
  TRANSFER_OUT: 'arrow-forward-circle',
  TRANSFER_IN: 'arrow-back-circle',
  ADJUSTMENT: 'construct',
  RETURN: 'return-down-back',
} as const satisfies Record<MovementType, string>;

/**
 * The signed effect on the position this movement belongs to.
 *
 * ADJUSTMENT carries its own sign because its direction is not implied by its
 * type — a count can go either way. Everything else is positive on the wire and
 * gets its sign from `type` here.
 */
export function movementDelta(movement: Pick<Movement, 'type' | 'quantity'>): number {
  switch (movement.type) {
    case 'PURCHASE':
    case 'TRANSFER_IN':
    case 'RETURN':
      return Math.abs(movement.quantity);
    case 'SALE':
    case 'TRANSFER_OUT':
      return -Math.abs(movement.quantity);
    case 'ADJUSTMENT':
      // Already signed by the server. Passed through UNCHANGED — recomputing it
      // from before/after would silently disagree if the two ever diverged, and
      // the recorded delta is the fact.
      return movement.quantity;
  }
}

export function movementDirection(movement: Pick<Movement, 'type' | 'quantity'>): MovementDirection {
  const delta = movementDelta(movement);
  if (delta > 0) return 'in';
  if (delta < 0) return 'out';
  // A zero-delta adjustment: "counted, and it matched". Recorded on purpose, so
  // it must render as its own thing rather than borrow an arrow it did not earn.
  return 'none';
}

/**
 * Semantic tone for the row.
 *
 * By DIRECTION, not by type, so the colour always answers "did this position go
 * up or down" — the question somebody scanning a history is actually asking. An
 * adjustment that removes stock is therefore red like any other decrease, not
 * amber because of what caused it.
 */
export function movementTone(movement: Pick<Movement, 'type' | 'quantity'>): BadgeTone {
  switch (movementDirection(movement)) {
    case 'in':
      return 'success';
    case 'out':
      return 'destructive';
    case 'none':
      return 'neutral';
  }
}

/** `+12` / `-7` / `0`. The sign is always explicit for a nonzero delta. */
export function formatDelta(movement: Pick<Movement, 'type' | 'quantity'>): string {
  const delta = movementDelta(movement);
  if (delta === 0) return '0';
  return delta > 0 ? `+${String(delta)}` : String(delta);
}

/**
 * Where it happened, spelled out for a transfer.
 *
 * A transfer leg is meaningless without its other end: "Shop" alone does not say
 * whether stock arrived or left, and the two legs would look identical.
 */
export function movementLocationLabel(
  movement: Pick<Movement, 'type' | 'location' | 'counterpartLocation'>,
): string {
  const here = LOCATION_LABEL[movement.location];
  if (movement.counterpartLocation === undefined) return here;

  const there = LOCATION_LABEL[movement.counterpartLocation];
  return movement.type === 'TRANSFER_OUT' ? `${here} → ${there}` : `${there} → ${here}`;
}

/**
 * "Nike Air Max 90 · 9 / Black", or the SKU when the product is gone.
 *
 * Never empty: a movement whose variant can no longer be loaded is still a real
 * historical fact, and dropping it from the feed because its label is missing
 * would put a hole in the audit trail.
 */
export function productLabel(product: Movement['product']): string {
  if (product === null) return 'Unknown item';

  const attributes = [product.size, product.color].filter(
    (part): part is string => part !== undefined && part !== '',
  );
  const suffix = attributes.length === 0 ? '' : ` · ${attributes.join(' / ')}`;
  const name = product.articleName === '' ? product.sku : product.articleName;

  return `${name}${suffix}`;
}

/** The secondary line: article number and SKU, whichever exist. */
export function productSubLabel(product: Movement['product']): string {
  if (product === null) return '';
  return [product.articleNo, product.sku].filter((part) => part !== '').join(' · ');
}

/**
 * A short absolute timestamp.
 *
 * Absolute rather than relative ("2 hours ago") because this is an audit trail:
 * somebody reconciling a count needs to know when, not roughly how long ago. The
 * device locale decides the format; the server sends UTC and the runtime
 * converts.
 */
export function formatMovementTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;

  return date.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}
