/**
 * The pure logic behind the purchasing screens.
 *
 * The state-machine predicates matter most here. Offering "Cancel" on a partly
 * delivered order, or "Receive" on a cancelled one, is a button that always
 * fails — and the one about cancelling a partial delivery would be asking
 * somebody to claim goods on a shelf never arrived.
 */

import { ApiError } from '@/lib/api';

import {
  canCancel,
  canEdit,
  canReceive,
  canSubmit,
  formatDate,
  formatDateTime,
  hasArrivals,
  PURCHASE_STATUS_LABEL,
  PURCHASE_STATUS_TONE,
  PURCHASE_STATUSES,
  receivedFraction,
  receivedSummary,
  variantLabel,
  variantSubLabel,
} from './purchase-status';
import {
  getPurchasingErrorMessage,
  isDefinitelyUnapplied,
  parseRemaining,
} from './purchasing-errors';
import {
  countActivePurchaseFilters,
  EMPTY_PURCHASE_FILTERS,
  EMPTY_SUPPLIER_FILTERS,
  purchaseOrderDetailSchema,
  purchaseOrderStatusSchema,
  receivingResultSchema,
  supplierSchema,
  type PurchaseOrderStatus,
} from './types';

/* -------------------------------------------------------------------------- */
/* State machine                                                              */
/* -------------------------------------------------------------------------- */

describe('status predicates', () => {
  it('permits editing a DRAFT and nothing else', () => {
    expect(canEdit('DRAFT')).toBe(true);
    for (const status of ['PENDING', 'PARTIAL', 'RECEIVED', 'CANCELLED'] as const) {
      expect(canEdit(status)).toBe(false);
    }
  });

  it('permits submitting a DRAFT and nothing else', () => {
    expect(canSubmit('DRAFT')).toBe(true);
    for (const status of ['PENDING', 'PARTIAL', 'RECEIVED', 'CANCELLED'] as const) {
      expect(canSubmit(status)).toBe(false);
    }
  });

  it('permits cancelling only before anything has arrived', () => {
    expect(canCancel('DRAFT')).toBe(true);
    expect(canCancel('PENDING')).toBe(true);
    // The important one: some of those goods are on a shelf and their movements
    // are in the ledger, so cancelling would claim they never came.
    expect(canCancel('PARTIAL')).toBe(false);
    expect(canCancel('RECEIVED')).toBe(false);
    expect(canCancel('CANCELLED')).toBe(false);
  });

  it('permits receiving only against a live, incomplete order', () => {
    expect(canReceive('PENDING')).toBe(true);
    expect(canReceive('PARTIAL')).toBe(true);
    // A delivery cannot arrive against an order nobody placed.
    expect(canReceive('DRAFT')).toBe(false);
    expect(canReceive('RECEIVED')).toBe(false);
    expect(canReceive('CANCELLED')).toBe(false);
  });

  it('never offers two mutually exclusive actions at once', () => {
    for (const status of PURCHASE_STATUSES) {
      // Editing and receiving must never both be available: one implies the
      // order is not yet committed, the other that it is.
      expect(canEdit(status) && canReceive(status)).toBe(false);
      expect(canSubmit(status) && canReceive(status)).toBe(false);
    }
  });

  it('reports arrivals only once something has come in', () => {
    expect(hasArrivals('PARTIAL')).toBe(true);
    expect(hasArrivals('RECEIVED')).toBe(true);
    expect(hasArrivals('DRAFT')).toBe(false);
    expect(hasArrivals('PENDING')).toBe(false);
    expect(hasArrivals('CANCELLED')).toBe(false);
  });

  it('has a label and a semantic tone for every status', () => {
    for (const status of PURCHASE_STATUSES) {
      expect(PURCHASE_STATUS_LABEL[status]).toBeTruthy();
      expect(PURCHASE_STATUS_TONE[status]).toBeTruthy();
    }
    // From the existing palette, never a new colour.
    expect(PURCHASE_STATUS_TONE.RECEIVED).toBe('success');
    expect(PURCHASE_STATUS_TONE.PARTIAL).toBe('warning');
    expect(PURCHASE_STATUS_TONE.CANCELLED).toBe('destructive');
  });
});

/* -------------------------------------------------------------------------- */
/* Progress                                                                   */
/* -------------------------------------------------------------------------- */

describe('receivedFraction', () => {
  it('reports progress between 0 and 1', () => {
    expect(receivedFraction(0, 100)).toBe(0);
    expect(receivedFraction(60, 100)).toBe(0.6);
    expect(receivedFraction(100, 100)).toBe(1);
  });

  it('never divides by zero or exceeds 1', () => {
    // A zero-quantity order should not render a NaN-width bar.
    expect(receivedFraction(0, 0)).toBe(0);
    expect(receivedFraction(5, 0)).toBe(0);
    // Over-receiving is impossible server-side, but a clamp here means a bug
    // there cannot produce a bar wider than its track.
    expect(receivedFraction(150, 100)).toBe(1);
    expect(receivedFraction(-5, 100)).toBe(0);
  });
});

describe('receivedSummary', () => {
  it('reads as a sentence', () => {
    expect(receivedSummary(60, 100)).toBe('60 of 100 received');
  });
});

/* -------------------------------------------------------------------------- */
/* Labels                                                                     */
/* -------------------------------------------------------------------------- */

describe('variantLabel', () => {
  const variant = {
    articleNo: 'AIR-1024',
    articleName: 'Nike Air Max 90',
    sku: 'AIR-1024-9-BLACK',
    sizeType: 'BIG' as const,
    size: '9',
    color: 'Black',
  };

  it('combines the name with its attributes', () => {
    expect(variantLabel(variant)).toBe('Nike Air Max 90 · 9 · Black · BIG');
    expect(variantSubLabel(variant)).toBe('AIR-1024 · AIR-1024-9-BLACK');
  });

  it('omits attributes that are absent', () => {
    expect(variantLabel({ ...variant, size: undefined, color: undefined })).toBe(
      'Nike Air Max 90',
    );
  });

  it('never renders empty for a line whose variant is gone', () => {
    // The line is still a real commercial fact; dropping it because its label is
    // missing would put a hole in the order.
    expect(variantLabel(null)).toBe('Unknown item');
    expect(variantSubLabel(null)).toBe('');
  });

  it('falls back to the SKU when the product name is empty', () => {
    expect(
      variantLabel({ ...variant, articleName: '', size: undefined, color: undefined }),
    ).toBe('AIR-1024-9-BLACK');
  });
});

describe('date formatting', () => {
  it('returns the raw value rather than "Invalid Date"', () => {
    expect(formatDate('not-a-date')).toBe('not-a-date');
    expect(formatDateTime('not-a-date')).toBe('not-a-date');
  });

  it('renders an empty string for an absent date', () => {
    expect(formatDate(undefined)).toBe('');
    expect(formatDate('')).toBe('');
  });

  it('formats a real date into something short', () => {
    const formatted = formatDate('2026-08-24T09:30:00.000Z');
    expect(formatted).not.toBe('2026-08-24T09:30:00.000Z');
    expect(formatted.length).toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------------------- */
/* Errors                                                                     */
/* -------------------------------------------------------------------------- */

function exceedsError(constraints: string[]): ApiError {
  return new ApiError('Only 40 units remain to be received on this line.', {
    code: 'RECEIVING_EXCEEDS_ORDERED',
    status: 409,
    details: [{ field: 'quantity', constraints }],
  });
}

describe('parseRemaining', () => {
  it('reads the figures the server sent', () => {
    const parsed = parseRemaining(
      exceedsError([
        'requested 50',
        'remaining 40',
        'ordered 100',
        'received 60',
        'purchaseOrderItem abc123',
      ]),
    );
    expect(parsed).toEqual({
      requested: 50,
      remaining: 40,
      ordered: 100,
      received: 60,
      purchaseOrderItem: 'abc123',
    });
  });

  it('returns null rather than a half-parsed result', () => {
    // "Only NaN remain" would be worse than the vague sentence it replaced.
    expect(parseRemaining(exceedsError(['remaining 40']))).toBeNull();
    expect(parseRemaining(exceedsError(['requested x', 'remaining 40']))).toBeNull();
    expect(
      parseRemaining(new ApiError('nope', { code: 'RECEIVING_EXCEEDS_ORDERED', status: 409 })),
    ).toBeNull();
  });

  it('returns null for any other code', () => {
    expect(parseRemaining(new ApiError('x', { code: 'CONFLICT', status: 409 }))).toBeNull();
  });
});

describe('getPurchasingErrorMessage', () => {
  it('says what actually remains rather than that something went wrong', () => {
    expect(
      getPurchasingErrorMessage(exceedsError(['requested 50', 'remaining 40'])),
    ).toBe('Only 40 units remain to be received. You entered 50.');
  });

  it('agrees the verb with the count', () => {
    expect(getPurchasingErrorMessage(exceedsError(['requested 5', 'remaining 1']))).toBe(
      'Only 1 unit remains to be received. You entered 5.',
    );
    expect(getPurchasingErrorMessage(exceedsError(['requested 9', 'remaining 4']))).toBe(
      'Only 4 units remain to be received. You entered 9.',
    );
  });

  it('reads naturally when the line is already full', () => {
    expect(getPurchasingErrorMessage(exceedsError(['requested 3', 'remaining 0']))).toBe(
      'Nothing remains to be received on that line.',
    );
  });

  it('prefers the server’s own wording for a status refusal', () => {
    // The server names the CURRENT state, which is what tells somebody whether
    // they are too early or too late.
    const error = new ApiError(
      'Goods cannot be received against a purchase order that is cancelled.',
      { code: 'RECEIVING_NOT_ALLOWED', status: 409 },
    );
    expect(getPurchasingErrorMessage(error)).toBe(
      'Goods cannot be received against a purchase order that is cancelled.',
    );
  });

  it('falls back to the shared mapping for every other code', () => {
    expect(
      getPurchasingErrorMessage(new ApiError('x', { code: 'SUPPLIER_INACTIVE', status: 409 })),
    ).toContain('inactive');
    expect(getPurchasingErrorMessage(new ApiError('x', { code: 'NETWORK_ERROR' }))).toBe(
      'No connection. Check your internet and try again.',
    );
    expect(
      getPurchasingErrorMessage(
        new ApiError('x', { code: 'TRANSACTION_UNAVAILABLE', status: 503 }),
      ),
    ).toContain('Nothing was changed');
  });

  it('never returns an empty string, whatever it is handed', () => {
    for (const error of [new Error('boom'), 'a string', null, undefined, { weird: true }]) {
      expect(getPurchasingErrorMessage(error).length).toBeGreaterThan(0);
    }
  });
});

describe('isDefinitelyUnapplied', () => {
  it('is true for refusals decided before or inside a rolled-back transaction', () => {
    for (const code of [
      'RECEIVING_EXCEEDS_ORDERED',
      'RECEIVING_NOT_ALLOWED',
      'PURCHASE_ORDER_INVALID_STATUS',
      'PURCHASE_ITEM_NOT_FOUND',
      'VARIANT_INACTIVE',
      'TRANSACTION_UNAVAILABLE',
      'VALIDATION_ERROR',
    ] as const) {
      expect(isDefinitelyUnapplied(new ApiError('x', { code }))).toBe(true);
    }
  });

  it('is false where the request may or may not have reached the server', () => {
    // Retrying is still safe, but for a different reason — the idempotency key,
    // not a guarantee about the write.
    expect(isDefinitelyUnapplied(new ApiError('x', { code: 'NETWORK_ERROR' }))).toBe(false);
    expect(isDefinitelyUnapplied(new ApiError('x', { code: 'TIMEOUT' }))).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* Filters                                                                    */
/* -------------------------------------------------------------------------- */

describe('countActivePurchaseFilters', () => {
  it('is zero for the empty filters', () => {
    expect(countActivePurchaseFilters(EMPTY_PURCHASE_FILTERS)).toBe(0);
  });

  it('ignores search and sort, which have their own affordances', () => {
    expect(
      countActivePurchaseFilters({
        ...EMPTY_PURCHASE_FILTERS,
        search: 'nike',
        sort: 'order_date_asc',
      }),
    ).toBe(0);
  });

  it('counts each applied filter once', () => {
    expect(
      countActivePurchaseFilters({
        ...EMPTY_PURCHASE_FILTERS,
        status: 'PENDING',
        supplierId: 's1',
      }),
    ).toBe(2);
  });
});

describe('EMPTY_SUPPLIER_FILTERS', () => {
  it('defaults to every status, sorted by name', () => {
    expect(EMPTY_SUPPLIER_FILTERS.isActive).toBeNull();
    expect(EMPTY_SUPPLIER_FILTERS.sort).toBe('name_asc');
  });
});

/* -------------------------------------------------------------------------- */
/* Wire parsing                                                               */
/* -------------------------------------------------------------------------- */

const VARIANT = {
  variantId: 'v1',
  productId: 'p1',
  articleNo: 'AIR-1024',
  articleName: 'Nike Air Max 90',
  sku: 'AIR-1024-9',
  sizeType: 'BIG',
};

const ORDER = {
  id: 'po1',
  purchaseOrderNumber: 'PO-2026-000001',
  supplier: { id: 's1', name: 'ABC Footwear', isActive: true },
  status: 'PENDING' as PurchaseOrderStatus,
  orderDate: '2026-08-24T00:00:00.000Z',
  itemCount: 1,
  totalOrderedQuantity: 100,
  totalReceivedQuantity: 0,
  totalReturnedQuantity: 0,
  subtotalPaise: 32_000_000,
  createdAt: '2026-08-24T00:00:00.000Z',
  updatedAt: '2026-08-24T00:00:00.000Z',
  items: [
    {
      id: 'line1',
      variant: VARIANT,
      orderedQuantity: 100,
      receivedQuantity: 0,
      remainingQuantity: 100,
      returnedQuantity: 0,
      returnableQuantity: 0,
      unitPurchasePricePaise: 320000,
      lineTotalPaise: 32_000_000,
    },
  ],
};

describe('wire schemas', () => {
  it('rejects a status the app has never heard of', () => {
    // Loudly, rather than rendering a blank chip beside actions somebody is
    // about to take.
    expect(() => purchaseOrderStatusSchema.parse('SHIPPED')).toThrow();
    expect(() => purchaseOrderStatusSchema.parse('DRAFT')).not.toThrow();
  });

  it('accepts an order line with a null variant', () => {
    // The variant behind a historical line can legitimately be gone.
    expect(() =>
      purchaseOrderDetailSchema.parse({
        ...ORDER,
        items: [{ ...ORDER.items[0], variant: null }],
      }),
    ).not.toThrow();
  });

  it('accepts a supplier with no optional fields', () => {
    expect(() =>
      supplierSchema.parse({
        id: 's1',
        name: 'Minimal Supply',
        contacts: [],
        isActive: true,
        createdAt: '2026-08-24T00:00:00.000Z',
        updatedAt: '2026-08-24T00:00:00.000Z',
      }),
    ).not.toThrow();
  });

  it('requires the replayed flag on a receiving result', () => {
    // Losing it would make a replay indistinguishable from a fresh delivery,
    // which is exactly what the flag exists to prevent.
    const base = {
      receipt: {
        id: 'r1',
        purchaseOrder: 'po1',
        purchaseOrderNumber: 'PO-2026-000001',
        location: 'GODOWN',
        lines: [],
        receivedBy: { id: 'u1', name: 'Asha' },
        receivedAt: '2026-08-24T09:00:00.000Z',
        idempotencyKey: 'k1',
        totalQuantity: 0,
        totalValuePaise: 0,
        createdAt: '2026-08-24T09:00:00.000Z',
      },
      order: ORDER,
      inventory: [],
      movementIds: [],
    };

    expect(() => receivingResultSchema.parse(base)).toThrow();
    expect(() => receivingResultSchema.parse({ ...base, replayed: false })).not.toThrow();
  });

  it('rejects a negative ordered quantity', () => {
    expect(() =>
      purchaseOrderDetailSchema.parse({
        ...ORDER,
        items: [{ ...ORDER.items[0], orderedQuantity: -1 }],
      }),
    ).toThrow();
  });
});
