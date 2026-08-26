import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { RefreshControl, View } from 'react-native';

import { RefreshNotice, StaleNotice } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { Card, Divider, Text } from '@/components/ui';
import { formatPaise } from '@/features/catalog/money';
import {
  defaultRange,
  formatBucketFull,
  formatBucketLabel,
  formatCompactPaise,
  formatCount,
  KpiCard,
  KpiGrid,
  PeriodPicker,
  ReportSection,
  TrendChart,
  useOverviewTrend,
  usePurchaseSummary,
  usePurchaseTrend,
  type ReportRange,
} from '@/features/reports';
import { useReliableQuery } from '@/lib/query';
import { useThemeColors } from '@/lib/theme';

/**
 * The purchase report.
 *
 * TWO CLOCKS, SIDE BY SIDE AND LABELLED. "Ordered" is what was committed to a
 * supplier; "received" is what actually arrived. An order placed in March and
 * delivered in April belongs to both months in different senses, and a report
 * that merged them would be wrong whichever month you asked about.
 *
 * THERE IS NO PROFIT FIGURE HERE, and the comparison chart at the bottom
 * deliberately does not draw the gap between the two lines. The goods sold this
 * month were bought in earlier ones, no cost accounting exists, and a number
 * with no meaning would immediately be read as one.
 */
export default function PurchaseReportScreen() {
  const router = useRouter();
  const colors = useThemeColors();
  const [range, setRange] = useState<ReportRange>(() => defaultRange());

  const summary = usePurchaseSummary(range);
  const trend = usePurchaseTrend(range);
  const overview = useOverviewTrend(range);

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/');
  };

  const refreshing = summary.isRefetching || trend.isRefetching || overview.isRefetching;

  const refetchAll = useCallback(async () => {
    await Promise.all([summary.refetch(), trend.refetch(), overview.refetch()]);
  }, [summary, trend, overview]);

  /*
   * The shared reliability handle. It is what makes a pull-to-refresh with
   * no signal say "this is the last saved copy" instead of flashing an
   * error, and what puts the "last updated" line above figures that are no
   * longer live. Report data is deliberately KEPT while offline — a blank
   * screen is worse than an hour-old number that says how old it is.
   */
  const reliability = useReliableQuery({
    refetch: refetchAll,
    dataUpdatedAt: summary.dataUpdatedAt,
    hasData: summary.data !== undefined,
  });

  const trendPoints = useMemo(() => {
    if (trend.data === undefined) return [];
    return trend.data.points.map((point) => ({
      label: formatBucketLabel(point.bucketStart, trend.data.bucket),
      fullLabel: formatBucketFull(point.bucketStart, trend.data.bucket),
      values: [point.purchaseSubtotalPaise],
    }));
  }, [trend.data]);

  const overviewPoints = useMemo(() => {
    if (overview.data === undefined) return [];
    return overview.data.points.map((point) => ({
      label: formatBucketLabel(point.bucketStart, overview.data.bucket),
      fullLabel: formatBucketFull(point.bucketStart, overview.data.bucket),
      values: [point.salesSubtotalPaise, point.purchaseSubtotalPaise],
    }));
  }, [overview.data]);

  const kpi = summary.data;

  return (
    <Screen
      scroll
      padded={false}
      refreshControl={
        <RefreshControl
          refreshing={refreshing || reliability.refreshing}
          onRefresh={reliability.onRefresh}
          tintColor={colors.muted}
          colors={[colors.primary]}
          progressBackgroundColor={colors.surface}
        />
      }
    >
      <View className="px-gutter">
        <Header title="Purchase report" onBack={goBack} />
      </View>

      {reliability.showingSavedData ? (
        <StaleNotice updatedAt={reliability.updatedAt} className="px-gutter" />
      ) : null}

      {reliability.notice === null ? null : (
        <RefreshNotice message={reliability.notice} className="mx-gutter mt-2" />
      )}

      <View className="pt-3">
        <PeriodPicker value={range} onChange={setRange} />
      </View>

      <View className="gap-7 px-gutter pb-8 pt-4">
        <ReportSection
          title="Received"
          subtitle="Goods that actually arrived and went into stock"
          isPending={summary.isPending}
          isError={summary.isError}
          error={summary.error}
          onRetry={() => void summary.refetch()}
        >
          {kpi === undefined ? null : (
            <KpiGrid>
              <KpiCard
                label="Received value"
                value={formatCompactPaise(kpi.received.subtotalPaise)}
                detail={`${formatCount(kpi.received.receipts)} deliver${kpi.received.receipts === 1 ? 'y' : 'ies'}`}
              />
              <KpiCard
                label="Units in"
                value={formatCount(kpi.received.units)}
                detail={`Avg ${formatPaise(kpi.received.averageReceiptValuePaise)} per delivery`}
              />
            </KpiGrid>
          )}
        </ReportSection>

        <ReportSection
          title="Ordered"
          subtitle="Committed to a supplier in this period. Drafts and cancellations excluded"
          isPending={summary.isPending}
          isError={summary.isError}
          error={summary.error}
          onRetry={() => void summary.refetch()}
        >
          {kpi === undefined ? null : (
            <Card padding="md" className="gap-3">
              <View className="flex-row items-center justify-between">
                <Text variant="bodySm" tone="muted">
                  Order value
                </Text>
                <Text variant="body" weight="semibold">
                  {formatPaise(kpi.ordered.subtotalPaise)}
                </Text>
              </View>
              <Divider />
              <View className="flex-row items-center justify-between">
                <Text variant="bodySm" tone="muted">
                  Orders placed
                </Text>
                <Text variant="bodySm" weight="medium">
                  {formatCount(kpi.ordered.orders)}
                </Text>
              </View>
              <Divider />
              <View className="flex-row items-center justify-between">
                <Text variant="bodySm" tone="muted">
                  Units ordered
                </Text>
                <Text variant="bodySm" weight="medium">
                  {formatCount(kpi.ordered.units)}
                </Text>
              </View>
              {/* The one sentence that stops these two blocks reading as a
                  contradiction when they differ, which they usually will. */}
              <Text variant="caption" tone="subtle">
                Ordered and received are measured on different dates and are never added
                together. An order placed this month may arrive in the next one.
              </Text>
            </Card>
          )}
        </ReportSection>

        <ReportSection
          title="Deliveries over time"
          isPending={trend.isPending}
          isError={trend.isError}
          error={trend.error}
          onRetry={() => void trend.refetch()}
          isEmpty={trendPoints.every((point) => point.values[0] === 0)}
          emptyIcon="download-outline"
          emptyTitle="No deliveries in this period"
          emptyDescription="Receiving goods against a purchase order will show them here."
        >
          <Card padding="md">
            <TrendChart
              label="Received value over time"
              points={trendPoints}
              series={[{ key: 'purchases', label: 'Received', color: colors.primary }]}
              formatValue={formatCompactPaise}
            />
          </Card>
        </ReportSection>

        <ReportSection
          title="Sales against purchases"
          subtitle="Goods leaving at their selling price, goods arriving at their cost"
          isPending={overview.isPending}
          isError={overview.isError}
          error={overview.error}
          onRetry={() => void overview.refetch()}
          isEmpty={overviewPoints.every((point) => point.values.every((value) => value === 0))}
          emptyIcon="stats-chart-outline"
          emptyTitle="Nothing to compare in this period"
        >
          <Card padding="md" className="gap-3">
            <TrendChart
              label="Sales subtotal against purchase subtotal"
              points={overviewPoints}
              series={[
                { key: 'sales', label: 'Sales', color: colors.primary },
                // Neutral rather than a second hue: sales are the emphasis and
                // purchases are the context they are read against.
                { key: 'purchases', label: 'Purchases', color: colors.borderStrong },
              ]}
              formatValue={formatCompactPaise}
            />
            <Text variant="caption" tone="subtle">
              The gap between these is not profit. Stock sold this period was bought in earlier
              ones, and no tax, cost of goods or operating expense is modelled.
            </Text>
          </Card>
        </ReportSection>
      </View>
    </Screen>
  );
}
