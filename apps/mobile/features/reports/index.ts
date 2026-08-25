/**
 * Public surface of the reports feature.
 *
 * Screens import from here; nothing outside this folder reaches into its files
 * directly. `api.ts` is exported for its query types, not so a screen can call
 * it — every read goes through the hooks, which own the cache keys.
 */

export { ActivityList } from './activity-list';
export type { ActivityListProps } from './activity-list';

export { DistributionBar } from './distribution-bar';
export type { DistributionBarProps } from './distribution-bar';

export {
  formatBucketFull,
  formatBucketLabel,
  formatChange,
  formatCompactPaise,
  formatCount,
  formatFreshness,
  formatSigned,
} from './format';
export type { ChangeLabel, ChangeTone } from './format';

export { KpiCard, KpiCardSkeleton, KpiGrid } from './kpi-card';
export type { KpiCardProps } from './kpi-card';

export {
  customRange,
  defaultRange,
  describeRange,
  deviceOffsetMinutes,
  PRESET_CHIPS,
  PRESET_LABEL,
  RANGE_PRESETS,
  rangeKey,
  rangeParams,
  resolvePreset,
} from './period';
export type { RangePreset, ReportRange } from './period';

export { PeriodPicker } from './period-picker';
export type { PeriodPickerProps } from './period-picker';

export { RankingList } from './ranking-list';
export type { RankingListProps, RankingRow } from './ranking-list';

export { ReportSection } from './report-section';
export type { ReportSectionProps } from './report-section';

export { getReportErrorMessage, isRetryable } from './reports-errors';

export { TrendChart } from './trend-chart';
export type { TrendChartProps, TrendPoint, TrendSeries } from './trend-chart';

export { ACTIVITY_KIND_LABEL, ACTIVITY_KINDS } from './types';
export type {
  ActivityEntry,
  ActivityKind,
  ActivityType,
  Comparison,
  CustomerKpi,
  Dashboard,
  InventorySummary,
  LocationStock,
  MovementSummary,
  MovementSummaryRow,
  MovementTrend,
  OverviewTrend,
  Period,
  ProductKpi,
  PurchaseKpi,
  PurchaseTrend,
  PurchaseTrendPoint,
  ReportBucket,
  SalesKpi,
  SalesTrend,
  SalesTrendPoint,
  StockedVariant,
  TopCustomerRow,
  TopCustomers,
  TopProductRow,
  TopProducts,
} from './types';

export {
  invalidateReportsAfter,
  useActivity,
  useCustomerSummary,
  useDashboard,
  useInventorySummary,
  useMovementSummary,
  useMovementTrend,
  useOverviewTrend,
  useProductSummary,
  usePurchaseSummary,
  usePurchaseTrend,
  useReportInvalidation,
  useSalesSummary,
  useSalesTrend,
  useTopCustomers,
  useTopProducts,
  useTopStocked,
} from './use-reports';
export type { ActivityOptions, ReportImpact } from './use-reports';
