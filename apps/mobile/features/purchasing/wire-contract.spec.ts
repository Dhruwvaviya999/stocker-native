/**
 * The purchase-order status vocabulary, pinned to the server's.
 *
 * Mirrors `apps/api/src/modules/purchasing/enums/purchase-order-status.enum.ts`.
 * ORDERED and PARTIALLY_RECEIVED were renamed to PENDING and PARTIAL (CLAUDE.md);
 * a build that still accepted the old spellings would render stale badges and
 * offer the wrong actions.
 */
jest.mock('@/lib/api', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/lib/api'),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
}));

import { ApiError, apiGet, apiPost, getUserMessage } from '@/lib/api';
import type { ApiErrorCode } from '@/types/api';

import { fetchPurchaseOrder, fetchPurchaseReturns, returnPurchaseOrder } from './api';
import {
  canCancel,
  canReceive,
  canReturnToSupplier,
  PURCHASE_STATUSES,
  PURCHASE_STATUS_LABEL,
} from './purchase-status';
import { purchaseOrderItemSchema, purchaseOrderStatusSchema } from './types';

const mockGet = apiGet as jest.MockedFunction<typeof apiGet>;
const mockPost = apiPost as jest.MockedFunction<typeof apiPost>;

const SERVER_PURCHASE_ORDER_STATUSES = [
  'DRAFT',
  'PENDING',
  'PARTIAL',
  'RECEIVED',
  'CANCELLED',
] as const;

describe('purchase order status', () => {
  it.each(SERVER_PURCHASE_ORDER_STATUSES)('accepts %s', (value) => {
    expect(purchaseOrderStatusSchema.parse(value)).toBe(value);
  });

  it.each(['ORDERED', 'PARTIALLY_RECEIVED'])('rejects the retired %s', (value) => {
    expect(purchaseOrderStatusSchema.safeParse(value).success).toBe(false);
  });

  it('accepts no value the server cannot produce', () => {
    expect([...purchaseOrderStatusSchema.options].sort()).toEqual(
      [...SERVER_PURCHASE_ORDER_STATUSES].sort(),
    );
  });

  it('offers every status as a filter chip, with a label', () => {
    expect([...PURCHASE_STATUSES].sort()).toEqual([...SERVER_PURCHASE_ORDER_STATUSES].sort());
    expect(PURCHASE_STATUS_LABEL.PENDING).toBe('Pending');
    expect(PURCHASE_STATUS_LABEL.PARTIAL).toBe('Partial');
  });

  it('mirrors the server transitions: receive PENDING/PARTIAL, cancel DRAFT/PENDING', () => {
    expect(SERVER_PURCHASE_ORDER_STATUSES.filter(canReceive)).toEqual(['PENDING', 'PARTIAL']);
    expect(SERVER_PURCHASE_ORDER_STATUSES.filter(canCancel)).toEqual(['DRAFT', 'PENDING']);
  });
});

/* -------------------------------------------------------------------------- */
/* Purchase returns                                                           */
/* -------------------------------------------------------------------------- */

const VARIANT = {
  variantId: 'v-1',
  productId: 'p-1',
  articleNo: 'AIR-1024',
  articleName: 'Nike Air Max',
  sku: 'AIR-1024-9-BLACK',
  sizeType: 'BIG',
  size: '9',
  color: 'Black',
};

function serverItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'line-1',
    variant: VARIANT,
    orderedQuantity: 100,
    receivedQuantity: 60,
    remainingQuantity: 40,
    returnedQuantity: 5,
    returnableQuantity: 55,
    unitPurchasePricePaise: 320000,
    lineTotalPaise: 32_000_000,
    ...overrides,
  };
}

function serverOrder(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'po-1',
    purchaseOrderNumber: 'PO-2026-000124',
    supplier: { id: 'sup-1', name: 'ABC Footwear', isActive: true },
    status: 'PARTIAL',
    orderDate: '2026-08-24T00:00:00.000Z',
    itemCount: 1,
    totalOrderedQuantity: 100,
    totalReceivedQuantity: 60,
    totalReturnedQuantity: 5,
    subtotalPaise: 32_000_000,
    createdAt: '2026-08-24T00:00:00.000Z',
    updatedAt: '2026-08-25T00:00:00.000Z',
    items: [serverItem()],
    ...overrides,
  };
}

function serverReturn(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'ret-1',
    purchaseOrder: 'po-1',
    purchaseOrderNumber: 'PO-2026-000124',
    location: 'GODOWN',
    lines: [
      {
        id: 'retl-1',
        purchaseOrderItem: 'line-1',
        variant: VARIANT,
        quantity: 5,
        unitPurchasePricePaise: 320000,
        lineTotalPaise: 1_600_000,
        movementId: 'mv-9',
      },
    ],
    returnedBy: { id: 'user-1', name: 'Dhruw' },
    returnedAt: '2026-08-25T09:00:00.000Z',
    reason: 'Damaged soles',
    idempotencyKey: 'purchase-return-key-1',
    totalQuantity: 5,
    totalValuePaise: 1_600_000,
    createdAt: '2026-08-25T09:00:00.000Z',
    ...overrides,
  };
}

describe('purchase return wire contract', () => {
  beforeEach(() => {
    mockGet.mockReset();
    mockPost.mockReset();
  });

  it('parses the returned and returnable quantities on an order line', async () => {
    mockGet.mockResolvedValueOnce(serverOrder());

    const order = await fetchPurchaseOrder('po-1');

    expect(order.totalReturnedQuantity).toBe(5);
    expect(order.items[0]).toMatchObject({ returnedQuantity: 5, returnableQuantity: 55 });
  });

  it('refuses an order line without the return fields', () => {
    const legacy = serverItem();
    delete legacy['returnedQuantity'];
    delete legacy['returnableQuantity'];

    expect(purchaseOrderItemSchema.safeParse(legacy).success).toBe(false);
  });

  it('posts EXACTLY the documented return body', async () => {
    mockPost.mockResolvedValueOnce({
      purchaseReturn: serverReturn(),
      order: serverOrder(),
      inventory: [{ id: 'inv-1', variantId: 'v-1', location: 'GODOWN', quantity: 25 }],
      movementIds: ['mv-9'],
      replayed: false,
    });

    const result = await returnPurchaseOrder('po-1', {
      location: 'GODOWN',
      lines: [{ purchaseOrderItem: 'line-1', quantity: 5 }],
      idempotencyKey: 'purchase-return-key-1',
      reason: '  Damaged soles  ',
    });

    expect(mockPost).toHaveBeenCalledWith('/api/v1/purchase-orders/po-1/returns', {
      location: 'GODOWN',
      lines: [{ purchaseOrderItem: 'line-1', quantity: 5 }],
      idempotencyKey: 'purchase-return-key-1',
      reason: 'Damaged soles',
    });
    expect(result.purchaseReturn.totalQuantity).toBe(5);
    expect(result.replayed).toBe(false);
  });

  it('omits a blank reason and strips client-only line fields', async () => {
    const { reason: _dropped, ...withoutReason } = serverReturn();
    mockPost.mockResolvedValueOnce({
      purchaseReturn: withoutReason,
      order: serverOrder(),
      inventory: [],
      movementIds: [],
      replayed: true,
    });

    const leaky = { purchaseOrderItem: 'line-1', quantity: 2, label: 'leaks' };
    await returnPurchaseOrder('po-1', {
      location: 'SHOP',
      lines: [leaky],
      idempotencyKey: 'purchase-return-key-2',
      reason: '   ',
    });

    expect(mockPost).toHaveBeenCalledWith('/api/v1/purchase-orders/po-1/returns', {
      location: 'SHOP',
      lines: [{ purchaseOrderItem: 'line-1', quantity: 2 }],
      idempotencyKey: 'purchase-return-key-2',
    });
  });

  it('parses a page of returns from GET /:id/returns', async () => {
    mockGet.mockResolvedValueOnce({
      items: [serverReturn()],
      meta: { page: 1, limit: 20, total: 1, totalPages: 1, hasMore: false },
    });

    const page = await fetchPurchaseReturns('po-1');

    const [path] = mockGet.mock.calls[0]!;
    expect(String(path).startsWith('/api/v1/purchase-orders/po-1/returns')).toBe(true);
    expect(page.items[0]).toMatchObject({
      id: 'ret-1',
      location: 'GODOWN',
      reason: 'Damaged soles',
    });
  });

  it('offers a return only on PARTIAL/RECEIVED orders with something returnable', () => {
    const items = [{ returnableQuantity: 3 }];
    expect(
      SERVER_PURCHASE_ORDER_STATUSES.filter((status) => canReturnToSupplier({ status, items })),
    ).toEqual(['PARTIAL', 'RECEIVED']);
    expect(canReturnToSupplier({ status: 'RECEIVED', items: [{ returnableQuantity: 0 }] })).toBe(
      false,
    );
  });

  it.each<[ApiErrorCode, string]>([
    [
      'PURCHASE_RETURN_NOT_ALLOWED',
      'Goods can only be returned on a purchase order that has received stock.',
    ],
    ['PURCHASE_RETURN_EXCEEDS_RECEIVED', "You can't return more than was received on this line."],
  ])('maps %s to a friendly message', (code, message) => {
    expect(getUserMessage(new ApiError('server wording', { code, status: 409 }))).toBe(message);
  });
});
