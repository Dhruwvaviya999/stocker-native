import { z } from 'zod';

import { sizeTypeSchema } from '@/features/catalog/variant-label';

import { paginationMetaSchema } from '@/features/catalog/types';
import { inventoryLocationSchema } from '@/features/inventory/types';

/**
 * Wire shapes for `/api/v1/customers` and `/api/v1/sales`.
 *
 * Schema first, type second: the network is the one boundary where TypeScript's
 * guarantees stop, so every payload is parsed rather than asserted.
 *
 * EVERY PRICE IS AN INTEGER NUMBER OF PAISE. See `features/catalog/money.ts`.
 */

export { paginationMetaSchema };

/* -------------------------------------------------------------------------- */
/* Customers                                                                  */
/* -------------------------------------------------------------------------- */

export const customerSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  phone: z.string().optional(),
  email: z.string().optional(),
  address: z.string().optional(),
  notes: z.string().optional(),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const customerRefSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  phone: z.string().optional(),
  isActive: z.boolean(),
});

export type Customer = z.infer<typeof customerSchema>;
export type CustomerRef = z.infer<typeof customerRefSchema>;

export const CUSTOMER_SORTS = ['name_asc', 'name_desc', 'newest', 'oldest'] as const;
export type CustomerSort = (typeof CUSTOMER_SORTS)[number];

export interface CustomerFilters {
  search: string;
  /** `null` means every status, which is the default. */
  isActive: boolean | null;
  sort: CustomerSort;
}

export const EMPTY_CUSTOMER_FILTERS: CustomerFilters = {
  search: '',
  isActive: null,
  sort: 'name_asc',
};

/* -------------------------------------------------------------------------- */
/* Sales                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Where a sale is in its life. Mirrors the server's closed set exactly — a
 * status the app has never heard of must fail loudly here rather than render as
 * a blank chip beside actions somebody is about to take.
 */
export const saleStatusSchema = z.enum([
  'DRAFT',
  'CONFIRMED',
  'FULFILLED',
  'CANCELLED',
  'RETURNED',
]);

export type SaleStatus = z.infer<typeof saleStatusSchema>;

/** Enough of the catalog to identify what a line is for. */
export const saleVariantSchema = z.object({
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

export const saleItemSchema = z.object({
  id: z.string().min(1),
  /**
   * NULLABLE, and handled everywhere it is rendered. The server returns null
   * when the variant behind a line can no longer be loaded, and a sold line is
   * still a real commercial fact that must not vanish because its label is gone.
   */
  variant: saleVariantSchema.nullable(),
  quantity: z.number().int().positive(),
  unitSellingPricePaise: z.number().int().nonnegative(),
  lineTotalPaise: z.number().int().nonnegative(),
});

/** The fulfilment or the return, as a client sees it. */
export const saleStockEventSchema = z.object({
  location: inventoryLocationSchema,
  by: z.object({ id: z.string(), name: z.string() }).nullable(),
  /** Server time, UTC. Never the device's clock. */
  at: z.string(),
  notes: z.string().optional(),
  idempotencyKey: z.string(),
  movementIds: z.array(z.string()),
});

const saleBase = {
  id: z.string().min(1),
  salesOrderNumber: z.string(),
  /** Null for a walk-in sale — a real case, not missing data. */
  customer: customerRefSchema.nullable(),
  status: saleStatusSchema,
  orderDate: z.string(),
  itemCount: z.number().int().nonnegative(),
  totalQuantity: z.number().int().nonnegative(),
  subtotalPaise: z.number().int().nonnegative(),
  createdAt: z.string(),
};

/** A row in the sales list. Carries counts and a total, not the lines. */
export const saleListItemSchema = z.object(saleBase);

export const saleDetailSchema = z.object({
  ...saleBase,
  items: z.array(saleItemSchema),
  notes: z.string().optional(),
  confirmedAt: z.string().optional(),
  cancelledAt: z.string().optional(),
  fulfillment: saleStockEventSchema.optional(),
  returnRecord: saleStockEventSchema.optional(),
  updatedAt: z.string(),
});

export type SaleVariant = z.infer<typeof saleVariantSchema>;
export type SaleItem = z.infer<typeof saleItemSchema>;
export type SaleStockEvent = z.infer<typeof saleStockEventSchema>;
export type SaleListItem = z.infer<typeof saleListItemSchema>;
export type SaleDetail = z.infer<typeof saleDetailSchema>;

/**
 * What a fulfilment or a return answers with.
 *
 * `replayed: true` means the idempotency key had been seen and NOTHING was
 * applied. The sale is the CURRENT state, which may have moved on — so a
 * replayed fulfilment of a since-returned sale correctly reads as RETURNED.
 */
export const saleStockResultSchema = z.object({
  sale: saleDetailSchema,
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

export type SaleStockResult = z.infer<typeof saleStockResultSchema>;

export const SALE_SORTS = [
  'newest',
  'oldest',
  'order_date_desc',
  'order_date_asc',
  'status',
  'subtotal_desc',
  'subtotal_asc',
] as const;

export type SaleSort = (typeof SALE_SORTS)[number];

export const SALE_SORT_LABEL: Readonly<Record<SaleSort, string>> = {
  newest: 'Newest first',
  oldest: 'Oldest first',
  order_date_desc: 'Sale date (newest)',
  order_date_asc: 'Sale date (oldest)',
  status: 'Status',
  subtotal_desc: 'Value (high to low)',
  subtotal_asc: 'Value (low to high)',
};

export interface SaleFilters {
  search: string;
  status: SaleStatus | null;
  customerId: string | null;
  from: string | null;
  to: string | null;
  sort: SaleSort;
}

export const EMPTY_SALE_FILTERS: SaleFilters = {
  search: '',
  status: null,
  customerId: null,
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
export function countActiveSaleFilters(filters: SaleFilters): number {
  return [filters.status, filters.customerId, filters.from, filters.to].filter(
    (value) => value !== null,
  ).length;
}
