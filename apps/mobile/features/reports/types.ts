import { z } from 'zod';

import { sizeTypeSchema } from '@/features/catalog/variant-label';

import { paginationMetaSchema } from '@/features/catalog/types';
import { inventoryLocationSchema, movementTypeSchema } from '@/features/inventory/types';

/**
 * Wire shapes for `/api/v1/reports`.
 *
 * Schema first, type second, like every other feature: the network is the one
 * boundary where TypeScript's guarantees stop.
 *
 * EVERY MONEY FIELD IS AN INTEGER NUMBER OF PAISE and named `...Paise`. Nothing
 * here is called revenue or profit, because the server computes neither — see
 * `apps/api/docs/reports.md`.
 */

export { paginationMetaSchema };

export const periodSchema = z.object({
  from: z.string(),
  /** EXCLUSIVE. */
  to: z.string(),
  tzOffsetMinutes: z.number().int(),
});

export const reportBucketSchema = z.enum(['HOUR', 'DAY', 'WEEK', 'MONTH']);

export type Period = z.infer<typeof periodSchema>;
export type ReportBucket = z.infer<typeof reportBucketSchema>;

/* -------------------------------------------------------------------------- */
/* Sales                                                                      */
/* -------------------------------------------------------------------------- */

export const salesKpiSchema = z.object({
  fulfilledOrders: z.number().int().nonnegative(),
  unitsSold: z.number().int().nonnegative(),
  salesSubtotalPaise: z.number().int().nonnegative(),
  averageOrderValuePaise: z.number().int().nonnegative(),
  returnedOrders: z.number().int().nonnegative(),
  returnedUnits: z.number().int().nonnegative(),
  returnedSubtotalPaise: z.number().int().nonnegative(),
  /**
   * NOT `nonnegative`. A period consisting mostly of returns against earlier
   * periods' sales subtracts from a period it never added to, so this is
   * legitimately negative and the chart renders it as such.
   */
  salesAfterReturnsPaise: z.number().int(),
  walkInOrders: z.number().int().nonnegative(),
});

export const salesTrendPointSchema = z.object({
  bucketStart: z.string(),
  orders: z.number().int().nonnegative(),
  units: z.number().int().nonnegative(),
  salesSubtotalPaise: z.number().int().nonnegative(),
});

export const salesTrendSchema = z.object({
  period: periodSchema,
  bucket: reportBucketSchema,
  points: z.array(salesTrendPointSchema),
});

export type SalesKpi = z.infer<typeof salesKpiSchema>;
export type SalesTrendPoint = z.infer<typeof salesTrendPointSchema>;
export type SalesTrend = z.infer<typeof salesTrendSchema>;

/* -------------------------------------------------------------------------- */
/* Purchases                                                                  */
/* -------------------------------------------------------------------------- */

export const purchaseKpiSchema = z.object({
  ordered: z.object({
    orders: z.number().int().nonnegative(),
    units: z.number().int().nonnegative(),
    subtotalPaise: z.number().int().nonnegative(),
  }),
  received: z.object({
    receipts: z.number().int().nonnegative(),
    units: z.number().int().nonnegative(),
    subtotalPaise: z.number().int().nonnegative(),
    averageReceiptValuePaise: z.number().int().nonnegative(),
  }),
});

export const purchaseTrendPointSchema = z.object({
  bucketStart: z.string(),
  receipts: z.number().int().nonnegative(),
  units: z.number().int().nonnegative(),
  purchaseSubtotalPaise: z.number().int().nonnegative(),
});

export const purchaseTrendSchema = z.object({
  period: periodSchema,
  bucket: reportBucketSchema,
  points: z.array(purchaseTrendPointSchema),
});

export type PurchaseKpi = z.infer<typeof purchaseKpiSchema>;
export type PurchaseTrendPoint = z.infer<typeof purchaseTrendPointSchema>;
export type PurchaseTrend = z.infer<typeof purchaseTrendSchema>;

/* -------------------------------------------------------------------------- */
/* Overview comparison                                                        */
/* -------------------------------------------------------------------------- */

export const overviewTrendSchema = z.object({
  period: periodSchema,
  bucket: reportBucketSchema,
  points: z.array(
    z.object({
      bucketStart: z.string(),
      salesSubtotalPaise: z.number().int().nonnegative(),
      purchaseSubtotalPaise: z.number().int().nonnegative(),
    }),
  ),
});

export type OverviewTrend = z.infer<typeof overviewTrendSchema>;

/* -------------------------------------------------------------------------- */
/* Inventory                                                                  */
/* -------------------------------------------------------------------------- */

export const locationStockSchema = z.object({
  location: inventoryLocationSchema,
  positions: z.number().int().nonnegative(),
  units: z.number().int().nonnegative(),
  percentage: z.number(),
});

export const inventorySummarySchema = z.object({
  positions: z.number().int().nonnegative(),
  totalUnits: z.number().int().nonnegative(),
  byLocation: z.array(locationStockSchema),
  zeroStockPositions: z.number().int().nonnegative(),
  variantsWithStock: z.number().int().nonnegative(),

  /*
   * Reorder health (Phase 12). DEFAULTED so a cached summary written before
   * this phase still parses — the numbers are then honestly zero rather than a
   * blank dashboard.
   *
   * `reorderPolicyPositions` is what stops `lowStockPositions: 0` being read as
   * reassurance: with no thresholds configured anywhere, zero low-stock
   * positions means nobody has said what low is.
   */
  lowStockPositions: z.number().int().nonnegative().default(0),
  outOfStockPositions: z.number().int().nonnegative().default(0),
  reorderPolicyPositions: z.number().int().nonnegative().default(0),
});

export const movementSummaryRowSchema = z.object({
  type: movementTypeSchema,
  movements: z.number().int().nonnegative(),
  units: z.number().int().nonnegative(),
  /** Signed: the effect on stock. Negative for issues and write-offs. */
  netUnits: z.number().int(),
});

export const movementSummarySchema = z.object({
  period: periodSchema,
  rows: z.array(movementSummaryRowSchema),
  unitsReceived: z.number().int().nonnegative(),
  unitsIssued: z.number().int().nonnegative(),
  /** SALES_RETURN units: goods customers brought back. */
  unitsReturned: z.number().int().nonnegative(),
  /** PURCHASE_RETURN units: goods sent back to suppliers. */
  unitsReturnedToSupplier: z.number().int().nonnegative(),
  unitsTransferred: z.number().int().nonnegative(),
  /** Signed. Positive found, negative written off. */
  netAdjustmentUnits: z.number().int(),
});

export const movementTrendSchema = z.object({
  period: periodSchema,
  bucket: reportBucketSchema,
  points: z.array(
    z.object({
      bucketStart: z.string(),
      received: z.number().int().nonnegative(),
      issued: z.number().int().nonnegative(),
      /** SALES_RETURN units. */
      returned: z.number().int().nonnegative(),
      /** PURCHASE_RETURN units. */
      returnedToSupplier: z.number().int().nonnegative(),
      adjusted: z.number().int(),
    }),
  ),
});

export const stockedVariantSchema = z.object({
  variantId: z.string(),
  productId: z.string().nullable(),
  articleNo: z.string(),
  articleName: z.string(),
  sku: z.string(),
  size: z.string().optional(),
  color: z.string().optional(),
  sizeType: sizeTypeSchema.optional(),
  units: z.number().int().nonnegative(),
  byLocation: z.array(
    z.object({ location: inventoryLocationSchema, units: z.number().int().nonnegative() }),
  ),
});

export type LocationStock = z.infer<typeof locationStockSchema>;
export type InventorySummary = z.infer<typeof inventorySummarySchema>;
export type MovementSummaryRow = z.infer<typeof movementSummaryRowSchema>;
export type MovementSummary = z.infer<typeof movementSummarySchema>;
export type MovementTrend = z.infer<typeof movementTrendSchema>;
export type StockedVariant = z.infer<typeof stockedVariantSchema>;

/* -------------------------------------------------------------------------- */
/* Rankings                                                                   */
/* -------------------------------------------------------------------------- */

export const topProductRowSchema = z.object({
  /** Null on a variant-level row whose variant no longer resolves. */
  productId: z.string().nullable(),
  /** Null on a PRODUCT-level row: an article is not one of its sizes. */
  variantId: z.string().nullable(),
  articleNo: z.string(),
  articleName: z.string(),
  sku: z.string().optional(),
  size: z.string().optional(),
  color: z.string().optional(),
  sizeType: sizeTypeSchema.optional(),
  unitsSold: z.number().int().nonnegative(),
  salesSubtotalPaise: z.number().int().nonnegative(),
  unitsReturned: z.number().int().nonnegative(),
  /** `unitsSold - unitsReturned`. Can be negative. */
  netUnits: z.number().int(),
});

export const topProductsSchema = z.object({
  period: periodSchema,
  groupBy: z.enum(['product', 'variant']),
  sortBy: z.enum(['units', 'subtotal']),
  rows: z.array(topProductRowSchema),
});

export const topCustomerRowSchema = z.object({
  customerId: z.string(),
  name: z.string(),
  phone: z.string().optional(),
  isActive: z.boolean(),
  orders: z.number().int().nonnegative(),
  unitsPurchased: z.number().int().nonnegative(),
  salesSubtotalPaise: z.number().int().nonnegative(),
});

export const topCustomersSchema = z.object({
  period: periodSchema,
  sortBy: z.enum(['orders', 'subtotal', 'units']),
  rows: z.array(topCustomerRowSchema),
  /** Sales with no customer. Reported so the ranking is honest about what it omits. */
  walkInOrders: z.number().int().nonnegative(),
  walkInSubtotalPaise: z.number().int().nonnegative(),
});

export type TopProductRow = z.infer<typeof topProductRowSchema>;
export type TopProducts = z.infer<typeof topProductsSchema>;
export type TopCustomerRow = z.infer<typeof topCustomerRowSchema>;
export type TopCustomers = z.infer<typeof topCustomersSchema>;

/* -------------------------------------------------------------------------- */
/* Catalog and customers                                                      */
/* -------------------------------------------------------------------------- */

export const productKpiSchema = z.object({
  activeProducts: z.number().int().nonnegative(),
  activeVariants: z.number().int().nonnegative(),
  productsWithStock: z.number().int().nonnegative(),
  productsWithoutStock: z.number().int().nonnegative(),
  newProducts: z.number().int().nonnegative(),
});

export const customerKpiSchema = z.object({
  activeCustomers: z.number().int().nonnegative(),
  newCustomers: z.number().int().nonnegative(),
  customersWithPurchases: z.number().int().nonnegative(),
  walkInOrders: z.number().int().nonnegative(),
  walkInSubtotalPaise: z.number().int().nonnegative(),
});

export type ProductKpi = z.infer<typeof productKpiSchema>;
export type CustomerKpi = z.infer<typeof customerKpiSchema>;

/* -------------------------------------------------------------------------- */
/* Dashboard                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * A figure against the same figure for the period before it.
 *
 * `changePercent` is NULL when there was no baseline. Rendering that null as a
 * number would be inventing one — see `formatChange`.
 */
export const comparisonSchema = z.object({
  current: z.number(),
  previous: z.number(),
  changePercent: z.number().nullable(),
});

/**
 * The dashboard.
 *
 * EVERY SECTION IS OPTIONAL, and an absent section means the caller may not see
 * it — not that the figure is zero. The screen renders nothing for a missing
 * section rather than a row of zeros, because a zero would be a claim about the
 * business and the absence is a fact about permissions.
 */
export const dashboardSchema = z.object({
  period: periodSchema,
  comparedTo: periodSchema,
  generatedAt: z.string(),

  sales: z
    .object({
      kpi: salesKpiSchema,
      orders: comparisonSchema,
      subtotalPaise: comparisonSchema,
      units: comparisonSchema,
    })
    .optional(),
  purchases: z
    .object({
      kpi: purchaseKpiSchema,
      receivedUnits: comparisonSchema,
      receivedSubtotalPaise: comparisonSchema,
    })
    .optional(),
  inventory: inventorySummarySchema.optional(),
  products: productKpiSchema.optional(),
  customers: customerKpiSchema.optional(),
});

export type Comparison = z.infer<typeof comparisonSchema>;
export type Dashboard = z.infer<typeof dashboardSchema>;

/* -------------------------------------------------------------------------- */
/* Activity                                                                   */
/* -------------------------------------------------------------------------- */

export const activityTypeSchema = z.enum([
  'SALE_FULFILLED',
  'SALE_RETURNED',
  'PURCHASE_RECEIVED',
  'STOCK_ADJUSTED',
  'STOCK_TRANSFERRED',
  'STOCK_IN',
  'STOCK_OUT',
]);

export const activityEntrySchema = z.object({
  id: z.string(),
  type: activityTypeSchema,
  at: z.string(),
  title: z.string(),
  description: z.string(),
  referenceType: z.enum(['SALE', 'PURCHASE_ORDER', 'INVENTORY_MOVEMENT']),
  /** Null when there is no screen to open. The row simply does not navigate. */
  referenceId: z.string().nullable(),
  performedBy: z.object({ id: z.string(), name: z.string() }).nullable(),
  /** Signed unit change, or null where none applies. */
  units: z.number().int().nullable(),
});

export type ActivityType = z.infer<typeof activityTypeSchema>;
export type ActivityEntry = z.infer<typeof activityEntrySchema>;

export const ACTIVITY_KINDS = ['SALE', 'PURCHASE', 'INVENTORY'] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

export const ACTIVITY_KIND_LABEL: Readonly<Record<ActivityKind, string>> = {
  SALE: 'Sales',
  PURCHASE: 'Purchases',
  INVENTORY: 'Stock',
};
