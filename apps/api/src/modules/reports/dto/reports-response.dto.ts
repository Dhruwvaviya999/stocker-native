import type { SizeType } from '@/modules/catalog/enums/size-type.enum';
import type { InventoryLocation } from '@/modules/inventory/enums/inventory-location.enum';
import type { MovementType } from '@/modules/inventory/enums/movement-type.enum';

import type { ReportBucket } from '../report-period';

/**
 * Outbound shapes for the reporting API.
 *
 * Type-only, like every other response module here, and every projection is an
 * explicit field-by-field copy — a field added to a schema later stays invisible
 * to clients until somebody lists it here. No raw document ever leaves.
 *
 * NAMING IS PART OF THE CONTRACT. Every money field is `...Paise` and holds an
 * integer. Nothing is called `revenue`, `profit`, `margin` or `value` on its
 * own, because this application has no cost-accounting model and a field called
 * `netRevenue` would be read as one by the first person to see it. What exists
 * is `salesSubtotalPaise`: the sum of what was charged on the lines of sales
 * that were fulfilled. That is a real, checkable number. Revenue is not.
 *
 * @see docs/reports.md for the definition of every metric below.
 */

/** The interval a figure was computed over. Echoed back on every response. */
export interface PeriodView {
  /** ISO-8601, inclusive. */
  from: string;
  /** ISO-8601, EXCLUSIVE. */
  to: string;
  /** Minutes added to UTC for the local calendar this period was built in. */
  tzOffsetMinutes: number;
}

/* -------------------------------------------------------------------------- */
/* Sales                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * What was sold in a period.
 *
 * MEASURED ON `fulfillment.at` — when the goods actually left — not on when the
 * sale was drafted or dated. A sale drafted on Friday and handed over on Monday
 * is Monday's.
 *
 * INCLUDES SALES THAT WERE LATER RETURNED. A sale fulfilled on the 3rd and
 * returned on the 10th was a real sale on the 3rd, and the alternative is a
 * report whose past changes: run it on the 5th and the 3rd shows the sale, run
 * it again on the 11th and the sale has vanished from a day that is over.
 * Returns are reported separately below, and subtracted only where the field
 * name says so.
 */
export interface SalesKpiView {
  /** Sales whose goods left during the period. */
  fulfilledOrders: number;
  /** Units on those sales. */
  unitsSold: number;
  /** Sum of `quantity x unitSellingPricePaise` over their lines. NOT revenue. */
  salesSubtotalPaise: number;
  /** `salesSubtotalPaise / fulfilledOrders`, whole paise. Zero when there were none. */
  averageOrderValuePaise: number;

  /** Sales whose goods came BACK during the period, on `returnRecord.at`. */
  returnedOrders: number;
  returnedUnits: number;
  returnedSubtotalPaise: number;

  /**
   * `salesSubtotalPaise - returnedSubtotalPaise`.
   *
   * CAN BE NEGATIVE, and that is correct rather than a bug: a return processed
   * this week against a sale fulfilled last month subtracts from this week
   * without ever having added to it. Presented as "sales after returns" and
   * never as revenue.
   */
  salesAfterReturnsPaise: number;

  /** Fulfilled sales with no customer on them. A real category, not missing data. */
  walkInOrders: number;
}

/** One point on a sales trend. `bucketStart` is inclusive; the bucket is half-open. */
export interface SalesTrendPointView {
  bucketStart: string;
  orders: number;
  units: number;
  salesSubtotalPaise: number;
}

export interface SalesTrendView {
  period: PeriodView;
  bucket: ReportBucket;
  points: SalesTrendPointView[];
}

/* -------------------------------------------------------------------------- */
/* Purchases                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * What was bought in a period, kept in two clearly separated halves.
 *
 * ORDERED is a commitment: purchase orders dated in the period that were
 * actually placed with a supplier. RECEIVED is a fact: goods that physically
 * arrived and went into stock.
 *
 * They are NOT interchangeable and are never added together. An order placed in
 * March and delivered in April is March's commitment and April's arrival, and a
 * report that mixed them would double-count it or lose it depending on which
 * month you asked about.
 */
export interface PurchaseKpiView {
  ordered: {
    /** Purchase orders with `orderDate` in the period, excluding drafts and cancellations. */
    orders: number;
    units: number;
    subtotalPaise: number;
  };
  received: {
    /** Delivery notes recorded in the period, on `receivedAt`. */
    receipts: number;
    /** Units that actually entered stock. */
    units: number;
    /** Sum of `quantity x unitPurchasePricePaise` on the received lines. */
    subtotalPaise: number;
    /** `subtotalPaise / receipts`, whole paise. Zero when there were none. */
    averageReceiptValuePaise: number;
  };
}

export interface PurchaseTrendPointView {
  bucketStart: string;
  receipts: number;
  units: number;
  purchaseSubtotalPaise: number;
}

export interface PurchaseTrendView {
  period: PeriodView;
  bucket: ReportBucket;
  points: PurchaseTrendPointView[];
}

/* -------------------------------------------------------------------------- */
/* Overview comparison                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Sales and purchases on one axis.
 *
 * THE DIFFERENCE BETWEEN THESE TWO SERIES IS NOT PROFIT and there is deliberately
 * no field holding it. Taxes are not modelled, operating costs are not modelled,
 * cost of goods sold is not modelled, and the two series are not even measured
 * against the same event — one is goods going out at their selling price, the
 * other is goods coming in at their purchase price, and the same pair of shoes
 * appears in both at different times. Subtracting them produces a number with no
 * meaning that would immediately be read as one.
 */
export interface OverviewTrendPointView {
  bucketStart: string;
  salesSubtotalPaise: number;
  purchaseSubtotalPaise: number;
}

export interface OverviewTrendView {
  period: PeriodView;
  bucket: ReportBucket;
  points: OverviewTrendPointView[];
}

/* -------------------------------------------------------------------------- */
/* Inventory                                                                  */
/* -------------------------------------------------------------------------- */

export interface LocationStockView {
  location: InventoryLocation;
  /** Rows in the inventory collection for this location, zero-quantity included. */
  positions: number;
  units: number;
  /** Share of `totalUnits`, one decimal place. Zero when there is no stock at all. */
  percentage: number;
}

/**
 * Current stock. NOT a period figure — this is what is on the shelves now.
 *
 * Read from the `inventory` collection, which is authoritative, and never
 * reconstructed by summing the movement ledger. The ledger explains how stock
 * got where it is; the inventory rows say where it is.
 *
 * THERE IS NO MONETARY VALUE HERE, deliberately. Valuing stock needs a costing
 * method — FIFO, weighted average, standard cost — and this application has
 * none. The ledger stores a `unitCostPaise` snapshot on purchase movements,
 * which is the raw material a future costing model would use, but multiplying
 * today's quantity by some purchase price would produce a number that looks like
 * an accounting figure and is not one.
 */
export interface InventorySummaryView {
  positions: number;
  totalUnits: number;
  byLocation: LocationStockView[];
  /** Rows sitting at exactly zero — stocked before, empty now. */
  zeroStockPositions: number;
  /** Distinct variants with at least one unit somewhere. */
  variantsWithStock: number;

  /* --- Reorder health (Phase 12) ---------------------------------------- */

  /**
   * Positions whose STORED state is LOW — at or below their reorder point but
   * not empty. Read from the field the alerting reads, never recomputed, so the
   * dashboard and the notifications can never tell different stories.
   */
  lowStockPositions: number;
  /**
   * Positions whose stored state is OUT_OF_STOCK.
   *
   * Overlaps `zeroStockPositions` by construction and is kept separate anyway:
   * that one is a raw count of empty rows, this one is the alerting state, and
   * a discrepancy between them is a signal worth being able to see rather than
   * a duplication worth collapsing.
   */
  outOfStockPositions: number;
  /**
   * How many positions have a reorder point at all.
   *
   * Published because `lowStockPositions: 0` is ambiguous without it: it means
   * "nothing is running out" only if somebody has said what running out means.
   * With this alongside it, a shop that has configured nothing can be told so
   * rather than shown a reassuring zero.
   */
  reorderPolicyPositions: number;
}

/** One movement type's contribution over a period. */
export interface MovementSummaryRowView {
  type: MovementType;
  /** Ledger entries of this type. */
  movements: number;
  /** Units moved, as a magnitude. Always positive, including for adjustments. */
  units: number;
  /**
   * Signed effect on stock: `+` added, `-` removed.
   *
   * For an ADJUSTMENT this is the stored quantity, which is already signed and
   * is the only type where the sign carries the meaning. For every other type
   * the sign comes from the type itself.
   */
  netUnits: number;
}

/**
 * Ledger activity over a period, by type.
 *
 * NOTE WHAT IS ABSENT: a single "total units moved". Summing every row would
 * count a transfer twice, because one transfer writes both a TRANSFER_OUT and a
 * TRANSFER_IN — the same pair of shoes, counted at both ends of its walk across
 * the yard. The named totals below each count one thing once.
 *
 * These are OPERATIONAL counts. They are not revenue and not cost; a movement
 * summary says how much stock moved, not what it was worth.
 */
export interface MovementSummaryView {
  period: PeriodView;
  rows: MovementSummaryRowView[];
  /** Units that entered the business on purchase receipts. */
  unitsReceived: number;
  /** Units that left on sales. */
  unitsIssued: number;
  /** Units that came back from customers (SALES_RETURN). */
  unitsReturned: number;
  /** Units sent back to suppliers (PURCHASE_RETURN). */
  unitsReturnedToSupplier: number;
  /** Units moved between locations, counted ONCE — the outbound leg only. */
  unitsTransferred: number;
  /** Signed net of every adjustment: positive found, negative written off. */
  netAdjustmentUnits: number;
}

export interface MovementTrendPointView {
  bucketStart: string;
  received: number;
  issued: number;
  /** Customer returns (SALES_RETURN). */
  returned: number;
  /** Returns to suppliers (PURCHASE_RETURN). */
  returnedToSupplier: number;
  /** Signed. */
  adjusted: number;
}

export interface MovementTrendView {
  period: PeriodView;
  bucket: ReportBucket;
  points: MovementTrendPointView[];
}

/** A variant and where its stock sits. Used by the inventory report's top list. */
export interface StockedVariantView {
  variantId: string;
  productId: string | null;
  articleNo: string;
  articleName: string;
  sku: string;
  size?: string;
  color?: string;
  /** BIG or SMALL; a legacy variant without one reads as BIG. */
  sizeType: SizeType;
  units: number;
  byLocation: { location: InventoryLocation; units: number }[];
}

/* -------------------------------------------------------------------------- */
/* Rankings                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * One row of a top-selling ranking.
 *
 * `variantId` is null when the ranking is grouped by product, and `sku`/`size`/
 * `color` are absent for the same reason — a product-level row is an article,
 * not one of its sizes.
 */
export interface TopProductRowView {
  productId: string | null;
  variantId: string | null;
  articleNo: string;
  articleName: string;
  sku?: string;
  size?: string;
  color?: string;
  /** Present on variant rows only, like `sku`. */
  sizeType?: SizeType;
  /** GROSS units on fulfilled sales in the period. What the ranking is ordered by. */
  unitsSold: number;
  /** GROSS line value on those sales. */
  salesSubtotalPaise: number;
  /**
   * Units of this item on sales RETURNED in the period.
   *
   * Reported beside the gross figure rather than subtracted from it, for the
   * same reason the sales KPI keeps the two apart: netting silently would hide
   * the one fact somebody restocking most needs. A line reading "42 sold, 30
   * returned" is a different buying decision from "12 sold", and only one of
   * them is visible if the ranking does the subtraction on your behalf.
   *
   * Note this is NOT necessarily returns OF the sales counted above: a return
   * processed this month against a sale from last month lands here while its
   * sale does not. Both figures are period figures, measured on their own event.
   */
  unitsReturned: number;
  /** `unitsSold - unitsReturned`. Can be negative, for the reason just given. */
  netUnits: number;
}

export interface TopProductsView {
  period: PeriodView;
  groupBy: 'product' | 'variant';
  sortBy: 'units' | 'subtotal';
  rows: TopProductRowView[];
}

/**
 * One row of a customer ranking.
 *
 * WALK-IN SALES ARE NOT HERE. A sale with no customer has no customer to rank,
 * and inventing a synthetic "Walk-in" row would put a customer in the list that
 * does not exist, cannot be opened, and would usually top it. The count of
 * walk-in sales is reported separately, as its own honest figure.
 */
export interface TopCustomerRowView {
  customerId: string;
  name: string;
  phone?: string;
  isActive: boolean;
  orders: number;
  unitsPurchased: number;
  salesSubtotalPaise: number;
}

export interface TopCustomersView {
  period: PeriodView;
  sortBy: 'orders' | 'subtotal' | 'units';
  rows: TopCustomerRowView[];
  /** Fulfilled sales in the period that had no customer, so the list is honest about what it omits. */
  walkInOrders: number;
  /**
   * What those walk-in sales came to.
   *
   * Without it the ranking cannot be reconciled: a client adding up the rows and
   * comparing the result to `salesSubtotalPaise` would find a shortfall and no
   * explanation for it. With it, the two account for the whole period.
   */
  walkInSubtotalPaise: number;
}

/* -------------------------------------------------------------------------- */
/* Products and customers                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Catalog counts.
 *
 * PRODUCTS AND VARIANTS ARE COUNTED SEPARATELY and never added. A catalog of 200
 * articles in 5 sizes each is 200 products and 1,000 variants; a single "1,200
 * items" would be meaningless.
 */
export interface ProductKpiView {
  activeProducts: number;
  activeVariants: number;
  /** Active products with at least one active variant holding stock somewhere. */
  productsWithStock: number;
  /** `activeProducts - productsWithStock`. Both halves are restricted to active. */
  productsWithoutStock: number;
  /** Products created during the period. */
  newProducts: number;
}

export interface CustomerKpiView {
  activeCustomers: number;
  /** Customers created during the period. */
  newCustomers: number;
  /** Distinct named customers with at least one sale fulfilled in the period. */
  customersWithPurchases: number;
  /** Fulfilled sales in the period with no customer attached. */
  walkInOrders: number;
  /** What those walk-in sales came to, so named and unnamed trade can be compared. */
  walkInSubtotalPaise: number;
}

/* -------------------------------------------------------------------------- */
/* Dashboard                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * A period figure alongside the same figure for the period before it.
 *
 * `changePercent` IS NULL WHEN THERE IS NO BASELINE. A period that follows a
 * period of zero has no percentage change — the honest answers are "up from
 * nothing" or "no previous-period baseline", and both are better than the
 * infinity that dividing by zero produces. The client renders the null as a
 * label rather than a number.
 */
export interface ComparisonView {
  current: number;
  previous: number;
  /** Percent change to one decimal place, or null when `previous` is zero. */
  changePercent: number | null;
}

/**
 * The morning screen.
 *
 * SECTIONS ARE OPTIONAL, and their absence is a permission answer rather than a
 * data answer. A caller holding `report:dashboard` but not `report:sales` gets a
 * response with no `sales` key at all — not a `sales` block full of zeros, which
 * would tell them the company sold nothing today. The client checks for the key
 * and hides the section.
 */
export interface DashboardView {
  period: PeriodView;
  /** The period this one is compared against: the same length, immediately before. */
  comparedTo: PeriodView;
  /** When the server computed this. Lets the client show an honest "updated" label. */
  generatedAt: string;

  sales?: {
    kpi: SalesKpiView;
    orders: ComparisonView;
    subtotalPaise: ComparisonView;
    units: ComparisonView;
  };
  purchases?: {
    kpi: PurchaseKpiView;
    receivedUnits: ComparisonView;
    receivedSubtotalPaise: ComparisonView;
  };
  inventory?: InventorySummaryView;
  products?: ProductKpiView;
  customers?: CustomerKpiView;
}

/* -------------------------------------------------------------------------- */
/* Activity                                                                   */
/* -------------------------------------------------------------------------- */

export type ActivityType =
  | 'SALE_FULFILLED'
  | 'SALE_RETURNED'
  | 'PURCHASE_RECEIVED'
  | 'STOCK_ADJUSTED'
  | 'STOCK_TRANSFERRED'
  | 'STOCK_IN'
  | 'STOCK_OUT';

/**
 * One normalised entry in the activity feed.
 *
 * NORMALISED, not raw. Three very different documents arrive here as one shape,
 * so the client renders one row component and no screen has to know that a sale
 * keeps its timestamp in `fulfillment.at` while a receipt keeps its in
 * `receivedAt`.
 *
 * `referenceType` and `referenceId` are what make a row TAPPABLE — they name a
 * route the client already has. A row whose target has no screen carries a null
 * id and simply does not navigate.
 */
export interface ActivityEntryView {
  /** Stable within a response; the source id, prefixed so two sources cannot collide. */
  id: string;
  type: ActivityType;
  /** ISO-8601, server time. Never the device's clock. */
  at: string;
  /** One line, already written. "Sale SO-2026-000042 fulfilled". */
  title: string;
  /** A second line with the detail. "12 units from Shop". */
  description: string;
  referenceType: 'SALE' | 'PURCHASE_ORDER' | 'INVENTORY_MOVEMENT';
  referenceId: string | null;
  performedBy: { id: string; name: string } | null;
  /** Signed unit change where one applies, for a compact +/- badge. Null where it does not. */
  units: number | null;
}
