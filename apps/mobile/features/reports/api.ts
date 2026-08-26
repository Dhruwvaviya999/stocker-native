/**
 * Transport for the reporting endpoints.
 *
 * READ-ONLY, entirely. Every function here is a GET, and there is no `apiPost`,
 * `apiPatch` or `apiDelete` import in this file — a report never changes
 * anything, and the absence of those imports is the cheapest possible way to
 * keep it that way.
 *
 * The active company travels on every request as `X-Company-Id`, attached
 * centrally by the axios interceptor. No function takes a company id.
 *
 * EVERY REQUEST CARRIES EXPLICIT UTC INSTANTS, computed from the device's own
 * calendar by `period.ts`. The API also accepts presets; the app does not use
 * that path, because "today" is a question about where the phone is.
 */

import type { Page } from '@/features/catalog/api';
import { apiGet, TIMEOUTS, type RequestOptions } from '@/lib/api';

import { rangeParams, type ReportRange } from './period';

/**
 * Every report request, on the reporting timeout.
 *
 * Reports are server-side aggregations over a date range, and on a real dataset
 * they legitimately take longer than a document read. Cutting one off at the
 * app-wide fifteen seconds would report a working server as a broken one, so
 * this is the one request class with more room — and it is applied HERE, once,
 * rather than at each of fifteen call sites where it would eventually be
 * forgotten.
 *
 * The caller's own `timeoutMs` still wins if it sets one.
 */
function reportRequest(options?: RequestOptions): RequestOptions {
  return {
    signal: options?.signal,
    timeoutMs: options?.timeoutMs ?? TIMEOUTS.report,
  };
}
import {
  activityEntrySchema,
  customerKpiSchema,
  dashboardSchema,
  inventorySummarySchema,
  movementSummarySchema,
  movementTrendSchema,
  overviewTrendSchema,
  paginationMetaSchema,
  periodSchema,
  productKpiSchema,
  purchaseKpiSchema,
  purchaseTrendSchema,
  salesKpiSchema,
  salesTrendSchema,
  stockedVariantSchema,
  topCustomersSchema,
  topProductsSchema,
  type ActivityEntry,
  type ActivityKind,
  type CustomerKpi,
  type Dashboard,
  type InventorySummary,
  type MovementSummary,
  type MovementTrend,
  type OverviewTrend,
  type ProductKpi,
  type PurchaseKpi,
  type PurchaseTrend,
  type SalesKpi,
  type SalesTrend,
  type StockedVariant,
  type TopCustomers,
  type TopProducts,
} from './types';
import { z } from 'zod';

const BASE = '/api/v1/reports';

export type { Page };

/**
 * `?from=...&to=...&tzOffsetMinutes=...` plus whatever the endpoint adds.
 *
 * `extra` is typed as a plain object rather than an indexed record so the option
 * interfaces can be passed straight in; the values come back as `unknown` and
 * an absent one is dropped rather than sent as the string "undefined".
 */
function query(range: ReportRange, extra: object = {}): string {
  const params = new URLSearchParams(rangeParams(range));
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null) params.set(key, String(value));
  }
  return `?${params.toString()}`;
}

/** The `{ period, kpi }` wrapper the summary endpoints share. */
function summaryOf<TSchema extends z.ZodType>(kpi: TSchema) {
  return z.object({ period: periodSchema, kpi });
}

/* -------------------------------------------------------------------------- */
/* Dashboard                                                                  */
/* -------------------------------------------------------------------------- */

export async function fetchDashboard(range: ReportRange, options?: RequestOptions): Promise<Dashboard> {
  const payload: unknown = await apiGet(`${BASE}/dashboard${query(range)}`, reportRequest(options));
  return dashboardSchema.parse(payload);
}

/* -------------------------------------------------------------------------- */
/* Sales                                                                      */
/* -------------------------------------------------------------------------- */

export async function fetchSalesSummary(range: ReportRange, options?: RequestOptions): Promise<SalesKpi> {
  const payload: unknown = await apiGet(`${BASE}/sales/summary${query(range)}`, reportRequest(options));
  return summaryOf(salesKpiSchema).parse(payload).kpi;
}

export async function fetchSalesTrend(range: ReportRange, options?: RequestOptions): Promise<SalesTrend> {
  const payload: unknown = await apiGet(`${BASE}/sales/trend${query(range)}`, reportRequest(options));
  return salesTrendSchema.parse(payload);
}

/* -------------------------------------------------------------------------- */
/* Purchases                                                                  */
/* -------------------------------------------------------------------------- */

export async function fetchPurchaseSummary(range: ReportRange, options?: RequestOptions): Promise<PurchaseKpi> {
  const payload: unknown = await apiGet(`${BASE}/purchases/summary${query(range)}`, reportRequest(options));
  return summaryOf(purchaseKpiSchema).parse(payload).kpi;
}

export async function fetchPurchaseTrend(range: ReportRange, options?: RequestOptions): Promise<PurchaseTrend> {
  const payload: unknown = await apiGet(`${BASE}/purchases/trend${query(range)}`, reportRequest(options));
  return purchaseTrendSchema.parse(payload);
}

export async function fetchOverviewTrend(range: ReportRange, options?: RequestOptions): Promise<OverviewTrend> {
  const payload: unknown = await apiGet(`${BASE}/overview/trend${query(range)}`, reportRequest(options));
  return overviewTrendSchema.parse(payload);
}

/* -------------------------------------------------------------------------- */
/* Rankings                                                                   */
/* -------------------------------------------------------------------------- */

export interface TopProductsQuery {
  groupBy?: 'product' | 'variant';
  sortBy?: 'units' | 'subtotal';
  limit?: number;
}

export async function fetchTopProducts(
  range: ReportRange,
  options: TopProductsQuery = {},
  request?: RequestOptions,
): Promise<TopProducts> {
  const payload: unknown = await apiGet(`${BASE}/products/top-selling${query(range, options)}`, reportRequest(request));
  return topProductsSchema.parse(payload);
}

export interface TopCustomersQuery {
  sortBy?: 'orders' | 'subtotal' | 'units';
  limit?: number;
}

export async function fetchTopCustomers(
  range: ReportRange,
  options: TopCustomersQuery = {},
  request?: RequestOptions,
): Promise<TopCustomers> {
  const payload: unknown = await apiGet(`${BASE}/customers/top${query(range, options)}`, reportRequest(request));
  return topCustomersSchema.parse(payload);
}

/* -------------------------------------------------------------------------- */
/* Inventory                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Current stock. TAKES NO RANGE, and must not be sent one — the endpoint
 * rejects a period rather than accepting and ignoring it, because there is no
 * stock history to report against.
 */
export async function fetchInventorySummary(options?: RequestOptions): Promise<InventorySummary> {
  const payload: unknown = await apiGet(`${BASE}/inventory/summary`, reportRequest(options));
  return inventorySummarySchema.parse(payload);
}

export async function fetchTopStocked(options?: RequestOptions): Promise<StockedVariant[]> {
  const payload: unknown = await apiGet(`${BASE}/inventory/top-stocked`, reportRequest(options));
  return z.object({ rows: z.array(stockedVariantSchema) }).parse(payload).rows;
}

export async function fetchMovementSummary(range: ReportRange, options?: RequestOptions): Promise<MovementSummary> {
  const payload: unknown = await apiGet(`${BASE}/inventory/movements-summary${query(range)}`, reportRequest(options));
  return movementSummarySchema.parse(payload);
}

export async function fetchMovementTrend(range: ReportRange, options?: RequestOptions): Promise<MovementTrend> {
  const payload: unknown = await apiGet(`${BASE}/inventory/movements-trend${query(range)}`, reportRequest(options));
  return movementTrendSchema.parse(payload);
}

/* -------------------------------------------------------------------------- */
/* Catalog and customers                                                      */
/* -------------------------------------------------------------------------- */

export async function fetchProductSummary(range: ReportRange, options?: RequestOptions): Promise<ProductKpi> {
  const payload: unknown = await apiGet(`${BASE}/products/summary${query(range)}`, reportRequest(options));
  return summaryOf(productKpiSchema).parse(payload).kpi;
}

export async function fetchCustomerSummary(range: ReportRange, options?: RequestOptions): Promise<CustomerKpi> {
  const payload: unknown = await apiGet(`${BASE}/customers/summary${query(range)}`, reportRequest(options));
  return summaryOf(customerKpiSchema).parse(payload).kpi;
}

/* -------------------------------------------------------------------------- */
/* Activity                                                                   */
/* -------------------------------------------------------------------------- */

export interface ActivityQuery {
  page: number;
  limit: number;
  kind?: ActivityKind | undefined;
}

export async function fetchActivity(
  range: ReportRange,
  options: ActivityQuery,
  request?: RequestOptions,
): Promise<Page<ActivityEntry>> {
  const payload: unknown = await apiGet(
    `${BASE}/activity${query(range, {
      page: options.page,
      limit: options.limit,
      kind: options.kind,
    })}`,
    reportRequest(request),
  );

  return z
    .object({ items: z.array(activityEntrySchema), meta: paginationMetaSchema })
    .parse(payload);
}
