/**
 * The pure logic behind the inventory screens.
 *
 * These are the tests that matter most in this feature. A movement rendered
 * with the wrong sign tells somebody stock went up when it went down, and an
 * idempotency key that changes between attempts turns a retry into a second
 * stock movement — neither is a visual glitch.
 */

import { createIdempotencyKey, IDEMPOTENCY_KEY_PATTERN } from './idempotency';
import {
  formatDelta,
  formatMovementTime,
  movementDelta,
  movementDirection,
  movementLocationLabel,
  movementTone,
  productLabel,
  productSubLabel,
} from './movement-display';
import {
  isOperationKind,
  locationsWithStock,
  OPERATION_CONFIG,
  OPERATION_KINDS,
  predictQuantity,
} from './operation-config';
import { getStockErrorMessage, isDefinitelyUnapplied, parseInsufficientStock } from './stock-errors';
import {
  countActiveInventoryFilters,
  countActiveMovementFilters,
  EMPTY_INVENTORY_FILTERS,
  EMPTY_MOVEMENT_FILTERS,
  inventorySchema,
  movementSchema,
  stockMutationResultSchema,
  type Movement,
} from './types';
import { ApiError } from '@/lib/api';

/* -------------------------------------------------------------------------- */
/* Sign convention                                                            */
/* -------------------------------------------------------------------------- */

describe('movementDelta', () => {
  it.each([
    ['PURCHASE', 12, 12],
    ['TRANSFER_IN', 5, 5],
    ['SALES_RETURN', 3, 3],
  ] as const)('treats %s as an increase of %i', (type, quantity, expected) => {
    expect(movementDelta({ type, quantity })).toBe(expected);
  });

  it.each([
    ['SALE', 7, -7],
    ['TRANSFER_OUT', 10, -10],
    ['PURCHASE_RETURN', 3, -3],
  ] as const)('treats %s as a decrease of %i', (type, quantity, expected) => {
    expect(movementDelta({ type, quantity })).toBe(expected);
  });

  it('passes an ADJUSTMENT through with the sign the server gave it', () => {
    // The one type whose direction is not implied by the type itself.
    expect(movementDelta({ type: 'ADJUSTMENT', quantity: -8 })).toBe(-8);
    expect(movementDelta({ type: 'ADJUSTMENT', quantity: 4 })).toBe(4);
    expect(movementDelta({ type: 'ADJUSTMENT', quantity: 0 })).toBe(0);
  });

  it('ignores a stray sign on a type that carries its own direction', () => {
    // Defensive: the server sends these positive. If one ever arrived negative,
    // flipping the row to "stock went up" would be worse than ignoring it.
    expect(movementDelta({ type: 'SALE', quantity: -7 })).toBe(-7);
    expect(movementDelta({ type: 'PURCHASE', quantity: -12 })).toBe(12);
  });
});

describe('movementDirection and movementTone', () => {
  it('reports direction from the delta, not the type', () => {
    expect(movementDirection({ type: 'ADJUSTMENT', quantity: -3 })).toBe('out');
    expect(movementDirection({ type: 'ADJUSTMENT', quantity: 3 })).toBe('in');
    expect(movementDirection({ type: 'PURCHASE', quantity: 1 })).toBe('in');
    expect(movementDirection({ type: 'TRANSFER_OUT', quantity: 1 })).toBe('out');
  });

  it('gives a zero-delta adjustment its own direction rather than borrowing one', () => {
    // "Counted, and it matched" is recorded on purpose, so it must not render
    // as an increase.
    expect(movementDirection({ type: 'ADJUSTMENT', quantity: 0 })).toBe('none');
    expect(movementTone({ type: 'ADJUSTMENT', quantity: 0 })).toBe('neutral');
  });

  it('colours an adjustment that removes stock like any other decrease', () => {
    expect(movementTone({ type: 'ADJUSTMENT', quantity: -5 })).toBe('destructive');
    expect(movementTone({ type: 'SALE', quantity: 5 })).toBe('destructive');
    expect(movementTone({ type: 'SALES_RETURN', quantity: 5 })).toBe('success');
  });
});

describe('formatDelta', () => {
  it('always shows an explicit sign for a nonzero delta', () => {
    expect(formatDelta({ type: 'PURCHASE', quantity: 20 })).toBe('+20');
    expect(formatDelta({ type: 'SALE', quantity: 7 })).toBe('-7');
    expect(formatDelta({ type: 'ADJUSTMENT', quantity: -3 })).toBe('-3');
    expect(formatDelta({ type: 'ADJUSTMENT', quantity: 3 })).toBe('+3');
  });

  it('renders a zero delta without a sign', () => {
    expect(formatDelta({ type: 'ADJUSTMENT', quantity: 0 })).toBe('0');
  });
});

describe('movementLocationLabel', () => {
  it('names one location when there is no counterpart', () => {
    expect(movementLocationLabel({ type: 'PURCHASE', location: 'SHOP' })).toBe('Shop');
  });

  it('reads a transfer in the direction the stock actually moved', () => {
    // Both legs describe the same physical move, so both must read the same way
    // round. Without the counterpart they would be indistinguishable.
    expect(
      movementLocationLabel({
        type: 'TRANSFER_OUT',
        location: 'GODOWN',
        counterpartLocation: 'SHOP',
      }),
    ).toBe('Godown → Shop');

    expect(
      movementLocationLabel({
        type: 'TRANSFER_IN',
        location: 'SHOP',
        counterpartLocation: 'GODOWN',
      }),
    ).toBe('Godown → Shop');
  });
});

describe('productLabel', () => {
  const product = {
    productId: 'p1',
    articleNo: 'AIR-1024',
    articleName: 'Nike Air Max 90',
    variantId: 'v1',
    sku: 'AIR-1024-9-BLACK',
    sizeType: 'BIG' as const,
    size: '9',
    color: 'Black',
  };

  it('combines the name with its attributes', () => {
    expect(productLabel(product)).toBe('Nike Air Max 90 · 9 · Black · BIG');
    expect(productSubLabel(product)).toBe('AIR-1024 · AIR-1024-9-BLACK');
  });

  it('omits attributes that are absent', () => {
    expect(productLabel({ ...product, size: undefined, color: undefined })).toBe('Nike Air Max 90');
  });

  it('never renders empty for a movement whose variant is gone', () => {
    // The movement is still a real historical fact. Dropping it from the feed
    // because its label is missing would put a hole in the audit trail.
    expect(productLabel(null)).toBe('Unknown item');
    expect(productSubLabel(null)).toBe('');
  });

  it('falls back to the SKU when the product name is empty', () => {
    expect(productLabel({ ...product, articleName: '', size: undefined, color: undefined })).toBe(
      'AIR-1024-9-BLACK',
    );
  });
});

describe('formatMovementTime', () => {
  it('returns the raw value rather than "Invalid Date" for unparseable input', () => {
    expect(formatMovementTime('not-a-date')).toBe('not-a-date');
  });

  it('formats a real timestamp into something short', () => {
    const formatted = formatMovementTime('2026-08-24T09:30:00.000Z');
    expect(formatted).not.toBe('2026-08-24T09:30:00.000Z');
    expect(formatted.length).toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------------------- */
/* Idempotency                                                                */
/* -------------------------------------------------------------------------- */

describe('createIdempotencyKey', () => {
  it('produces a key the server will accept', () => {
    for (const kind of OPERATION_KINDS) {
      const key = createIdempotencyKey(kind);
      expect(key).toMatch(IDEMPOTENCY_KEY_PATTERN);
      expect(key.length).toBeGreaterThanOrEqual(8);
      expect(key.length).toBeLessThanOrEqual(128);
    }
  });

  it('names the operation, so a support conversation can identify it', () => {
    expect(createIdempotencyKey('stock-out').startsWith('stock-out-')).toBe(true);
  });

  it('does not repeat itself across many calls in the same millisecond', () => {
    // Two taps in one millisecond are entirely possible on a fast device. A key
    // that were only a clock reading would collide, and the second legitimate
    // operation would be refused as a fingerprint mismatch.
    const keys = new Set(Array.from({ length: 500 }, () => createIdempotencyKey('stock-in')));
    expect(keys.size).toBe(500);
  });

  it('strips characters the server pattern would reject', () => {
    expect(createIdempotencyKey('stock in/out!')).toMatch(IDEMPOTENCY_KEY_PATTERN);
  });
});

/* -------------------------------------------------------------------------- */
/* Operations                                                                 */
/* -------------------------------------------------------------------------- */

describe('predictQuantity', () => {
  it('adds for an increase and subtracts for a decrease', () => {
    expect(predictQuantity('increase', 20, 10)).toBe(30);
    expect(predictQuantity('decrease', 30, 7)).toBe(23);
    expect(predictQuantity('move', 23, 10)).toBe(13);
  });

  it('REPLACES for an adjustment, because the input is a count and not a delta', () => {
    // The distinction the whole adjustment flow rests on: "the shelf holds 12"
    // is not "subtract 12".
    expect(predictQuantity('set', 23, 12)).toBe(12);
    expect(predictQuantity('set', 5, 0)).toBe(0);
  });

  it('can predict a negative, so the form can warn before submitting', () => {
    expect(predictQuantity('decrease', 5, 30)).toBe(-25);
  });
});

describe('OPERATION_CONFIG', () => {
  it('requires a reason for an adjustment and for nothing else', () => {
    // An adjustment overwrites the recorded quantity with a person's word, and
    // an audit that cannot ask why is not an audit.
    expect(OPERATION_CONFIG.adjustment.reasonRequired).toBe(true);
    for (const kind of OPERATION_KINDS.filter((k) => k !== 'adjustment')) {
      expect(OPERATION_CONFIG[kind].reasonRequired).toBe(false);
    }
  });

  it('maps every operation to the permission the server will check', () => {
    expect(OPERATION_CONFIG['stock-in'].permission).toBe('inventory:stock_in');
    expect(OPERATION_CONFIG['stock-out'].permission).toBe('inventory:stock_out');
    expect(OPERATION_CONFIG.transfer.permission).toBe('inventory:transfer');
    expect(OPERATION_CONFIG.adjustment.permission).toBe('inventory:adjust');
    expect(OPERATION_CONFIG.return.permission).toBe('inventory:return');
  });

  it('has an entry for every kind, so no route can produce an undefined config', () => {
    for (const kind of OPERATION_KINDS) {
      expect(OPERATION_CONFIG[kind]).toBeDefined();
      expect(OPERATION_CONFIG[kind].kind).toBe(kind);
    }
  });
});

describe('isOperationKind', () => {
  it('accepts only the closed set', () => {
    expect(isOperationKind('stock-in')).toBe(true);
    expect(isOperationKind('adjustment')).toBe(true);
    // A hand-typed deep link must not produce a screen with no config.
    expect(isOperationKind('delete-everything')).toBe(false);
    expect(isOperationKind('')).toBe(false);
    expect(isOperationKind('STOCK-IN')).toBe(false);
  });
});

describe('locationsWithStock', () => {
  it('excludes a location holding nothing', () => {
    expect(
      locationsWithStock([
        { location: 'SHOP', quantity: 0 },
        { location: 'GODOWN', quantity: 12 },
      ]),
    ).toEqual(['GODOWN']);
  });
});

/* -------------------------------------------------------------------------- */
/* Errors                                                                     */
/* -------------------------------------------------------------------------- */

function insufficientStockError(constraints: string[]): ApiError {
  return new ApiError('Only 4 available at Shop.', {
    code: 'INSUFFICIENT_STOCK',
    status: 409,
    details: [{ field: 'quantity', constraints }],
  });
}

describe('parseInsufficientStock', () => {
  it('reads the figures the server sent', () => {
    const parsed = parseInsufficientStock(
      insufficientStockError(['requested 30', 'available 4', 'location SHOP']),
    );
    expect(parsed).toEqual({ requested: 30, available: 4, location: 'SHOP', line: null });
  });

  it('reads which line of a multi-item transfer was short', () => {
    const parsed = parseInsufficientStock(
      insufficientStockError([
        'requested 5',
        'available 2',
        'location GODOWN',
        'line 1',
        'variant 68af1a2b3c4d5e6f70819101',
      ]),
    );
    expect(parsed).toEqual({ requested: 5, available: 2, location: 'GODOWN', line: 1 });
  });

  it('returns null rather than a half-parsed result', () => {
    // "Only NaN available" would be worse than the vague sentence it replaced.
    expect(parseInsufficientStock(insufficientStockError(['available 4']))).toBeNull();
    expect(parseInsufficientStock(insufficientStockError(['requested x', 'available 4']))).toBeNull();
    expect(
      parseInsufficientStock(
        new ApiError('nope', { code: 'INSUFFICIENT_STOCK', status: 409 }),
      ),
    ).toBeNull();
  });

  it('ignores an unrecognised location instead of trusting it', () => {
    const parsed = parseInsufficientStock(
      insufficientStockError(['requested 30', 'available 4', 'location WAREHOUSE']),
    );
    expect(parsed).toEqual({ requested: 30, available: 4, location: null, line: null });
  });

  it('returns null for any other code', () => {
    expect(
      parseInsufficientStock(new ApiError('x', { code: 'CONFLICT', status: 409 })),
    ).toBeNull();
  });
});

describe('getStockErrorMessage', () => {
  it('says what is actually available rather than that something went wrong', () => {
    expect(
      getStockErrorMessage(
        insufficientStockError(['requested 30', 'available 4', 'location SHOP']),
      ),
    ).toBe('Only 4 units available at Shop. You asked for 30.');
  });

  it('uses the singular for one unit', () => {
    expect(
      getStockErrorMessage(
        insufficientStockError(['requested 5', 'available 1', 'location GODOWN']),
      ),
    ).toBe('Only 1 unit available at Godown. You asked for 5.');
  });

  it('reads naturally when there is none at all', () => {
    expect(
      getStockErrorMessage(
        insufficientStockError(['requested 3', 'available 0', 'location SHOP']),
      ),
    ).toBe('There is no stock at Shop. You asked for 3.');
  });

  it('falls back to the shared mapping for every other code', () => {
    expect(
      getStockErrorMessage(new ApiError('x', { code: 'TRANSACTION_UNAVAILABLE', status: 503 })),
    ).toContain('Nothing was changed');

    expect(getStockErrorMessage(new ApiError('x', { code: 'NETWORK_ERROR' }))).toBe(
      'No connection. Check your internet and try again.',
    );
  });

  it('never returns an empty string, whatever it is handed', () => {
    // A blank error box is indistinguishable from a broken screen.
    for (const error of [new Error('boom'), 'a string', null, undefined, { weird: true }]) {
      expect(getStockErrorMessage(error).length).toBeGreaterThan(0);
    }
  });
});

describe('isDefinitelyUnapplied', () => {
  it('is true for refusals decided before or inside a rolled-back transaction', () => {
    for (const code of [
      'INSUFFICIENT_STOCK',
      'TRANSACTION_UNAVAILABLE',
      'VARIANT_INACTIVE',
      'SAME_LOCATION_TRANSFER',
      'INVENTORY_CONFLICT',
      'VALIDATION_ERROR',
    ] as const) {
      expect(isDefinitelyUnapplied(new ApiError('x', { code }))).toBe(true);
    }
  });

  it('is false where the request may or may not have reached the server', () => {
    // The honest answer for a network failure. Retrying is still safe, but for
    // a different reason — the idempotency key, not a guarantee about the write.
    expect(isDefinitelyUnapplied(new ApiError('x', { code: 'NETWORK_ERROR' }))).toBe(false);
    expect(isDefinitelyUnapplied(new ApiError('x', { code: 'TIMEOUT' }))).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

describe('countActiveInventoryFilters', () => {
  it('is zero for the empty filters', () => {
    expect(countActiveInventoryFilters(EMPTY_INVENTORY_FILTERS)).toBe(0);
  });

  it('ignores search and sort, which have their own affordances', () => {
    expect(
      countActiveInventoryFilters({
        ...EMPTY_INVENTORY_FILTERS,
        search: 'nike',
        sort: 'quantity_asc',
      }),
    ).toBe(0);
  });

  it('counts location, because "Shop only" is a narrowing people forget', () => {
    expect(countActiveInventoryFilters({ ...EMPTY_INVENTORY_FILTERS, location: 'SHOP' })).toBe(1);
    expect(
      countActiveInventoryFilters({
        ...EMPTY_INVENTORY_FILTERS,
        location: 'SHOP',
        stockState: 'out',
        brandId: 'b1',
        sizeType: 'SMALL',
      }),
    ).toBe(4);
  });
});

describe('countActiveMovementFilters', () => {
  it('counts each applied filter once', () => {
    expect(countActiveMovementFilters(EMPTY_MOVEMENT_FILTERS)).toBe(0);
    expect(
      countActiveMovementFilters({
        ...EMPTY_MOVEMENT_FILTERS,
        type: 'SALE',
        location: 'GODOWN',
      }),
    ).toBe(2);
  });
});

/* -------------------------------------------------------------------------- */
/* Wire parsing                                                               */
/* -------------------------------------------------------------------------- */

const validMovement: Movement = {
  id: 'm1',
  type: 'PURCHASE',
  quantity: 20,
  location: 'SHOP',
  inventoryBefore: 0,
  inventoryAfter: 20,
  idempotencyKey: 'stock-in-abc12345',
  performedBy: { id: 'u1', name: 'Asha' },
  createdAt: '2026-08-24T09:30:00.000Z',
  product: null,
};

describe('wire schemas', () => {
  it('accepts a movement with a null product', () => {
    // The variant behind a historical movement can legitimately be gone.
    expect(() => movementSchema.parse(validMovement)).not.toThrow();
  });

  it('rejects a location the app has never heard of', () => {
    // Loudly, rather than rendering a blank chip beside a quantity somebody is
    // about to act on.
    expect(() =>
      inventorySchema.parse({
        id: 'i1',
        location: 'WAREHOUSE',
        quantity: 5,
        product: null,
        updatedAt: '2026-08-24T09:30:00.000Z',
      }),
    ).toThrow();
  });

  it('rejects a negative quantity on a position', () => {
    expect(() =>
      inventorySchema.parse({
        id: 'i1',
        location: 'SHOP',
        quantity: -5,
        product: null,
        updatedAt: '2026-08-24T09:30:00.000Z',
      }),
    ).toThrow();
  });

  it('allows a negative quantity on a movement, because an adjustment can be', () => {
    expect(() =>
      movementSchema.parse({ ...validMovement, type: 'ADJUSTMENT', quantity: -8 }),
    ).not.toThrow();
  });

  it('requires the replayed flag on a mutation result', () => {
    // Losing it would make a replay indistinguishable from a fresh operation,
    // which is exactly the thing the flag exists to prevent.
    expect(() =>
      stockMutationResultSchema.parse({ inventory: [], movements: [validMovement] }),
    ).toThrow();

    expect(() =>
      stockMutationResultSchema.parse({
        inventory: [],
        movements: [validMovement],
        replayed: true,
      }),
    ).not.toThrow();
  });
});
