/**
 * The purchase-order status vocabulary, pinned to the server's.
 *
 * Mirrors `apps/api/src/modules/purchasing/enums/purchase-order-status.enum.ts`.
 * ORDERED and PARTIALLY_RECEIVED were renamed to PENDING and PARTIAL (CLAUDE.md);
 * a build that still accepted the old spellings would render stale badges and
 * offer the wrong actions.
 */
import {
  canCancel,
  canReceive,
  PURCHASE_STATUSES,
  PURCHASE_STATUS_LABEL,
} from './purchase-status';
import { purchaseOrderStatusSchema } from './types';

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
