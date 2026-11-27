import { MovementReferenceType, MovementType } from '@/modules/inventory/enums/movement-type.enum';
import { PurchaseOrderStatus } from '@/modules/purchasing/enums/purchase-order-status.enum';

import { classifyLegacyReturn, LEGACY_PO_STATUS } from './migrate-movement-types';

describe('migrate-movement-types', () => {
  it('maps the legacy PO statuses onto the new ones', () => {
    expect(LEGACY_PO_STATUS).toEqual({
      ORDERED: PurchaseOrderStatus.PENDING,
      PARTIALLY_RECEIVED: PurchaseOrderStatus.PARTIAL,
    });
  });

  it('classifies a sale-referenced return as SALES_RETURN', () => {
    expect(classifyLegacyReturn(MovementReferenceType.SALE)).toBe(MovementType.SALES_RETURN);
  });

  it('classifies a manual return (no reference) as SALES_RETURN', () => {
    expect(classifyLegacyReturn(undefined)).toBe(MovementType.SALES_RETURN);
    expect(classifyLegacyReturn(null)).toBe(MovementType.SALES_RETURN);
  });

  it('refuses to guess any other reference', () => {
    expect(classifyLegacyReturn(MovementReferenceType.PURCHASE_ORDER)).toBeNull();
    expect(classifyLegacyReturn('SOMETHING_ELSE')).toBeNull();
  });
});
