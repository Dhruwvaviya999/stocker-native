import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';

import { RefreshNotice, StaleNotice } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { Card, Text } from '@/components/ui';
import { formatPaise } from '@/features/catalog/money';
import {
  defaultRange,
  formatCompactPaise,
  formatCount,
  KpiCard,
  KpiGrid,
  PeriodPicker,
  RankingList,
  ReportSection,
  useCustomerSummary,
  useTopCustomers,
  type RankingRow,
  type ReportRange,
} from '@/features/reports';
import { cn } from '@/lib/cn';
import { useReliableQuery } from '@/lib/query';
import { useThemeColors } from '@/lib/theme';
import { useHasPermission } from '@/store/company-store';

const RANKING_LIMIT = 10;

type SortBy = 'subtotal' | 'orders' | 'units';

const SORT_LABEL: Readonly<Record<SortBy, string>> = {
  subtotal: 'Value',
  orders: 'Sales',
  units: 'Units',
};

/**
 * The customer report.
 *
 * WALK-INS ARE HELD SEPARATELY AND HONESTLY. A sale with no customer is a real
 * sale that cannot be attributed to anybody; it is counted in the totals, it is
 * excluded from the ranking, and its value is stated so the two account for the
 * whole period between them. Inventing a "Walk-in" row would put a customer in
 * the list that does not exist and would usually top it.
 */
export default function CustomerReportScreen() {
  const router = useRouter();
  const colors = useThemeColors();
  const [range, setRange] = useState<ReportRange>(() => defaultRange());
  const [sortBy, setSortBy] = useState<SortBy>('subtotal');

  const canSeeSales = useHasPermission('report:sales');

  const summary = useCustomerSummary(range);
  const ranking = useTopCustomers(range, { sortBy, limit: RANKING_LIMIT });

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/');
  };

  const refreshing = summary.isRefetching || ranking.isRefetching;

  const refetchAll = useCallback(async () => {
    await Promise.all([summary.refetch(), ranking.refetch()]);
  }, [summary, ranking]);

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

  const rows = useMemo<RankingRow[]>(() => {
    if (ranking.data === undefined) return [];

    return ranking.data.rows.map((row) => ({
      id: row.customerId,
      title: row.name,
      subtitle:
        row.phone ??
        `${formatCount(row.orders)} sale${row.orders === 1 ? '' : 's'} · ${formatCount(row.unitsPurchased)} units`,
      primary:
        sortBy === 'orders'
          ? `${formatCount(row.orders)} sale${row.orders === 1 ? '' : 's'}`
          : sortBy === 'units'
            ? `${formatCount(row.unitsPurchased)} units`
            : formatCompactPaise(row.salesSubtotalPaise),
      secondary:
        sortBy === 'subtotal'
          ? `${formatCount(row.orders)} sale${row.orders === 1 ? '' : 's'}`
          : formatCompactPaise(row.salesSubtotalPaise),
      // Inactive customers still rank — the sales happened, and dropping the
      // row would make the totals stop adding up.
      ...(row.isActive ? {} : { caution: 'Inactive' }),
      onPress: () =>
        router.push({ pathname: '/customers/[id]', params: { id: row.customerId } }),
    }));
  }, [ranking.data, router, sortBy]);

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
        <Header title="Customer report" onBack={goBack} />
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
          title="Customers"
          isPending={summary.isPending}
          isError={summary.isError}
          error={summary.error}
          onRetry={() => void summary.refetch()}
        >
          {kpi === undefined ? null : (
            <>
              <KpiGrid>
                <KpiCard
                  label="Active"
                  icon="people-outline"
                  value={formatCount(kpi.activeCustomers)}
                  detail="On file"
                />
                <KpiCard
                  label="New"
                  icon="person-add-outline"
                  value={formatCount(kpi.newCustomers)}
                  detail="Added in this period"
                />
                <KpiCard
                  label="Bought"
                  value={formatCount(kpi.customersWithPurchases)}
                  detail="At least one sale"
                />
                <KpiCard
                  label="Walk-in sales"
                  value={formatCount(kpi.walkInOrders)}
                  detail={formatPaise(kpi.walkInSubtotalPaise)}
                />
              </KpiGrid>

              <Card padding="md" className="gap-1">
                <Text variant="bodySm" weight="medium">
                  Walk-in sales are counted, not ranked
                </Text>
                <Text variant="caption" tone="subtle">
                  A sale recorded without a customer is a real sale and is included in every
                  total. It has no customer to attribute, so it cannot appear in the ranking
                  below.
                </Text>
              </Card>
            </>
          )}
        </ReportSection>

        {canSeeSales ? (
          <ReportSection
            title="Top customers"
            subtitle={`Ranked by ${SORT_LABEL[sortBy].toLowerCase()}`}
            isPending={ranking.isPending}
            isError={ranking.isError}
            error={ranking.error}
            onRetry={() => void ranking.refetch()}
            isEmpty={rows.length === 0}
            emptyIcon="people-outline"
            emptyTitle="No named customers bought in this period"
            emptyDescription="Sales without a customer are counted above but cannot be ranked."
            action={
              <View className="flex-row overflow-hidden rounded-full border border-border">
                {(['subtotal', 'orders', 'units'] as const).map((option) => {
                  const selected = sortBy === option;
                  return (
                    <Pressable
                      key={option}
                      onPress={() => setSortBy(option)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={`Sort by ${SORT_LABEL[option].toLowerCase()}`}
                      className={cn(
                        'min-h-touch-min justify-center px-3 py-1.5',
                        selected ? 'bg-primary-subtle' : 'active:bg-surface-secondary',
                      )}
                    >
                      <Text
                        variant="caption"
                        weight={selected ? 'semibold' : 'medium'}
                        tone={selected ? 'primary' : 'muted'}
                      >
                        {SORT_LABEL[option]}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            }
          >
            <RankingList rows={rows} />
          </ReportSection>
        ) : null}
      </View>
    </Screen>
  );
}
