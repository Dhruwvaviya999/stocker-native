import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';

import { RefreshNotice, StaleNotice } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { InventoryAttentionCard } from '@/features/inventory';
import { NotificationBell } from '@/features/notifications';
import { Card, Divider, Text, type IoniconName } from '@/components/ui';
import { formatPaise, formatQuantity } from '@/lib/format';
import {
  ActivityList,
  defaultRange,
  DistributionBar,
  formatCompactPaise,
  formatCount,
  formatFreshness,
  KpiCard,
  KpiGrid,
  PeriodPicker,
  RankingList,
  ReportSection,
  TrendChart,
  formatBucketFull,
  formatBucketLabel,
  useActivity,
  useDashboard,
  useSalesTrend,
  useTopProducts,
  type ActivityEntry,
  type InventorySummary,
  type RankingRow,
  type ReportRange,
} from '@/features/reports';
import { useReliableQuery } from '@/lib/query';
import { useThemeColors } from '@/lib/theme';
import { useCurrentUser } from '@/store/auth-store';
import { useActiveCompany, useHasPermission } from '@/store/company-store';

const ACTIVITY_PREVIEW = 6;
const TOP_PRODUCTS_PREVIEW = 5;

/** The time of day, from the device clock. */
function greeting(now: Date = new Date()): string {
  const hour = now.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

/** The first name alone — a greeting that uses a surname reads like a summons. */
function firstName(name: string | undefined): string {
  return (name ?? '').trim().split(/\s+/)[0] ?? '';
}

/**
 * The low-stock headline, mirroring the three states of
 * `InventoryAttentionCard` so the two can never disagree: something to act on,
 * genuinely nothing, or nobody has said what "low" is yet. A bare zero in the
 * last case would be a reassurance the data cannot give.
 */
function lowStockFigure(inventory: InventorySummary): {
  value: string;
  detail: string;
  tone: 'default' | 'warning' | 'destructive';
} {
  const total = inventory.lowStockPositions + inventory.outOfStockPositions;
  if (total > 0) {
    return {
      value: formatCount(total),
      detail:
        inventory.outOfStockPositions > 0
          ? `${formatCount(inventory.outOfStockPositions)} out of stock`
          : 'Need restocking',
      tone: inventory.outOfStockPositions > 0 ? 'destructive' : 'warning',
    };
  }
  if (inventory.reorderPolicyPositions > 0) {
    return { value: '0', detail: 'Nothing running low', tone: 'default' };
  }
  return { value: '—', detail: 'No min stock set yet', tone: 'default' };
}

interface QuickLink {
  key: string;
  label: string;
  description: string;
  icon: IoniconName;
  open: () => void;
  visible: boolean;
}

/**
 * The morning screen.
 *
 * IT ANSWERS THREE QUESTIONS, in this order and within a few seconds: how is the
 * business doing, what needs attention, and what happened recently. Everything
 * on it earns its place against one of those; anything that answered none of
 * them would be decoration on the screen people open most.
 *
 * SECTIONS LOAD INDEPENDENTLY. The dashboard is several targeted queries, not
 * one enormous payload, so the KPI cards appear while the ranking is still
 * arriving and a failed activity feed does not blank the stock summary.
 *
 * WHAT IT SHOWS DEPENDS ON WHO IS LOOKING. The server omits sections the caller
 * may not see rather than zeroing them, and this screen renders nothing for a
 * missing section — no empty card, no "0". A zero would be a claim about the
 * business; an absence is a fact about permissions.
 */
export default function DashboardScreen() {
  const router = useRouter();
  const colors = useThemeColors();
  const user = useCurrentUser();
  const activeCompany = useActiveCompany();

  const [range, setRange] = useState<ReportRange>(() => defaultRange());

  // Permissions first, because the queries below are GATED on them. Each on its
  // own line: hooks must be unconditional, and a row of plain constants is the
  // clearest way to guarantee that.
  const canSeeSales = useHasPermission('report:sales');
  const canSeePurchases = useHasPermission('report:purchases');
  const canSeeInventory = useHasPermission('report:inventory');
  const canSeeProducts = useHasPermission('report:products');
  const canSeeCustomers = useHasPermission('report:customers');
  const canSeeActivity = useHasPermission('report:activity');

  /*
   * A section the caller may not see is NEVER ASKED FOR.
   *
   * Hiding it at render time would still pay for the request, and every one of
   * those requests comes back 403 — so the screen would be sitting on a set of
   * permission errors it never shows, having spent somebody's data to collect
   * them. `enabled` is the honest version of hiding.
   */
  const dashboard = useDashboard(range);
  const trend = useSalesTrend(range, { enabled: canSeeSales });
  const products = useTopProducts(range, {
    groupBy: 'product',
    limit: TOP_PRODUCTS_PREVIEW,
    enabled: canSeeSales,
  });
  const activity = useActivity(range, {
    limit: ACTIVITY_PREVIEW,
    enabled: canSeeActivity,
  });

  /*
   * Each link carries its own navigation rather than a route string, so every
   * path is checked by expo-router's generated types. A `href: string` here
   * would need an `as never` at the call site, which is exactly the cast that
   * lets a typo ship.
   */
  const links = useMemo<QuickLink[]>(
    () =>
      [
        {
          key: 'sales',
          label: 'Sales report',
          description: 'Trend, top products and customers',
          icon: 'trending-up-outline' as const,
          open: () => router.push('/reports/sales'),
          visible: canSeeSales,
        },
        {
          key: 'purchases',
          label: 'Purchase report',
          description: 'Ordered against received',
          icon: 'cart-outline' as const,
          open: () => router.push('/reports/purchases'),
          visible: canSeePurchases,
        },
        {
          key: 'inventory',
          label: 'Inventory report',
          description: 'Where stock sits and what moved it',
          icon: 'file-tray-full-outline' as const,
          open: () => router.push('/reports/inventory'),
          visible: canSeeInventory,
        },
        {
          key: 'products',
          label: 'Product report',
          description: 'Catalog coverage and best sellers',
          icon: 'cube-outline' as const,
          open: () => router.push('/reports/products'),
          visible: canSeeProducts,
        },
        {
          key: 'customers',
          label: 'Customer report',
          description: 'Who buys, and how often',
          icon: 'people-outline' as const,
          open: () => router.push('/reports/customers'),
          visible: canSeeCustomers,
        },
      ].filter((link) => link.visible),
    [router, canSeeSales, canSeePurchases, canSeeInventory, canSeeProducts, canSeeCustomers],
  );

  const refreshing =
    dashboard.isRefetching || trend.isRefetching || products.isRefetching || activity.isRefetching;

  const refetchAll = useCallback(async () => {
    // Every section together, because pulling down means "make all of this
    // current" — refreshing one and leaving the others is a screen that
    // disagrees with itself.
    await Promise.all([
      dashboard.refetch(),
      trend.refetch(),
      products.refetch(),
      activity.refetch(),
    ]);
  }, [dashboard, trend, products, activity]);

  /*
   * The shared reliability handle. It is what makes a pull-to-refresh with
   * no signal say "this is the last saved copy" instead of flashing an
   * error, and what puts the "last updated" line above figures that are no
   * longer live. Report data is deliberately KEPT while offline — a blank
   * screen is worse than an hour-old number that says how old it is.
   */
  const reliability = useReliableQuery({
    refetch: refetchAll,
    dataUpdatedAt: dashboard.dataUpdatedAt,
    hasData: dashboard.data !== undefined,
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
      id: row.productId ?? row.variantId ?? row.articleNo,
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

  const openActivity = useCallback(
    (entry: ActivityEntry) => {
      if (entry.referenceId === null) return;
      if (entry.referenceType === 'SALE') {
        router.push({ pathname: '/sales/[id]', params: { id: entry.referenceId } });
      } else if (entry.referenceType === 'PURCHASE_ORDER') {
        router.push({ pathname: '/purchases/[id]', params: { id: entry.referenceId } });
      }
    },
    [router],
  );

  const sales = dashboard.data?.sales;
  const purchases = dashboard.data?.purchases;
  const inventory = dashboard.data?.inventory;
  const catalog = dashboard.data?.products;
  const lowStock = inventory === undefined ? null : lowStockFigure(inventory);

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
      <View className="flex-row items-start justify-between gap-2 px-gutter">
        <View className="flex-1">
          <Header
            large
            title={`${greeting()}${firstName(user?.name) === '' ? '' : `, ${firstName(user?.name)}`}`}
            subtitle={activeCompany?.company.name ?? undefined}
            description="How the business is doing, what needs attention, and what happened recently."
          />
        </View>
        {/*
          The bell lives on the dashboard rather than on a tab of its own.
          Notifications are a place you go when something has happened, not one
          of the five things this app is for — and a sixth tab would take space
          from the five that are.
        */}
        <View className="pt-2">
          <NotificationBell />
        </View>
      </View>

      {reliability.showingSavedData ? (
        <StaleNotice updatedAt={reliability.updatedAt} className="px-gutter" />
      ) : null}

      {reliability.notice === null ? null : (
        <RefreshNotice message={reliability.notice} className="mx-gutter mt-2" />
      )}

      <PeriodPicker value={range} onChange={setRange} />

      <View className="gap-7 px-gutter pb-8 pt-4">
        {/* --------------------------------------------------------------- */}
        {/* Key figures                                                      */}
        {/* --------------------------------------------------------------- */}

        <ReportSection
          title="At a glance"
          isPending={dashboard.isPending}
          isError={dashboard.isError}
          error={dashboard.error}
          onRetry={() => void dashboard.refetch()}
        >
          {/*
            The four a new user is looking for first — what is in the catalog,
            what needs restocking, what is on the shelves, what sold — each one
            a door into the screen that answers the next question. Every card
            is still gated on its section being present: an absent section is a
            permission, never a zero.
          */}
          <KpiGrid>
            {catalog === undefined ? null : (
              <KpiCard
                label="Products"
                icon="grid-outline"
                value={formatCount(catalog.activeProducts)}
                detail={`${formatCount(catalog.activeVariants)} variants`}
                onPress={() => router.push('/products')}
              />
            )}

            {inventory === undefined || lowStock === null ? null : (
              <>
                <KpiCard
                  label="Low stock alerts"
                  icon="alert-circle-outline"
                  value={lowStock.value}
                  detail={lowStock.detail}
                  tone={lowStock.tone}
                  onPress={() => router.push('/inventory/low-stock')}
                />
                <KpiCard
                  label="In stock"
                  icon="file-tray-full-outline"
                  value={formatCount(inventory.totalUnits)}
                  detail={`${formatCount(inventory.variantsWithStock)} variants`}
                  onPress={() => router.push('/reports/inventory')}
                />
              </>
            )}

            {sales === undefined ? null : (
              <>
                <KpiCard
                  label="Sales"
                  icon="pricetag-outline"
                  value={formatCompactPaise(sales.kpi.salesSubtotalPaise)}
                  detail={`${formatCount(sales.kpi.fulfilledOrders)} fulfilled`}
                  comparison={sales.subtotalPaise}
                  onPress={() => router.push('/reports/sales')}
                />
                <KpiCard
                  label="Units sold"
                  icon="cube-outline"
                  value={formatCount(sales.kpi.unitsSold)}
                  detail={`Avg ${formatPaise(sales.kpi.averageOrderValuePaise)} per sale`}
                  comparison={sales.units}
                  onPress={() => router.push('/reports/sales')}
                />
              </>
            )}

            {purchases === undefined ? null : (
              <KpiCard
                label="Received"
                icon="download-outline"
                value={formatCompactPaise(purchases.kpi.received.subtotalPaise)}
                detail={`${formatQuantity(purchases.kpi.received.units)} in`}
                comparison={purchases.receivedSubtotalPaise}
                onPress={() => router.push('/reports/purchases')}
              />
            )}
          </KpiGrid>

          {/*
            Returns are shown next to sales rather than subtracted from them,
            and only when there ARE any — a permanent "0 returned" card would
            take a slot from something that changes.
          */}
          {sales !== undefined && sales.kpi.returnedOrders > 0 ? (
            <Card padding="md" className="flex-row items-center gap-3">
              <Ionicons name="return-down-back-outline" size={18} color={colors.warning} />
              <View className="flex-1">
                <Text variant="bodySm" weight="medium">
                  {formatCount(sales.kpi.returnedOrders)} sale
                  {sales.kpi.returnedOrders === 1 ? '' : 's'} returned
                </Text>
                <Text variant="caption" tone="subtle">
                  {formatPaise(sales.kpi.returnedSubtotalPaise)} · sales after returns{' '}
                  {formatPaise(sales.kpi.salesAfterReturnsPaise)}
                </Text>
              </View>
            </Card>
          ) : null}

          {dashboard.data === undefined ? null : (
            <Text variant="caption" tone="subtle">
              {formatFreshness(dashboard.data.generatedAt)}
            </Text>
          )}
        </ReportSection>

        {/* --------------------------------------------------------------- */}
        {/* Sales trend                                                      */}
        {/* --------------------------------------------------------------- */}

        {canSeeSales ? (
          <ReportSection
            title="Sales trend"
            subtitle="What was charged on sales fulfilled in each period"
            isPending={trend.isPending}
            isError={trend.isError}
            error={trend.error}
            onRetry={() => void trend.refetch()}
            isEmpty={trendPoints.every((point) => point.values[0] === 0)}
            emptyIcon="trending-up-outline"
            emptyTitle="No sales yet"
            emptyDescription="Once sales are fulfilled in this period, the trend will appear here."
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
        ) : null}

        {/* --------------------------------------------------------------- */}
        {/* Inventory                                                        */}
        {/* --------------------------------------------------------------- */}

        {inventory === undefined ? null : (
          <ReportSection
            title="Inventory"
            subtitle="Where stock is sitting right now"
            isPending={false}
            isError={false}
            action={
              <Pressable
                onPress={() => router.push('/reports/inventory')}
                accessibilityRole="button"
                accessibilityLabel="Open inventory report"
                className="min-h-touch-min justify-center active:opacity-60"
              >
                <Text variant="bodySm" tone="primary" weight="medium">
                  Details
                </Text>
              </Pressable>
            }
          >
            <DistributionBar
              byLocation={inventory.byLocation}
              totalUnits={inventory.totalUnits}
            />

            {/*
              ================== INVENTORY ATTENTION ==================
              The one number on this dashboard that is about a decision rather
              than a result. Everything else here reports what happened; this
              says what somebody should do today.

              It is a LINK, not a figure: the count is useless without the list
              behind it, and a person who sees "4 running low" is going to want
              to know which four.

              When nothing needs attention, the card says whether that is
              because everything is fine or because nobody has set a threshold.
              A reassuring zero that means "we are not watching" is the worst
              thing this card could show.
              =========================================================
            */}
            <InventoryAttentionCard
              lowStockPositions={inventory.lowStockPositions}
              outOfStockPositions={inventory.outOfStockPositions}
              reorderPolicyPositions={inventory.reorderPolicyPositions}
              onPress={() => router.push('/inventory/low-stock')}
            />

            {inventory.zeroStockPositions > 0 ? (
              <Text variant="caption" tone="subtle">
                {formatCount(inventory.zeroStockPositions)} position
                {inventory.zeroStockPositions === 1 ? '' : 's'} at zero
              </Text>
            ) : null}
          </ReportSection>
        )}

        {/* --------------------------------------------------------------- */}
        {/* Top products                                                     */}
        {/* --------------------------------------------------------------- */}

        {canSeeSales ? (
          <ReportSection
            title="Top products"
            subtitle="Ranked by units sold in this period"
            isPending={products.isPending}
            isError={products.isError}
            error={products.error}
            onRetry={() => void products.refetch()}
            isEmpty={productRows.length === 0}
            emptyIcon="cube-outline"
            emptyTitle="Nothing sold yet"
            emptyDescription="The best sellers for this period will be listed here."
          >
            <RankingList rows={productRows} />
          </ReportSection>
        ) : null}

        {/* --------------------------------------------------------------- */}
        {/* Recent activity                                                  */}
        {/* --------------------------------------------------------------- */}

        {canSeeActivity ? (
          <ReportSection
            title="Recent activity"
            isPending={activity.isPending}
            isError={activity.isError}
            error={activity.error}
            onRetry={() => void activity.refetch()}
            isEmpty={activity.data?.items.length === 0}
            emptyIcon="time-outline"
            emptyTitle="Nothing happened yet"
            emptyDescription="Sales, deliveries and stock changes will appear here as they happen."
            action={
              <Pressable
                onPress={() => router.push('/reports/activity')}
                accessibilityRole="button"
                accessibilityLabel="See all activity"
                className="min-h-touch-min justify-center active:opacity-60"
              >
                <Text variant="bodySm" tone="primary" weight="medium">
                  See all
                </Text>
              </Pressable>
            }
          >
            <ActivityList
              entries={activity.data?.items ?? []}
              onOpen={openActivity}
              showDates
            />
          </ReportSection>
        ) : null}

        {/* --------------------------------------------------------------- */}
        {/* Reports                                                          */}
        {/* --------------------------------------------------------------- */}

        {links.length === 0 ? null : (
          <View className="gap-3">
            <Text variant="label" tone="muted" weight="semibold" className="uppercase">
              Reports
            </Text>
            <Card padding="none">
              {links.map((link, index) => (
                <View key={link.key}>
                  {index === 0 ? null : <Divider />}
                  <Pressable
                    onPress={link.open}
                    accessibilityRole="button"
                    accessibilityLabel={link.label}
                    accessibilityHint={link.description}
                    className="min-h-touch-min flex-row items-center gap-3 px-4 py-3 active:bg-surface-secondary"
                  >
                    <Ionicons name={link.icon} size={20} color={colors.subtle} />
                    <View className="flex-1 gap-0.5">
                      <Text variant="body" weight="medium">
                        {link.label}
                      </Text>
                      <Text variant="caption" tone="subtle">
                        {link.description}
                      </Text>
                    </View>
                    <Ionicons name="chevron-forward" size={18} color={colors.subtle} />
                  </Pressable>
                </View>
              ))}
            </Card>
          </View>
        )}
      </View>
    </Screen>
  );
}
