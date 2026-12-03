import { z } from 'zod';

import { sizeTypeSchema } from '@/features/catalog/variant-label';

import { paginationMetaSchema } from '@/features/catalog/types';
import { inventoryLocationSchema } from '@/features/inventory/types';

/**
 * Wire shapes for `/api/v1/suppliers` and `/api/v1/purchase-orders`, as they
 * arrive after the response envelope has been unwrapped.
 *
 * Schema first, type second: the network is the one boundary where TypeScript's
 * guarantees stop, so every payload is parsed rather than asserted.
 *
 * EVERY PRICE IS AN INTEGER NUMBER OF PAISE. See `features/catalog/money.ts` —
 * the client formats for display and converts back on input, never sends rupees.
 */

export { paginationMetaSchema };

/* -------------------------------------------------------------------------- */
/* Suppliers                                                                  */
/* -------------------------------------------------------------------------- */

export const supplierContactSchema = z.object({
  name: z.string(),
  phone: z.string().optional(),
  email: z.string().optional(),
  designation: z.string().optional(),
});

export const supplierSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  contactPerson: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().optional(),
  address: z.string().optional(),
  notes: z.string().optional(),
  contacts: z.array(supplierContactSchema),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const supplierRefSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  isActive: z.boolean(),
});

export type SupplierContact = z.infer<typeof supplierContactSchema>;
export type Supplier = z.infer<typeof supplierSchema>;
export type SupplierRef = z.infer<typeof supplierRefSchema>;

export const SUPPLIER_SORTS = ['name_asc', 'name_desc', 'newest', 'oldest'] as const;
export type SupplierSort = (typeof SUPPLIER_SORTS)[number];

export interface SupplierFilters {
  search: string;
  /** `null` means every status, which is the default. */
  isActive: boolean | null;
  sort: SupplierSort;
}

export const EMPTY_SUPPLIER_FILTERS: SupplierFilters = {
  search: '',
  isActive: null,
  sort: 'name_asc',
};

/* -------------------------------------------------------------------------- */
/* Purchase orders                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Where an order is in its life. Mirrors the server's closed set exactly — a
 * status the app has never heard of must fail loudly here rather than render as
 * a blank chip beside actions somebody is about to take.
 */
export const purchaseOrderStatusSchema = z.enum([
  'DRAFT',
  /** Submitted to the supplier; nothing received yet. Was ORDERED. */
  'PENDING',
  /** Some, not all, received. Was PARTIALLY_RECEIVED. */
  'PARTIAL',
  'RECEIVED',
  'CANCELLED',
]);

export type PurchaseOrderStatus = z.infer<typeof purchaseOrderStatusSchema>;

/** Enough of the catalog to identify what a line is for. */
export const purchaseVariantSchema = z.object({
  variantId: z.string().min(1),
  productId: z.string().min(1),
  articleNo: z.string(),
  articleName: z.string(),
  sku: z.string(),
  barcode: z.string().optional(),
  size: z.string().optional(),
  color: z.string().optional(),
  sizeType: sizeTypeSchema,
  imageUrl: z.string().optional(),
});

export const purchaseOrderItemSchema = z.object({
  id: z.string().min(1),
  /**
   * NULLABLE, and handled everywhere it is rendered. The server returns null
   * when the variant behind a line can no longer be loaded, and an order line is
   * still a real commercial fact that must not vanish because its label is gone.
   */
  variant: purchaseVariantSchema.nullable(),
  orderedQuantity: z.number().int().nonnegative(),
  receivedQuantity: z.number().int().nonnegative(),
  /** Computed by the server. Never derived again on this side. */
  remainingQuantity: z.number().int(),
  /** Units of this line sent back to the supplier. */
  returnedQuantity: z.number().int().nonnegative(),
  /** `receivedQuantity - returnedQuantity`, computed by the server. */
  returnableQuantity: z.number().int().nonnegative(),
  unitPurchasePricePaise: z.number().int().nonnegative(),
  lineTotalPaise: z.number().int().nonnegative(),
});

const purchaseOrderBase = {
  id: z.string().min(1),
  purchaseOrderNumber: z.string(),
  supplier: supplierRefSchema.nullable(),
  status: purchaseOrderStatusSchema,
  orderDate: z.string(),
  expectedDate: z.string().optional(),
  itemCount: z.number().int().nonnegative(),
  totalOrderedQuantity: z.number().int().nonnegative(),
  totalReceivedQuantity: z.number().int().nonnegative(),
  totalReturnedQuantity: z.number().int().nonnegative(),
  subtotalPaise: z.number().int().nonnegative(),
  supplierReference: z.string().optional(),
  createdAt: z.string(),
};

/** A row in the purchase list. Carries counts and a total, not the lines. */
export const purchaseOrderListItemSchema = z.object(purchaseOrderBase);

export const purchaseOrderDetailSchema = z.object({
  ...purchaseOrderBase,
  items: z.array(purchaseOrderItemSchema),
  notes: z.string().optional(),
  submittedAt: z.string().optional(),
  cancelledAt: z.string().optional(),
  updatedAt: z.string(),
});

export type PurchaseVariant = z.infer<typeof purchaseVariantSchema>;
export type PurchaseOrderItem = z.infer<typeof purchaseOrderItemSchema>;
export type PurchaseOrderListItem = z.infer<typeof purchaseOrderListItemSchema>;
export type PurchaseOrderDetail = z.infer<typeof purchaseOrderDetailSchema>;

export const PURCHASE_ORDER_SORTS = [
  'newest',
  'oldest',
  'order_date_desc',
  'order_date_asc',
  'expected_date_asc',
  'status',
] as const;

export type PurchaseOrderSort = (typeof PURCHASE_ORDER_SORTS)[number];

export const PURCHASE_ORDER_SORT_LABEL: Readonly<Record<PurchaseOrderSort, string>> = {
  newest: 'Newest first',
  oldest: 'Oldest first',
  order_date_desc: 'Order date (newest)',
  order_date_asc: 'Order date (oldest)',
  expected_date_asc: 'Expected date',
  status: 'Status',
};

export interface PurchaseOrderFilters {
  search: string;
  status: PurchaseOrderStatus | null;
  supplierId: string | null;
  from: string | null;
  to: string | null;
  sort: PurchaseOrderSort;
}

export const EMPTY_PURCHASE_FILTERS: PurchaseOrderFilters = {
  search: '',
  status: null,
  supplierId: null,
  from: null,
  to: null,
  sort: 'newest',
};

/**
 * How many filters are applied, ignoring search and sort.
 *
 * Search has its own visible input and sort always has a value, so counting them
 * would leave the filter button permanently badged.
 */
export function countActivePurchaseFilters(filters: PurchaseOrderFilters): number {
  return [filters.status, filters.supplierId, filters.from, filters.to].filter(
    (value) => value !== null,
  ).length;
}

/* -------------------------------------------------------------------------- */
/* Receiving                                                                  */
/* -------------------------------------------------------------------------- */

export const purchaseReceiptLineSchema = z.object({
  id: z.string().min(1),
  purchaseOrderItem: z.string().min(1),
  variant: purchaseVariantSchema.nullable(),
  quantity: z.number().int().positive(),
  unitPurchasePricePaise: z.number().int().nonnegative(),
  lineTotalPaise: z.number().int().nonnegative(),
  /** The ledger entry this line produced. */
  movementId: z.string().min(1),
});

export const purchaseReceiptSchema = z.object({
  id: z.string().min(1),
  purchaseOrder: z.string().min(1),
  purchaseOrderNumber: z.string(),
  location: inventoryLocationSchema,
  lines: z.array(purchaseReceiptLineSchema),
  receivedBy: z.object({ id: z.string(), name: z.string() }).nullable(),
  /** Server time, UTC. Never the device's clock. */
  receivedAt: z.string(),
  notes: z.string().optional(),
  idempotencyKey: z.string(),
  totalQuantity: z.number().int().nonnegative(),
  totalValuePaise: z.number().int().nonnegative(),
  createdAt: z.string(),
});

/**
 * What a receive answers with.
 *
 * `replayed: true` means the idempotency key had been seen and NOTHING was
 * applied — the receipt shown is the original. The confirmation screen says so
 * out loud rather than reporting a second success for one delivery.
 */
export const receivingResultSchema = z.object({
  receipt: purchaseReceiptSchema,
  order: purchaseOrderDetailSchema,
  inventory: z.array(
    z.object({
      id: z.string(),
      variantId: z.string(),
      location: inventoryLocationSchema,
      quantity: z.number().int().nonnegative(),
    }),
  ),
  movementIds: z.array(z.string()),
  replayed: z.boolean(),
});

export type PurchaseReceiptLine = z.infer<typeof purchaseReceiptLineSchema>;
export type PurchaseReceipt = z.infer<typeof purchaseReceiptSchema>;
export type ReceivingResult = z.infer<typeof receivingResultSchema>;

/* -------------------------------------------------------------------------- */
/* Returns to supplier                                                        */
/* -------------------------------------------------------------------------- */

/** One line of a return. Same shape as a receipt line. */
export const purchaseReturnLineSchema = purchaseReceiptLineSchema;

export const purchaseReturnSchema = z.object({
  id: z.string().min(1),
  purchaseOrder: z.string().min(1),
  purchaseOrderNumber: z.string(),
  location: inventoryLocationSchema,
  lines: z.array(purchaseReturnLineSchema),
  returnedBy: z.object({ id: z.string(), name: z.string() }).nullable(),
  /** Server time, UTC. */
  returnedAt: z.string(),
  reason: z.string().optional(),
  idempotencyKey: z.string(),
  totalQuantity: z.number().int().nonnegative(),
  totalValuePaise: z.number().int().nonnegative(),
  createdAt: z.string(),
});

/** What a return answers with. `replayed: true` means nothing new was applied. */
export const purchaseReturnResultSchema = z.object({
  purchaseReturn: purchaseReturnSchema,
  order: purchaseOrderDetailSchema,
  inventory: receivingResultSchema.shape.inventory,
  movementIds: z.array(z.string()),
  replayed: z.boolean(),
});

export type PurchaseReturnLine = z.infer<typeof purchaseReturnLineSchema>;
export type PurchaseReturn = z.infer<typeof purchaseReturnSchema>;
export type PurchaseReturnResult = z.infer<typeof purchaseReturnResultSchema>;
