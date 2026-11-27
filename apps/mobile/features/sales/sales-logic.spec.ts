/**
 * The pure logic of the sales feature: the state machine, the wire schemas and
 * the error mapping.
 *
 * No React and no network. Everything here is a function of its inputs, which is
 * exactly why it is worth testing at this level — the screens then only have to
 * prove they call it.
 */

import { ApiError } from '@/lib/api';

import {
  canCancel,
  canConfirm,
  canEdit,
  canFulfil,
  canReturn,
  customerLabel,
  formatDate,
  formatDateTime,
  isTerminal,
  SALE_STATUS_ICON,
  SALE_STATUS_LABEL,
  SALE_STATUS_TONE,
  SALE_STATUSES,
  variantLabel,
  variantSubLabel,
} from './sale-status';
import { canRetryWithSameKey, getSalesErrorMessage, isDefinitelyUnapplied } from './sales-errors';
import { customerFormSchema, saleLineFormSchema } from './schemas';
import {
  countActiveSaleFilters,
  customerSchema,
  EMPTY_SALE_FILTERS,
  saleDetailSchema,
  saleListItemSchema,
  saleStatusSchema,
  saleStockResultSchema,
  type SaleStatus,
} from './types';

/* ========================================================================= */
/* The state machine                                                         */
/* ========================================================================= */

describe('sale status', () => {
  it('covers every status with a label, a tone and an icon', () => {
    // An unlabelled status renders as a blank chip beside actions somebody is
    // about to take, which is worse than a wrong label.
    for (const status of SALE_STATUSES) {
      expect(SALE_STATUS_LABEL[status]).toBeTruthy();
      expect(SALE_STATUS_TONE[status]).toBeTruthy();
      expect(SALE_STATUS_ICON[status]).toBeTruthy();
    }
    expect(SALE_STATUSES).toHaveLength(5);
  });

  it('allows editing a draft and nothing else', () => {
    expect(canEdit('DRAFT')).toBe(true);
    for (const status of ['CONFIRMED', 'FULFILLED', 'CANCELLED', 'RETURNED'] as SaleStatus[]) {
      expect(canEdit(status)).toBe(false);
    }
  });

  it('allows confirming a draft and nothing else', () => {
    expect(canConfirm('DRAFT')).toBe(true);
    for (const status of ['CONFIRMED', 'FULFILLED', 'CANCELLED', 'RETURNED'] as SaleStatus[]) {
      expect(canConfirm(status)).toBe(false);
    }
  });

  it('allows cancelling only before the goods have gone', () => {
    expect(canCancel('DRAFT')).toBe(true);
    expect(canCancel('CONFIRMED')).toBe(true);
    // NOT from FULFILLED: those goods left, and their SALE movement is in the
    // ledger. Taking them back is a return, not a cancellation.
    expect(canCancel('FULFILLED')).toBe(false);
    expect(canCancel('CANCELLED')).toBe(false);
    expect(canCancel('RETURNED')).toBe(false);
  });

  it('allows fulfilling only a confirmed sale', () => {
    expect(canFulfil('CONFIRMED')).toBe(true);
    for (const status of ['DRAFT', 'FULFILLED', 'CANCELLED', 'RETURNED'] as SaleStatus[]) {
      expect(canFulfil(status)).toBe(false);
    }
  });

  it('allows returning only a fulfilled sale', () => {
    // Goods can only come back if they went out.
    expect(canReturn('FULFILLED')).toBe(true);
    for (const status of ['DRAFT', 'CONFIRMED', 'CANCELLED', 'RETURNED'] as SaleStatus[]) {
      expect(canReturn(status)).toBe(false);
    }
  });

  it('treats cancelled and returned as terminal', () => {
    expect(isTerminal('CANCELLED')).toBe(true);
    expect(isTerminal('RETURNED')).toBe(true);
    expect(isTerminal('DRAFT')).toBe(false);
    expect(isTerminal('CONFIRMED')).toBe(false);
    expect(isTerminal('FULFILLED')).toBe(false);
  });

  it('offers no action at all in a terminal state', () => {
    for (const status of ['CANCELLED', 'RETURNED'] as SaleStatus[]) {
      expect(
        [canEdit, canConfirm, canCancel, canFulfil, canReturn].some((can) => can(status)),
      ).toBe(false);
    }
  });
});

/* ========================================================================= */
/* Labels                                                                    */
/* ========================================================================= */

describe('labels', () => {
  it('names a walk-in rather than leaving the customer blank', () => {
    expect(customerLabel(null)).toBe('Walk-in customer');
    expect(customerLabel({ name: 'Priya Sharma' })).toBe('Priya Sharma');
  });

  it('describes a variant by its attributes, falling back to the SKU', () => {
    expect(
      variantLabel({ articleName: 'Nike Air Max', sku: 'AIR-9-BLK', size: '9', color: 'Black' }),
    ).toBe('Nike Air Max · 9 · Black');
    expect(variantLabel({ articleName: 'Nike Air Max', sku: 'AIR-9-BLK' })).toBe('Nike Air Max');
    expect(variantLabel({ articleName: '', sku: 'AIR-9-BLK' })).toBe('AIR-9-BLK');
  });

  it('never renders a sold line as empty when its variant is gone', () => {
    // A sold line is a real commercial fact. Losing its label must not lose it.
    expect(variantLabel(null)).toBe('Unknown item');
    expect(variantSubLabel(null)).toBe('');
  });

  it('joins the article number and SKU, skipping whichever is missing', () => {
    expect(variantSubLabel({ articleNo: 'AIR-1024', sku: 'AIR-9-BLK' })).toBe(
      'AIR-1024 · AIR-9-BLK',
    );
    expect(variantSubLabel({ articleNo: '', sku: 'AIR-9-BLK' })).toBe('AIR-9-BLK');
  });

  it('returns an unparseable date unchanged rather than rendering Invalid Date', () => {
    expect(formatDate('not-a-date')).toBe('not-a-date');
    expect(formatDateTime('not-a-date')).toBe('not-a-date');
    expect(formatDate(undefined)).toBe('');
    expect(formatDate('')).toBe('');
  });

  it('formats a real date', () => {
    expect(formatDate('2026-08-24T00:00:00.000Z').length).toBeGreaterThan(0);
    expect(formatDateTime('2026-08-24T10:42:00.000Z').length).toBeGreaterThan(0);
  });
});

/* ========================================================================= */
/* Filters                                                                   */
/* ========================================================================= */

describe('countActiveSaleFilters', () => {
  it('counts nothing when nothing is applied', () => {
    expect(countActiveSaleFilters(EMPTY_SALE_FILTERS)).toBe(0);
  });

  it('ignores search and sort, which would badge the button permanently', () => {
    expect(
      countActiveSaleFilters({ ...EMPTY_SALE_FILTERS, search: 'priya', sort: 'oldest' }),
    ).toBe(0);
  });

  it('counts each applied filter once', () => {
    expect(
      countActiveSaleFilters({
        ...EMPTY_SALE_FILTERS,
        status: 'CONFIRMED',
        customerId: 'cus-1',
        from: '2026-08-01',
        to: '2026-08-31',
      }),
    ).toBe(4);
  });
});

/* ========================================================================= */
/* Wire schemas                                                              */
/* ========================================================================= */

const VARIANT = {
  variantId: 'var-1',
  productId: 'prod-1',
  articleNo: 'AIR-1024',
  articleName: 'Nike Air Max',
  sku: 'AIR-1024-9-BLACK',
  sizeType: 'BIG' as const,
  size: '9',
  color: 'Black',
};

const LIST_ITEM = {
  id: 'sale-1',
  salesOrderNumber: 'SO-2026-000042',
  customer: { id: 'cus-1', name: 'Priya Sharma', phone: '+91 98200 12345', isActive: true },
  status: 'CONFIRMED',
  orderDate: '2026-08-24T00:00:00.000Z',
  itemCount: 1,
  totalQuantity: 2,
  subtotalPaise: 900000,
  createdAt: '2026-08-24T00:00:00.000Z',
};

const DETAIL = {
  ...LIST_ITEM,
  items: [
    {
      id: 'line-1',
      variant: VARIANT,
      quantity: 2,
      unitSellingPricePaise: 450000,
      lineTotalPaise: 900000,
    },
  ],
  updatedAt: '2026-08-24T00:00:00.000Z',
};

describe('wire schemas', () => {
  it('parses a sale list row', () => {
    expect(saleListItemSchema.parse(LIST_ITEM).salesOrderNumber).toBe('SO-2026-000042');
  });

  it('accepts a walk-in sale, whose customer is null rather than missing', () => {
    const parsed = saleListItemSchema.parse({ ...LIST_ITEM, customer: null });
    expect(parsed.customer).toBeNull();
  });

  it('accepts a line whose variant can no longer be loaded', () => {
    // The server returns null there, and the line still has to render.
    const parsed = saleDetailSchema.parse({
      ...DETAIL,
      items: [{ ...DETAIL.items[0], variant: null }],
    });
    expect(parsed.items[0]!.variant).toBeNull();
  });

  it('rejects a status the app has never heard of', () => {
    // Loudly, rather than rendering a blank chip next to live actions.
    expect(saleStatusSchema.safeParse('SHIPPED').success).toBe(false);
    expect(saleListItemSchema.safeParse({ ...LIST_ITEM, status: 'SHIPPED' }).success).toBe(false);
  });

  it('rejects a fractional quantity', () => {
    expect(
      saleDetailSchema.safeParse({
        ...DETAIL,
        items: [{ ...DETAIL.items[0], quantity: 1.5 }],
      }).success,
    ).toBe(false);
  });

  it('parses the optional stock events when they are present', () => {
    const parsed = saleDetailSchema.parse({
      ...DETAIL,
      status: 'FULFILLED',
      fulfillment: {
        location: 'SHOP',
        by: { id: 'user-1', name: 'Dhruw' },
        at: '2026-08-24T10:42:00.000Z',
        idempotencyKey: 'fulfil-abc12345',
        movementIds: ['mv-1'],
      },
    });
    expect(parsed.fulfillment?.location).toBe('SHOP');
    expect(parsed.returnRecord).toBeUndefined();
  });

  it('parses a stock result, replay flag included', () => {
    const parsed = saleStockResultSchema.parse({
      sale: DETAIL,
      inventory: [{ id: 'inv-1', variantId: 'var-1', location: 'SHOP', quantity: 6 }],
      movementIds: ['mv-1'],
      replayed: true,
    });
    expect(parsed.replayed).toBe(true);
  });

  it('parses a customer with only a name on file', () => {
    const parsed = customerSchema.parse({
      id: 'cus-1',
      name: 'Priya Sharma',
      isActive: true,
      createdAt: '2026-08-01T00:00:00.000Z',
      updatedAt: '2026-08-01T00:00:00.000Z',
    });
    expect(parsed.phone).toBeUndefined();
  });
});

/* ========================================================================= */
/* Form schemas                                                              */
/* ========================================================================= */

describe('customerFormSchema', () => {
  it('requires only a name', () => {
    expect(customerFormSchema.safeParse({ name: 'Priya Sharma' }).success).toBe(true);
  });

  it('rejects a name that is too short to be one', () => {
    expect(customerFormSchema.safeParse({ name: 'P' }).success).toBe(false);
  });

  it('normalises an empty optional field away instead of sending ""', () => {
    const parsed = customerFormSchema.parse({ name: 'Priya Sharma', phone: '', email: '' });
    expect(parsed.phone).toBeUndefined();
    expect(parsed.email).toBeUndefined();
  });

  it('rejects a phone number with letters in it', () => {
    expect(
      customerFormSchema.safeParse({ name: 'Priya Sharma', phone: 'call me' }).success,
    ).toBe(false);
    expect(
      customerFormSchema.safeParse({ name: 'Priya Sharma', phone: '+91 (22) 2456-7890' }).success,
    ).toBe(true);
  });

  it('rejects an address masquerading as an email', () => {
    expect(
      customerFormSchema.safeParse({ name: 'Priya Sharma', email: 'priya@' }).success,
    ).toBe(false);
  });
});

describe('saleLineFormSchema', () => {
  it('accepts a whole quantity and a rupee price', () => {
    expect(
      saleLineFormSchema.safeParse({ variantId: 'var-1', quantity: '2', unitPrice: '4500' })
        .success,
    ).toBe(true);
  });

  it('rejects a fractional quantity — these are physical things', () => {
    expect(
      saleLineFormSchema.safeParse({ variantId: 'var-1', quantity: '1.5', unitPrice: '4500' })
        .success,
    ).toBe(false);
  });

  it('rejects a quantity of zero', () => {
    expect(
      saleLineFormSchema.safeParse({ variantId: 'var-1', quantity: '0', unitPrice: '4500' })
        .success,
    ).toBe(false);
  });
});

/* ========================================================================= */
/* Error mapping                                                             */
/* ========================================================================= */

describe('getSalesErrorMessage', () => {
  it('names the shortfall for insufficient stock, reusing the inventory parser', () => {
    // The same refusal, from the same engine, so it must read identically to a
    // manual stock issue rather than being reimplemented here.
    const message = getSalesErrorMessage(
      new ApiError('Only 4 available at Shop.', {
        code: 'INSUFFICIENT_STOCK',
        status: 409,
        details: [
          { field: 'quantity', constraints: ['requested 10', 'available 4', 'location SHOP'] },
        ],
      }),
    );
    expect(message).toBe('Only 4 units available at Shop. You asked for 10.');
  });

  it("prefers the server's own wording for a status refusal, which names the state", () => {
    expect(
      getSalesErrorMessage(
        new ApiError('A sale that is already fulfilled cannot be confirmed.', {
          code: 'SALE_INVALID_STATUS',
          status: 409,
        }),
      ),
    ).toBe('A sale that is already fulfilled cannot be confirmed.');
  });

  it('falls back to the generic sentence when the server sends no message', () => {
    expect(
      getSalesErrorMessage(new ApiError('   ', { code: 'SALE_INVALID_STATUS', status: 409 })),
    ).toBe("That sale can't be changed in its current state.");
  });

  it('has something to say about every failure, including a network one', () => {
    for (const code of [
      'SALE_NOT_FOUND',
      'SALE_EMPTY',
      'SALE_ITEM_DUPLICATE',
      'SALE_NUMBER_EXISTS',
      'CUSTOMER_NOT_FOUND',
      'IDEMPOTENCY_KEY_REUSED',
      'NETWORK_ERROR',
      'UNKNOWN',
    ] as const) {
      expect(getSalesErrorMessage(new ApiError('x', { code })).length).toBeGreaterThan(0);
    }
  });
});

describe('isDefinitelyUnapplied', () => {
  it('is certain about refusals decided before or inside the transaction', () => {
    for (const code of [
      'INSUFFICIENT_STOCK',
      'SALE_INVALID_STATUS',
      'CUSTOMER_INACTIVE',
      'VARIANT_INACTIVE',
      'IDEMPOTENCY_KEY_REUSED',
      'TRANSACTION_UNAVAILABLE',
      'PERMISSION_DENIED',
    ] as const) {
      expect(isDefinitelyUnapplied(new ApiError('x', { code }))).toBe(true);
    }
  });

  it('is honestly uncertain when no response ever arrived', () => {
    // A timeout may or may not have reached the server. Claiming otherwise is
    // the difference between trying again and going to count the shelf.
    expect(isDefinitelyUnapplied(new ApiError('x', { code: 'NETWORK_ERROR' }))).toBe(false);
    expect(isDefinitelyUnapplied(new ApiError('x', { code: 'TIMEOUT' }))).toBe(false);
    expect(isDefinitelyUnapplied(new ApiError('x', { code: 'INTERNAL_SERVER_ERROR' }))).toBe(false);
  });
});

describe('canRetryWithSameKey', () => {
  it('says no for a reused key, which is the one refusal about the key itself', () => {
    expect(canRetryWithSameKey(new ApiError('x', { code: 'IDEMPOTENCY_KEY_REUSED' }))).toBe(false);
  });

  it('says yes for everything else, because the key makes the retry safe', () => {
    for (const code of ['TIMEOUT', 'NETWORK_ERROR', 'INSUFFICIENT_STOCK'] as const) {
      expect(canRetryWithSameKey(new ApiError('x', { code }))).toBe(true);
    }
  });
});
