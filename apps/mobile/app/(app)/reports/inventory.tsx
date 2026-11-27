import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { RefreshControl, View } from 'react-native';

import { RefreshNotice, StaleNotice } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { Card, Divider, Text } from '@/components/ui';
import { LOCATION_LABEL, MOVEMENT_TYPE_LABEL } from '@/features/inventory';
import {
  defaultRange,
  DistributionBar,
  formatBucketFull,
  formatBucketLabel,
  formatCount,
  formatSigned,
  KpiCard,
  KpiGrid,
  PeriodPicker,
  RankingList,
  ReportSection,
  TrendChart,
  useInventorySummary,
  useMovementSummary,
  useMovementTrend,
  useTopStocked,
  type RankingRow,
  type ReportRange,
} from '@/features/reports';
import { useReliableQuery } from '@/lib/query';
import { useThemeColors } from '@/lib/theme';
import { formatVariantLabel } from '@/features/catalog/variant-label';

/**
 * The inventory report.
 *
 * TWO KINDS OF FACT, kept visually apart. The top half is CURRENT STATE — what
 * is on the shelves right now, which has no date and takes no period. The bottom
 * half is what MOVED during the selected period. Mixing them is how somebody
 * reads "256 received" as a stock level.
 *
 * NO VALUATION. Pricing stock needs a costing method this application does not
 * have, and a plausible-looking rupee figure would be read as an accounting one.
 * See `apps/api/docs/reports.md`.
 */
export default function InventoryReportScreen() {
  const router = useRouter();
  const colors = useThemeColors();
  const [range, setRange] = useState<ReportRange>(() => defaultRange());

  const summary = useInventorySummary();
  const stocked = useTopStocked();
  const movements = useMovementSummary(range);
  const trend = useMovementTrend(range);

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/');
  };

  const refreshing =
    summary.isRefetching || stocked.isRefetching || movements.isRefetching || trend.isRefetching;

  const refetchAll = useCallback(async () => {
    await Promise.all([summary.refetch(), stocked.refetch(), movements.refetch(), trend.refetch()]);
  }, [summary, stocked, movements, trend]);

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
      values: [point.received, point.issued],
    }));
  }, [trend.data]);

  const stockedRows = useMemo<RankingRow[]>(() => {
    if (stocked.data === undefined) return [];
    return stocked.data.map((row) => {
      const attributes = formatVariantLabel(row);

      return {
        id: row.variantId,
        title:
          row.articleName === ''
            ? row.sku
            : `${row.articleName}${attributes === '' ? '' : ` · ${attributes}`}`,
        subtitle: row.byLocation
          .map((entry) => `${LOCATION_LABEL[entry.location]} ${String(entry.units)}`)
          .join(' · '),
        primary: formatCount(row.units),
        secondary: 'units',
        ...(row.productId === null
          ? {}
          : {
              onPress: () =>
                router.push({ pathname: '/products/[id]', params: { id: row.productId! } }),
            }),
      };
    });
  }, [stocked.data, router]);

  const current = summary.data;
  const moved = movements.data;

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
        <Header title="Inventory report" onBack={goBack} />
      </View>

      {reliability.showingSavedData ? (
        <StaleNotice updatedAt={reliability.updatedAt} className="px-gutter" />
      ) : null}

      {reliability.notice === null ? null : (
        <RefreshNotice message={reliability.notice} className="mx-gutter mt-2" />
      )}

      <View className="gap-7 px-gutter pb-4 pt-4">
        {/* ------------------------------------------------------------- */}
        {/* Current state — no period applies                             */}
        {/* ------------------------------------------------------------- */}

        <ReportSection
          title="On the shelves now"
          subtitle="Current stock. Not affected by the period below"
          isPending={summary.isPending}
          isError={summary.isError}
          error={summary.error}
          onRetry={() => void summary.refetch()}
        >
          {current === undefined ? null : (
            <>
              <DistributionBar byLocation={current.byLocation} totalUnits={current.totalUnits} />
              <KpiGrid>
                <KpiCard
                  label="Positions"
                  value={formatCount(current.positions)}
                  detail="Variant × location rows"
                />
                <KpiCard
                  label="Total units"
                  value={formatCount(current.totalUnits)}
                  detail="Everything on hand"
                />
                {/*
                  ============ THE TWO THAT LEAD SOMEWHERE ============
                  Every other figure on this screen reports a state. These two
                  are a to-do list, so they are the only ones that navigate —
                  straight into the low-stock view, already filtered.
                  ====================================================
                */}
                <KpiCard
                  label="Low stock"
                  value={formatCount(current.lowStockPositions)}
                  detail={
                    current.reorderPolicyPositions === 0
                      ? 'No reorder points set'
                      : `Watching ${formatCount(current.reorderPolicyPositions)}`
                  }
                  onPress={() => router.push('/inventory/low-stock')}
                />
                <KpiCard
                  label="Out of stock"
                  value={formatCount(current.outOfStockPositions)}
                  detail="Nothing on the shelf"
                  onPress={() => router.push('/inventory/low-stock')}
                />
                <KpiCard
                  label="At zero"
                  value={formatCount(current.zeroStockPositions)}
                  detail="Stocked before, empty now"
                />
              </KpiGrid>

              {/*
                Per-location totals, from the server's own aggregation. The bar
                above shows the SHAPE; a person planning a stock take needs the
                numbers.
              */}
              <View className="gap-1.5">
                {current.byLocation.map((row) => (
                  <View key={row.location} className="flex-row justify-between">
                    <Text variant="bodySm" tone="muted">
                      {LOCATION_LABEL[row.location]}
                    </Text>
                    <Text variant="bodySm" weight="medium">
                      {formatCount(row.positions)} position
                      {row.positions === 1 ? '' : 's'} · {formatCount(row.units)} units
                    </Text>
                  </View>
                ))}
              </View>
              {/* Said explicitly, because "3 at zero" and "12 with stock" look
                  contradictory until you know they count different things. */}
              <Text variant="caption" tone="subtle">
                {formatCount(current.variantsWithStock)} variant
                {current.variantsWithStock === 1 ? '' : 's'} hold stock somewhere. A variant can
                be empty at one location and stocked at another, so it counts in both figures.
              </Text>
            </>
          )}
        </ReportSection>

        <ReportSection
          title="Where the stock sits"
          subtitle="The variants holding the most units"
          isPending={stocked.isPending}
          isError={stocked.isError}
          error={stocked.error}
          onRetry={() => void stocked.refetch()}
          isEmpty={stockedRows.length === 0}
          emptyIcon="file-tray-outline"
          emptyTitle="No stock on hand"
          emptyDescription="Receive a delivery or book stock in to see it here."
        >
          <RankingList rows={stockedRows} />
        </ReportSection>
      </View>

      <Divider />

      <View className="pt-4">
        <PeriodPicker value={range} onChange={setRange} />
      </View>

      <View className="gap-7 px-gutter pb-8 pt-4">
        {/* ------------------------------------------------------------- */}
        {/* What moved — period applies                                    */}
        {/* ------------------------------------------------------------- */}

        <ReportSection
          title="What moved"
          subtitle="Ledger entries in the selected period"
          isPending={movements.isPending}
          isError={movements.isError}
          error={movements.error}
          onRetry={() => void movements.refetch()}
        >
          {moved === undefined ? null : (
            <>
              <KpiGrid>
                <KpiCard label="Units received" value={formatCount(moved.unitsReceived)} />
                <KpiCard label="Units issued" value={formatCount(moved.unitsIssued)} />
                <KpiCard label="Customer returns" value={formatCount(moved.unitsReturned)} />
                <KpiCard
                  label="Returned to supplier"
                  value={formatCount(moved.unitsReturnedToSupplier)}
                />
                <KpiCard
                  label="Transferred"
                  value={formatCount(moved.unitsTransferred)}
                  detail="Counted once, not at both ends"
                />
              </KpiGrid>

              <Card padding="none">
                {moved.rows.map((row, index) => (
                  <View key={row.type}>
                    {index === 0 ? null : <Divider />}
                    <View className="flex-row items-center gap-3 px-4 py-3">
                      <Text variant="bodySm" className="flex-1">
                        {MOVEMENT_TYPE_LABEL[row.type]}
                      </Text>
                      <Text variant="caption" tone="subtle">
                        {formatCount(row.movements)} entr
                        {row.movements === 1 ? 'y' : 'ies'}
                      </Text>
                      <Text variant="bodySm" weight="semibold" className="w-20 text-right">
                        {formatSigned(row.netUnits)}
                      </Text>
                    </View>
                  </View>
                ))}
              </Card>

              <Text variant="caption" tone="subtle">
                The figure on the right is the effect on stock. An adjustment carries its own
                sign, so a write-off of three reads as −3 rather than as three units moved.
              </Text>

              {/* Only shown when there is one, because "net adjustment 0" every
                  day trains people to stop reading the line. */}
              {moved.netAdjustmentUnits === 0 ? null : (
                <Card padding="md" className="gap-1">
                  <Text variant="bodySm" weight="medium">
                    Net adjustment {formatSigned(moved.netAdjustmentUnits)} units
                  </Text>
                  <Text variant="caption" tone="subtle">
                    The difference counts corrected in this period: positive found, negative
                    written off.
                  </Text>
                </Card>
              )}
            </>
          )}
        </ReportSection>

        <ReportSection
          title="Stock in and out"
          isPending={trend.isPending}
          isError={trend.isError}
          error={trend.error}
          onRetry={() => void trend.refetch()}
          isEmpty={trendPoints.every((point) => point.values.every((value) => value === 0))}
          emptyIcon="swap-vertical-outline"
          emptyTitle="No stock moved in this period"
        >
          <Card padding="md" className="gap-3">
            <TrendChart
              label="Units received against units issued"
              points={trendPoints}
              series={[
                { key: 'received', label: 'Received', color: colors.primary },
                { key: 'issued', label: 'Issued', color: colors.borderStrong },
              ]}
              formatValue={formatCount}
            />
            {/* Transfers are absent on purpose: within one company they move
                stock without changing how much there is, so plotting them
                against real arrivals and departures would put a non-event on
                the same axis. */}
            <Text variant="caption" tone="subtle">
              Transfers between locations are not plotted — they move stock without changing how
              much the business holds.
            </Text>
          </Card>
        </ReportSection>
      </View>
    </Screen>
  );
}
