/**
 * Phase 13 decisions that do not need a screen.
 *
 * Transfer grouping, date presets, the stale-count parser and the multi-location
 * total. Each is something that would be tedious to assert through a component
 * and easy to get quietly wrong — a grouping that reorders a history, a
 * "today" that starts at the wrong midnight, a parser that renders NaN.
 */

import { ApiError } from '@/lib/api';

import { rangeStart, type MovementRange } from './movement-range';
import { parseInsufficientStock, parseStockCountConflict } from './stock-errors';
import { groupMovements, transferQuantity } from './transfer-grouping';
import type { Inventory, Movement } from './types';
import { totalUnits } from './variant-stock-card';

function movement(overrides: Partial<Movement> = {}): Movement {
  return {
    id: 'mv-1',
    type: 'PURCHASE',
    quantity: 10,
    location: 'SHOP',
    inventoryBefore: 0,
    inventoryAfter: 10,
    idempotencyKey: 'in-000001',
    performedBy: { id: 'user-1', name: 'Ada Lovelace' },
    createdAt: '2026-08-24T09:00:00.000Z',
    product: null,
    ...overrides,
  };
}

/** The two legs one transfer writes. Same key, different type. */
function transferLegs(key: string, quantity = 5): [Movement, Movement] {
  return [
    movement({
      id: `${key}-out`,
      type: 'TRANSFER_OUT',
      quantity,
      location: 'SHOP',
      counterpartLocation: 'GODOWN',
      inventoryBefore: 12,
      inventoryAfter: 12 - quantity,
      idempotencyKey: key,
    }),
    movement({
      id: `${key}-in`,
      type: 'TRANSFER_IN',
      quantity,
      location: 'GODOWN',
      counterpartLocation: 'SHOP',
      inventoryBefore: 36,
      inventoryAfter: 36 + quantity,
      idempotencyKey: key,
    }),
  ];
}

describe('groupMovements', () => {
  it('leaves ordinary movements alone', () => {
    const rows = [movement({ id: 'a' }), movement({ id: 'b', type: 'SALE' })];
    const entries = groupMovements(rows);

    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => entry.kind === 'single')).toBe(true);
  });

  it('collapses a transfer pair into one entry', () => {
    const [out, into] = transferLegs('xfer-1');
    const entries = groupMovements([out, into]);

    expect(entries).toHaveLength(1);
    const [entry] = entries;
    expect(entry?.kind).toBe('transfer');

    if (entry?.kind !== 'transfer') throw new Error('expected a transfer entry');
    // The legs are identified by TYPE, not by the order they arrived in.
    expect(entry.out.type).toBe('TRANSFER_OUT');
    expect(entry.into.type).toBe('TRANSFER_IN');
  });

  it('collapses the pair whichever leg comes first', () => {
    // A newest-first feed puts the IN leg first as often as not.
    const [out, into] = transferLegs('xfer-2');
    const entries = groupMovements([into, out]);

    expect(entries).toHaveLength(1);
    const [entry] = entries;
    if (entry?.kind !== 'transfer') throw new Error('expected a transfer entry');
    expect(entry.out.type).toBe('TRANSFER_OUT');
    expect(entry.into.type).toBe('TRANSFER_IN');
  });

  it('keeps the pair where the first leg was, so the feed stays in order', () => {
    /*
     * ORDER IS THE POINT. A history sorted newest-first that quietly reordered
     * itself to suit a grouping would be a worse lie than not grouping at all
     * — somebody reconciling reads these top to bottom.
     */
    const [out, into] = transferLegs('xfer-3');
    const before = movement({ id: 'before', type: 'SALE' });
    const between = movement({ id: 'between', type: 'PURCHASE' });
    const after = movement({ id: 'after', type: 'ADJUSTMENT' });

    const entries = groupMovements([before, out, between, into, after]);

    expect(entries).toHaveLength(4);
    expect(entries[0]?.kind).toBe('single');
    expect(entries[1]?.kind).toBe('transfer');
    expect(entries[2]?.kind).toBe('single');
    expect(entries[3]?.kind).toBe('single');

    const ids = entries.map((entry) =>
      entry.kind === 'single' ? entry.movement.id : 'transfer',
    );
    expect(ids).toEqual(['before', 'transfer', 'between', 'after']);
  });

  it('renders a lone leg rather than hiding it', () => {
    /*
     * A position-scoped history contains ONE leg of each transfer, because the
     * other belongs to the other position. Holding the row back until a partner
     * that will never arrive would put a hole in an audit trail.
     */
    const [out] = transferLegs('xfer-4');
    const entries = groupMovements([out]);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.kind).toBe('single');
  });

  it('does not pair legs from different transfers', () => {
    const [outA] = transferLegs('xfer-a');
    const [, intoB] = transferLegs('xfer-b');

    const entries = groupMovements([outA, intoB]);

    expect(entries).toHaveLength(2);
    expect(entries.every((entry) => entry.kind === 'single')).toBe(true);
  });

  it('gives each entry a key that is stable and unique', () => {
    const [outA, intoA] = transferLegs('xfer-x');
    const [outB, intoB] = transferLegs('xfer-y');
    const sale = movement({ id: 'sale', type: 'SALE' });

    const entries = groupMovements([outA, intoA, sale, outB, intoB]);
    const keys = entries.map((entry) => entry.key);

    expect(new Set(keys).size).toBe(keys.length);
    // Stable: the same input must produce the same keys, or FlatList remounts
    // every row on each render.
    expect(groupMovements([outA, intoA, sale, outB, intoB]).map((e) => e.key)).toEqual(keys);
  });

  it('reports the moved quantity once, not twice', () => {
    const [out, into] = transferLegs('xfer-5', 5);
    const [entry] = groupMovements([out, into]);

    if (entry?.kind !== 'transfer') throw new Error('expected a transfer entry');
    // Five units moved. Not ten, which is what two rows of "5" invite.
    expect(transferQuantity(entry)).toBe(5);
  });

  it('handles an empty feed', () => {
    expect(groupMovements([])).toEqual([]);
  });
});

describe('rangeStart', () => {
  // A Wednesday afternoon, in whatever zone the test machine runs in.
  const now = new Date(2026, 7, 26, 14, 30, 0);

  it('has no bound for "all time"', () => {
    expect(rangeStart('all', now)).toBeNull();
  });

  it('starts "today" at LOCAL midnight, not 24 hours ago', () => {
    /*
     * Somebody at a counter asking what moved today means since they opened
     * this morning. A rolling 24-hour window would include yesterday evening,
     * and a UTC boundary would drop the first hours of their day into
     * "yesterday" for most of the world.
     */
    const start = rangeStart('today', now);
    expect(start).not.toBeNull();

    const parsed = new Date(start ?? '');
    expect(parsed.getFullYear()).toBe(2026);
    expect(parsed.getMonth()).toBe(7);
    expect(parsed.getDate()).toBe(26);
    expect(parsed.getHours()).toBe(0);
    expect(parsed.getMinutes()).toBe(0);
  });

  it('counts back seven and thirty days for the other presets', () => {
    const week = new Date(rangeStart('week', now) ?? '');
    const month = new Date(rangeStart('month', now) ?? '');

    expect(Math.round((now.getTime() - week.getTime()) / 86_400_000)).toBe(7);
    expect(Math.round((now.getTime() - month.getTime()) / 86_400_000)).toBe(30);
  });

  it('always produces a bound the server will accept', () => {
    // ISO-8601 with a zone, which is what `@IsISO8601()` requires.
    for (const range of ['today', 'week', 'month'] as MovementRange[]) {
      const start = rangeStart(range, now);
      expect(start).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/);
    }
  });
});

describe('parseStockCountConflict', () => {
  function conflict(constraints: string[]): ApiError {
    return new ApiError('The stock changed while you were counting.', {
      code: 'INVENTORY_CONFLICT',
      status: 409,
      details: [{ field: 'physicalQuantity', constraints }],
    });
  }

  it('reads all three figures', () => {
    const parsed = parseStockCountConflict(
      conflict(['expected 24', 'current 20', 'counted 22', 'location SHOP']),
    );

    expect(parsed).toEqual({ expected: 24, current: 20, counted: 22, location: 'SHOP' });
  });

  it('accepts a conflict with no location rather than discarding it', () => {
    const parsed = parseStockCountConflict(conflict(['expected 24', 'current 20', 'counted 22']));
    expect(parsed?.location).toBeNull();
    expect(parsed?.current).toBe(20);
  });

  it('returns null rather than a panel full of NaN', () => {
    // A reshaped or truncated detail must fall back to the plain sentence.
    expect(parseStockCountConflict(conflict(['expected 24']))).toBeNull();
    expect(parseStockCountConflict(conflict(['expected x', 'current y', 'counted z']))).toBeNull();
    expect(parseStockCountConflict(conflict([]))).toBeNull();
  });

  it('ignores a conflict that is not about a count', () => {
    const other = new ApiError('Something else conflicted.', {
      code: 'INVENTORY_CONFLICT',
      status: 409,
    });
    expect(parseStockCountConflict(other)).toBeNull();
  });

  it('does not confuse itself with an insufficient-stock refusal', () => {
    const shortfall = new ApiError('Only 4 available.', {
      code: 'INSUFFICIENT_STOCK',
      status: 409,
      details: [{ field: 'quantity', constraints: ['requested 30', 'available 4'] }],
    });

    expect(parseStockCountConflict(shortfall)).toBeNull();
    expect(parseInsufficientStock(shortfall)).not.toBeNull();
  });
});

describe('totalUnits', () => {
  function position(location: 'SHOP' | 'GODOWN', quantity: number): Inventory {
    return {
      id: `inv-${location}`,
      location,
      quantity,
      product: null,
      updatedAt: '2026-08-24T09:00:00.000Z',
      stockState: quantity === 0 ? 'OUT_OF_STOCK' : 'NORMAL',
      reorderPoint: null,
      reorderTarget: null,
      isReorderEnabled: true,
      suggestedReplenishment: null,
    };
  }

  it('sums the authoritative positions', () => {
    expect(totalUnits([position('SHOP', 12), position('GODOWN', 36)])).toBe(48);
  });

  it('is zero for nothing', () => {
    expect(totalUnits([])).toBe(0);
  });

  it('counts an empty location as the zero it is', () => {
    expect(totalUnits([position('SHOP', 0), position('GODOWN', 5)])).toBe(5);
  });
});
