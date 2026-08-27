/**
 * Showing a transfer as one event instead of two.
 *
 * ==================== THE PROBLEM ====================
 * A transfer writes TWO ledger entries — a TRANSFER_OUT at the source and a
 * TRANSFER_IN at the destination — and that is correct: each position's history
 * has to explain its own quantity, and a single row could not sit in both.
 *
 * But a person reading a history did not perform two operations. They moved
 * five pairs from the Shop to the Godown, once. Two adjacent rows saying "-5
 * Shop" and "+5 Godown" invite exactly the wrong reading: that ten units were
 * involved, or that something happened twice.
 *
 * ==================== THE KEY ALREADY EXISTS ====================
 * Both legs carry the SAME `idempotencyKey`, because they came from one
 * request. The ledger's unique index is `(company, idempotencyKey, type)`, so
 * the pair is exactly representable and a third leg under one key is
 * impossible.
 *
 * That is the grouping key, and using it means no second ledger, no new field,
 * and no server change. The underlying two movements are preserved untouched —
 * this is a VIEW over them, and both are still there for anybody reconciling.
 *
 * ==================== WHAT IS DELIBERATELY NOT DONE ====================
 * Pairs are only formed from movements ALREADY IN HAND. A page that contains
 * one leg and not the other renders that leg alone, exactly as the ledger
 * records it, rather than fetching the partner or holding the row back until
 * the next page arrives. A history that hides entries until more data loads is
 * worse than one that occasionally shows a half — and the half is still true.
 */

import type { Movement } from './types';

/** One row in the history feed: a transfer pair, or a single movement. */
export type MovementEntry =
  | { readonly kind: 'single'; readonly key: string; readonly movement: Movement }
  | {
      readonly kind: 'transfer';
      readonly key: string;
      /** The leg that left the source. */
      readonly out: Movement;
      /** The leg that arrived at the destination. */
      readonly into: Movement;
    };

function isTransferLeg(movement: Movement): boolean {
  return movement.type === 'TRANSFER_OUT' || movement.type === 'TRANSFER_IN';
}

/**
 * Collapses transfer legs that are present as a pair.
 *
 * ORDER IS PRESERVED: the pair takes the position of whichever leg appeared
 * first, so a feed sorted newest-first stays sorted. Reordering a history to
 * suit a grouping would be a worse lie than not grouping at all.
 *
 * Linear, single pass, no sorting — this runs on every render of a list that
 * grows by twenty rows at a time.
 */
export function groupMovements(movements: readonly Movement[]): MovementEntry[] {
  /** Legs seen but not yet paired, by idempotency key. */
  const pending = new Map<string, { movement: Movement; index: number }>();
  const entries: (MovementEntry | null)[] = [];

  for (const movement of movements) {
    if (!isTransferLeg(movement)) {
      entries.push({ kind: 'single', key: movement.id, movement });
      continue;
    }

    const partner = pending.get(movement.idempotencyKey);

    if (partner === undefined) {
      pending.set(movement.idempotencyKey, { movement, index: entries.length });
      entries.push({ kind: 'single', key: movement.id, movement });
      continue;
    }

    // The partner arrived. Replace the earlier row in place — keeping its
    // position in the feed — and drop this one.
    const [out, into] =
      partner.movement.type === 'TRANSFER_OUT'
        ? [partner.movement, movement]
        : [movement, partner.movement];

    entries[partner.index] = {
      kind: 'transfer',
      // Stable across renders and unique in the feed: one transfer, one key.
      key: `transfer:${movement.idempotencyKey}`,
      out,
      into,
    };
    pending.delete(movement.idempotencyKey);
    entries.push(null);
  }

  return entries.filter((entry): entry is MovementEntry => entry !== null);
}

/** The quantity a transfer moved. Positive; the legs carry the direction. */
export function transferQuantity(entry: Extract<MovementEntry, { kind: 'transfer' }>): number {
  return Math.abs(entry.out.quantity);
}

/**
 * Whether a grouped feed is showing this movement inside a pair.
 *
 * Used by screens that need to know a row is half of something bigger — for
 * instance to avoid captioning it "stock left this location", which is true of
 * the leg and misleading about the operation.
 */
export function isGroupedTransfer(entry: MovementEntry): entry is Extract<
  MovementEntry,
  { kind: 'transfer' }
> {
  return entry.kind === 'transfer';
}
