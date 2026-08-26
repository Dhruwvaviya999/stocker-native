import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';

import { RefreshNotice, StaleNotice } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { Card, Text } from '@/components/ui';
import {
  defaultRange,
  formatCompactPaise,
  formatCount,
  KpiCard,
  KpiGrid,
  PeriodPicker,
  RankingList,
  ReportSection,
  useProductSummary,
  useTopProducts,
  type RankingRow,
  type ReportRange,
} from '@/features/reports';
import { cn } from '@/lib/cn';
import { useReliableQuery } from '@/lib/query';
import { useThemeColors } from '@/lib/theme';
import { useHasPermission } from '@/store/company-store';

const RANKING_LIMIT = 10;

type GroupBy = 'product' | 'variant';

/**
 * The product report.
 *
 * PRODUCTS AND VARIANTS ARE NEVER ADDED TOGETHER. Two hundred articles in five
 * sizes each is 200 products and 1,000 variants, and a single "1,200 items"
 * would be a number about nothing. They sit in separate cards with separate
 * labels for exactly that reason.
 *
 * THE RANKING CAN BE GROUPED EITHER WAY, because the two answer different
 * questions: "which article sells" is a buying decision, "which size sells" is a
 * restocking one.
 *
 * NO STOCK VALUE. Pricing what is on the shelf needs a costing method the
 * application does not have.
 */
export default function ProductReportScreen() {
  const router = useRouter();
  const colors = useThemeColors();
  const [range, setRange] = useState<ReportRange>(() => defaultRange());
  const [groupBy, setGroupBy] = useState<GroupBy>('product');

  const canSeeSales = useHasPermission('report:sales');

  const summary = useProductSummary(range);
  const ranking = useTopProducts(range, { groupBy, limit: RANKING_LIMIT });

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

    return ranking.data.rows.map((row) => {
      const attributes = [row.size, row.color].filter(
        (part): part is string => part !== undefined && part !== '',
      );

      return {
        id: row.variantId ?? row.productId ?? row.articleNo,
        title:
          row.articleName === ''
            ? (row.sku ?? row.articleNo)
            : `${row.articleName}${attributes.length === 0 ? '' : ` · ${attributes.join(' / ')}`}`,
        subtitle: row.sku ?? row.articleNo,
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
      };
    });
  }, [ranking.data, router]);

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
        <Header title="Product report" onBack={goBack} />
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
          title="Catalog"
          subtitle="Products and variants are separate counts"
          isPending={summary.isPending}
          isError={summary.isError}
          error={summary.error}
          onRetry={() => void summary.refetch()}
        >
          {kpi === undefined ? null : (
            <>
              <KpiGrid>
                <KpiCard
                  label="Active products"
                  icon="cube-outline"
                  value={formatCount(kpi.activeProducts)}
                  detail="Articles"
                />
                <KpiCard
                  label="Active variants"
                  icon="layers-outline"
                  value={formatCount(kpi.activeVariants)}
                  detail="Sizes and colours"
                />
                <KpiCard
                  label="With stock"
                  value={formatCount(kpi.productsWithStock)}
                  detail="At least one unit somewhere"
                />
                <KpiCard
                  label="Without stock"
                  value={formatCount(kpi.productsWithoutStock)}
                  detail="Nothing on any shelf"
                />
              </KpiGrid>

              <Card padding="md" className="flex-row items-center justify-between">
                <Text variant="bodySm" tone="muted">
                  New in this period
                </Text>
                <Text variant="body" weight="semibold">
                  {formatCount(kpi.newProducts)}
                </Text>
              </Card>

              {/*
                Zero stock is the reliable current-state fact. A low-stock alert
                would need a reorder threshold per variant, and none is modelled
                — inventing one would be a number nobody agreed to.
              */}
              <Text variant="caption" tone="subtle">
                Products without stock are counted exactly. Low-stock warnings need a reorder
                level per variant, which is not yet part of the catalog.
              </Text>
            </>
          )}
        </ReportSection>

        {canSeeSales ? (
          <ReportSection
            title="Best sellers"
            subtitle="Ranked by units sold in this period"
            isPending={ranking.isPending}
            isError={ranking.isError}
            error={ranking.error}
            onRetry={() => void ranking.refetch()}
            isEmpty={rows.length === 0}
            emptyIcon="cube-outline"
            emptyTitle="Nothing sold in this period"
            emptyDescription="Fulfil a sale to see what is moving."
            action={
              <View className="flex-row overflow-hidden rounded-full border border-border">
                {(['product', 'variant'] as const).map((option) => {
                  const selected = groupBy === option;
                  return (
                    <Pressable
                      key={option}
                      onPress={() => setGroupBy(option)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                      accessibilityLabel={option === 'product' ? 'By article' : 'By variant'}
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
                        {option === 'product' ? 'Article' : 'Variant'}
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
