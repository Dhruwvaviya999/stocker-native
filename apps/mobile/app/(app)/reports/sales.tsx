import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { RefreshControl, View } from 'react-native';

import { RefreshNotice, StaleNotice } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { Card, Text } from '@/components/ui';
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
  RankingList,
  ReportSection,
  TrendChart,
  useSalesSummary,
  useSalesTrend,
  useTopCustomers,
  useTopProducts,
  type RankingRow,
  type ReportRange,
} from '@/features/reports';
import { useReliableQuery } from '@/lib/query';
import { useThemeColors } from '@/lib/theme';

const RANKING_LIMIT = 8;

/**
 * The sales report.
 *
 * SCANNABLE TOP TO BOTTOM: the headline figures, then the shape over time, then
 * who and what produced them. Somebody can stop reading at any point and have a
 * complete, smaller answer.
 *
 * GROSS AND RETURNS ARE SHOWN SEPARATELY, never netted into one figure called
 * revenue. "Sales after returns" appears under its own name because that is
 * exactly what it is — see `apps/api/docs/reports.md`.
 */
export default function SalesReportScreen() {
  const router = useRouter();
  const colors = useThemeColors();
  const [range, setRange] = useState<ReportRange>(() => defaultRange());

  const summary = useSalesSummary(range);
  const trend = useSalesTrend(range);
  const products = useTopProducts(range, { groupBy: 'product', limit: RANKING_LIMIT });
  const customers = useTopCustomers(range, { sortBy: 'subtotal', limit: RANKING_LIMIT });

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/');
  };

  const refreshing =
    summary.isRefetching || trend.isRefetching || products.isRefetching || customers.isRefetching;

  const refetchAll = useCallback(async () => {
    await Promise.all([
      summary.refetch(),
      trend.refetch(),
      products.refetch(),
      customers.refetch(),
    ]);
  }, [summary, trend, products, customers]);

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
      values: [point.salesSubtotalPaise],
    }));
  }, [trend.data]);

  const productRows = useMemo<RankingRow[]>(() => {
    if (products.data === undefined) return [];
    return products.data.rows.map((row) => ({
      id: row.productId ?? row.articleNo,
      title: row.articleName === '' ? row.articleNo : row.articleName,
      subtitle: row.articleNo,
      primary: `${formatCount(row.unitsSold)} sold`,
      secondary: formatCompactPaise(row.salesSubtotalPaise),
      ...(row.unitsReturned > 0
        ? { caution: `${formatCount(row.unitsReturned)} returned` }
        : {}),
      ...(row.productId === null
        ? {}
        : {
            onPress: () =>
              router.push({ pathname: '/products/[id]', params: { id: row.productId! } }),
          }),
    }));
  }, [products.data, router]);

  const customerRows = useMemo<RankingRow[]>(() => {
    if (customers.data === undefined) return [];
    return customers.data.rows.map((row) => ({
      id: row.customerId,
      title: row.name,
      subtitle: row.phone ?? `${formatCount(row.orders)} order${row.orders === 1 ? '' : 's'}`,
      primary: formatCompactPaise(row.salesSubtotalPaise),
      secondary: `${formatCount(row.unitsPurchased)} units`,
      onPress: () =>
        router.push({ pathname: '/customers/[id]', params: { id: row.customerId } }),
    }));
  }, [customers.data, router]);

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
        <Header title="Sales report" onBack={goBack} />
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
          title="Fulfilled sales"
          subtitle="Measured when the goods left, not when the sale was written"
          isPending={summary.isPending}
          isError={summary.isError}
          error={summary.error}
          onRetry={() => void summary.refetch()}
        >
          {kpi === undefined ? null : (
            <>
              <KpiGrid>
                <KpiCard
                  label="Sales subtotal"
                  value={formatCompactPaise(kpi.salesSubtotalPaise)}
                  detail={`${formatCount(kpi.fulfilledOrders)} sale${kpi.fulfilledOrders === 1 ? '' : 's'}`}
                />
                <KpiCard
                  label="Units sold"
                  value={formatCount(kpi.unitsSold)}
                  detail={`${formatCount(kpi.walkInOrders)} walk-in`}
                />
                <KpiCard
                  label="Average sale"
                  value={formatPaise(kpi.averageOrderValuePaise)}
                  detail="Subtotal / sales"
                />
                <KpiCard
                  label="Returned"
                  value={formatCompactPaise(kpi.returnedSubtotalPaise)}
                  detail={`${formatCount(kpi.returnedOrders)} sale${kpi.returnedOrders === 1 ? '' : 's'}, ${formatCount(kpi.returnedUnits)} units`}
                />
              </KpiGrid>

              {/*
                Stated in full rather than folded into a headline number.
                "Sales subtotal" is what was charged; "after returns" is that
                minus what came back. Neither is revenue, and neither pretends
                to be.
              */}
              <Card padding="md" className="gap-1">
                <View className="flex-row items-center justify-between">
                  <Text variant="bodySm" tone="muted">
                    Sales after returns
                  </Text>
                  <Text variant="body" weight="semibold">
                    {formatPaise(kpi.salesAfterReturnsPaise)}
                  </Text>
                </View>
                <Text variant="caption" tone="subtle">
                  Returns are counted in the period they happened, which may not be the period
                  the sale was made in. This figure can be negative.
                </Text>
              </Card>
            </>
          )}
        </ReportSection>

        <ReportSection
          title="Trend"
          isPending={trend.isPending}
          isError={trend.isError}
          error={trend.error}
          onRetry={() => void trend.refetch()}
          isEmpty={trendPoints.every((point) => point.values[0] === 0)}
          emptyIcon="trending-up-outline"
          emptyTitle="No sales in this period"
          emptyDescription="Choose a longer period, or fulfil a sale to see it appear here."
        >
          <Card padding="md">
            <TrendChart
              label="Sales subtotal over time"
              points={trendPoints}
              series={[{ key: 'sales', label: 'Sales', color: colors.primary }]}
              formatValue={formatCompactPaise}
            />
          </Card>
        </ReportSection>

        <ReportSection
          title="Top products"
          subtitle="Ranked by units sold; returns shown alongside, not subtracted"
          isPending={products.isPending}
          isError={products.isError}
          error={products.error}
          onRetry={() => void products.refetch()}
          isEmpty={productRows.length === 0}
          emptyIcon="cube-outline"
          emptyTitle="Nothing sold in this period"
        >
          <RankingList rows={productRows} />
        </ReportSection>

        <ReportSection
          title="Top customers"
          subtitle="Ranked by sales subtotal"
          isPending={customers.isPending}
          isError={customers.isError}
          error={customers.error}
          onRetry={() => void customers.refetch()}
          isEmpty={customerRows.length === 0}
          emptyIcon="people-outline"
          emptyTitle="No named customers in this period"
          emptyDescription="Sales recorded without a customer are counted, but cannot be ranked."
        >
          <RankingList rows={customerRows} />
        </ReportSection>

        {/*
          The ranking's honest footnote. Walk-in sales are real sales that no
          customer can be ranked for, and without this line their money would
          simply be missing from the list above with no explanation.
        */}
        {customers.data === undefined || customers.data.walkInOrders === 0 ? null : (
          <Card padding="md" className="gap-1">
            <Text variant="bodySm" weight="medium">
              {formatCount(customers.data.walkInOrders)} walk-in sale
              {customers.data.walkInOrders === 1 ? '' : 's'}
            </Text>
            <Text variant="caption" tone="subtle">
              Worth {formatPaise(customers.data.walkInSubtotalPaise)}. Not attributable to a
              named customer, so they are excluded from the ranking above.
            </Text>
          </Card>
        )}
      </View>
    </Screen>
  );
}
