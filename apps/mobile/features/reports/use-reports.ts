/**
 * React bindings for the reports.
 *
 * ONE HOOK PER REPORT, and every one of them is keyed by company AND period. A
 * cache entry that ignored the range would show September's figures under an
 * August heading — plausible, and wrong.
 *
 * SECTIONS FETCH INDEPENDENTLY. The dashboard does not pull one enormous payload
 * with every chart and every activity row in it; it composes several targeted
 * queries, so a slow ranking does not hold up the KPI cards and a failed
 * activity feed does not blank the stock summary. That is what makes the
 * section-level loading and error states in `ReportSection` possible.
 *
 * NO POLLING. Reports are refreshed by pulling down, by returning to the screen,
 * and by the mutations that actually change them — see `useReportInvalidation`.
 * A dashboard that refetched every few seconds would spend a phone's battery to
 * tell somebody nothing changed.
 */

import {
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useCallback } from 'react';

import type { RequestOptions } from '@/lib/api';
import { reportKeys } from '@/lib/query';
import { useActiveCompanyId } from '@/store/company-store';

import {
  fetchActivity,
  fetchCustomerSummary,
  fetchDashboard,
  fetchInventorySummary,
  fetchMovementSummary,
  fetchMovementTrend,
  fetchOverviewTrend,
  fetchProductSummary,
  fetchPurchaseSummary,
  fetchPurchaseTrend,
  fetchSalesSummary,
  fetchSalesTrend,
  fetchTopCustomers,
  fetchTopProducts,
  fetchTopStocked,
  type Page,
  type TopCustomersQuery,
  type TopProductsQuery,
} from './api';
import { rangeKey, type ReportRange } from './period';
import type {
  ActivityEntry,
  ActivityKind,
  CustomerKpi,
  Dashboard,
  InventorySummary,
  MovementSummary,
  MovementTrend,
  OverviewTrend,
  ProductKpi,
  PurchaseKpi,
  PurchaseTrend,
  SalesKpi,
  SalesTrend,
  StockedVariant,
  TopCustomers,
  TopProducts,
} from './types';

/**
 * How long a report stays fresh before a remount refetches it.
 *
 * A minute, not zero. Business figures do not move second to second, and a
 * dashboard that refetched every time somebody switched tabs and came back would
 * make the app feel busy without telling them anything new. Pull-to-refresh is
 * always available for the moment they want to be certain.
 */
const REPORT_STALE_TIME = 60_000;

/**
 * `fetch` takes the request options rather than closing over nothing, so every
 * report query is cancellable.
 *
 * That matters more here than anywhere else in the app: the period picker
 * changes the query key on every tap, and a user sweeping through "7 days, 30
 * days, this month, last month" would otherwise leave four server-side
 * aggregations running against a screen showing the fifth.
 */
function useReportQuery<TData>(
  report: string,
  scope: unknown,
  fetch: (options: RequestOptions) => Promise<TData>,
  enabled = true,
): UseQueryResult<TData, Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: reportKeys.view(companyId ?? 'none', report, scope),
    queryFn: ({ signal }) => fetch({ signal }),
    staleTime: REPORT_STALE_TIME,
    enabled: companyId !== null && enabled,
  });
}

/* -------------------------------------------------------------------------- */
/* Dashboard                                                                  */
/* -------------------------------------------------------------------------- */

export function useDashboard(range: ReportRange): UseQueryResult<Dashboard, Error> {
  return useReportQuery('dashboard', rangeKey(range), (options) => fetchDashboard(range, options));
}

/* -------------------------------------------------------------------------- */
/* Sales                                                                      */
/* -------------------------------------------------------------------------- */

export function useSalesSummary(range: ReportRange): UseQueryResult<SalesKpi, Error> {
  return useReportQuery('sales-summary', rangeKey(range), (options) => fetchSalesSummary(range, options));
}

/**
 * `enabled: false` means DO NOT ASK.
 *
 * The dashboard hides sections the caller may not see, but hiding them at render
 * time still pays for the request — and every one of those requests comes back
 * 403, so a screen that renders nothing would be sitting on a set of permission
 * errors it never shows. Gating the query is the honest version of hiding it.
 */
export interface ReportQueryOptions {
  enabled?: boolean;
}

export function useSalesTrend(
  range: ReportRange,
  options: ReportQueryOptions = {},
): UseQueryResult<SalesTrend, Error> {
  return useReportQuery(
    'sales-trend',
    rangeKey(range),
    (options) => fetchSalesTrend(range, options),
    options.enabled ?? true,
  );
}

/* -------------------------------------------------------------------------- */
/* Purchases                                                                  */
/* -------------------------------------------------------------------------- */

export function usePurchaseSummary(range: ReportRange): UseQueryResult<PurchaseKpi, Error> {
  return useReportQuery('purchase-summary', rangeKey(range), (options) => fetchPurchaseSummary(range, options));
}

export function usePurchaseTrend(range: ReportRange): UseQueryResult<PurchaseTrend, Error> {
  return useReportQuery('purchase-trend', rangeKey(range), (options) => fetchPurchaseTrend(range, options));
}

export function useOverviewTrend(range: ReportRange): UseQueryResult<OverviewTrend, Error> {
  return useReportQuery('overview-trend', rangeKey(range), (options) => fetchOverviewTrend(range, options));
}

/* -------------------------------------------------------------------------- */
/* Rankings                                                                   */
/* -------------------------------------------------------------------------- */

export function useTopProducts(
  range: ReportRange,
  options: TopProductsQuery & ReportQueryOptions = {},
): UseQueryResult<TopProducts, Error> {
  const { enabled = true, ...query } = options;

  // The options are part of the scope: grouping by product and by variant are
  // two different answers and must not share an entry.
  return useReportQuery(
    'top-products',
    { range: rangeKey(range), ...query },
    (options) => fetchTopProducts(range, query, options),
    enabled,
  );
}

export function useTopCustomers(
  range: ReportRange,
  options: TopCustomersQuery & ReportQueryOptions = {},
): UseQueryResult<TopCustomers, Error> {
  const { enabled = true, ...query } = options;

  return useReportQuery(
    'top-customers',
    { range: rangeKey(range), ...query },
    (options) => fetchTopCustomers(range, query, options),
    enabled,
  );
}

/* -------------------------------------------------------------------------- */
/* Inventory                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Current stock. NOT keyed by period, because it has none — the endpoint
 * describes the shelves now, and asking it for last Tuesday is refused rather
 * than quietly answered with today's figures.
 */
export function useInventorySummary(): UseQueryResult<InventorySummary, Error> {
  // Wrapped rather than passed directly: React Query calls a query function
  // with its own context object, and a fetcher handed that as its first
  // argument would silently receive it the day it grows a parameter.
  return useReportQuery('inventory-summary', 'current', (options) => fetchInventorySummary(options));
}

export function useTopStocked(): UseQueryResult<StockedVariant[], Error> {
  return useReportQuery('top-stocked', 'current', (options) => fetchTopStocked(options));
}

export function useMovementSummary(range: ReportRange): UseQueryResult<MovementSummary, Error> {
  return useReportQuery('movement-summary', rangeKey(range), (options) => fetchMovementSummary(range, options));
}

export function useMovementTrend(range: ReportRange): UseQueryResult<MovementTrend, Error> {
  return useReportQuery('movement-trend', rangeKey(range), (options) => fetchMovementTrend(range, options));
}

/* -------------------------------------------------------------------------- */
/* Catalog and customers                                                      */
/* -------------------------------------------------------------------------- */

export function useProductSummary(range: ReportRange): UseQueryResult<ProductKpi, Error> {
  return useReportQuery('product-summary', rangeKey(range), (options) => fetchProductSummary(range, options));
}

export function useCustomerSummary(range: ReportRange): UseQueryResult<CustomerKpi, Error> {
  return useReportQuery('customer-summary', rangeKey(range), (options) => fetchCustomerSummary(range, options));
}

/* -------------------------------------------------------------------------- */
/* Activity                                                                   */
/* -------------------------------------------------------------------------- */

export interface ActivityOptions extends ReportQueryOptions {
  page?: number;
  limit?: number;
  kind?: ActivityKind | undefined;
}

export function useActivity(
  range: ReportRange,
  options: ActivityOptions = {},
): UseQueryResult<Page<ActivityEntry>, Error> {
  const page = options.page ?? 1;
  const limit = options.limit ?? 20;
  const kind = options.kind;

  return useReportQuery(
    'activity',
    { range: rangeKey(range), page, limit, kind },
    (options) => fetchActivity(range, { page, limit, kind }, options),
    options.enabled ?? true,
  );
}

/* -------------------------------------------------------------------------- */
/* Invalidation                                                               */
/* -------------------------------------------------------------------------- */

/** The report families a given kind of change actually moves. */
const AFFECTED: Readonly<Record<ReportImpact, readonly string[]>> = {
  /*
   * A sale that moved stock. Its money changes the sales reports, its units
   * change stock, and it appears in the feed.
   *
   * NOT the purchase reports: nothing about buying changed. Invalidating them
   * too would be one line shorter and would refetch two charts to show the same
   * numbers back.
   */
  sale: [
    'dashboard',
    'sales-summary',
    'sales-trend',
    'overview-trend',
    'top-products',
    'top-customers',
    'customer-summary',
    'inventory-summary',
    'top-stocked',
    'movement-summary',
    'movement-trend',
    'product-summary',
    'activity',
  ],
  /** A delivery. Purchases and stock, not sales. */
  purchase: [
    'dashboard',
    'purchase-summary',
    'purchase-trend',
    'overview-trend',
    'inventory-summary',
    'top-stocked',
    'movement-summary',
    'movement-trend',
    'product-summary',
    'activity',
  ],
  /**
   * A manual stock operation — adjustment, transfer, hand-keyed in or out.
   * Stock and the ledger move; no money changes hands, so no sales or purchase
   * figure is touched.
   */
  stock: [
    'dashboard',
    'inventory-summary',
    'top-stocked',
    'movement-summary',
    'movement-trend',
    'product-summary',
    'activity',
  ],
};

export type ReportImpact = 'sale' | 'purchase' | 'stock';

/**
 * Marks the reports a mutation has just made out of date.
 *
 * TARGETED, not wholesale. Invalidating the whole `reports` subtree after every
 * mutation would be simpler and would refetch a dozen aggregations to change two
 * of them — on a phone, over somebody's mobile data.
 *
 * Called from the feature modules that own the mutations, so this file has no
 * knowledge of sales or purchasing beyond the three shapes of impact above.
 */
export function invalidateReportsAfter(
  client: QueryClient,
  companyId: string,
  impact: ReportImpact,
): Promise<void[]> {
  return Promise.all(
    AFFECTED[impact].map((report) =>
      client.invalidateQueries({ queryKey: reportKeys.family(companyId, report) }),
    ),
  );
}

/** The same, as a hook, for components that hold the client already. */
export function useReportInvalidation(): (impact: ReportImpact) => Promise<void> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId();

  return useCallback(
    async (impact: ReportImpact) => {
      if (companyId === null) return;
      await invalidateReportsAfter(client, companyId, impact);
    },
    [client, companyId],
  );
}
