import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, RefreshControl, View } from 'react-native';

import { RefreshNotice, StaleNotice } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { Button, Text } from '@/components/ui';
import {
  ACTIVITY_KIND_LABEL,
  ACTIVITY_KINDS,
  ActivityList,
  defaultRange,
  formatCount,
  PeriodPicker,
  ReportSection,
  useActivity,
  type ActivityEntry,
  type ActivityKind,
  type ReportRange,
} from '@/features/reports';
import { cn } from '@/lib/cn';
import { useReliableQuery } from '@/lib/query';
import { useThemeColors } from '@/lib/theme';

const PAGE_SIZE = 20;

/**
 * The full activity feed.
 *
 * BOUNDED, AND SAYS SO. The server exposes the most recent 200 events, because
 * merging four sources means reading `skip + limit` from every one of them and a
 * feed that paged forever would turn a panel into an unbounded history scan.
 * Older records live in the sales, purchase and stock histories, which are built
 * for deep paging — so the footer points there rather than pretending.
 *
 * ONE ROW PER EVENT. A three-line sale is one row, not four; the server does
 * that collapsing and this renders what it sends.
 */
export default function ActivityReportScreen() {
  const router = useRouter();
  const colors = useThemeColors();

  const [range, setRange] = useState<ReportRange>(() => defaultRange());
  const [kind, setKind] = useState<ActivityKind | null>(null);
  const [page, setPage] = useState(1);

  const feed = useActivity(range, {
    page,
    limit: PAGE_SIZE,
    ...(kind === null ? {} : { kind }),
  });

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace('/');
  };

  const open = useCallback(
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

  /** Any filter change resets to the first page — page 4 of a new filter is nothing. */
  const changeRange = useCallback((next: ReportRange) => {
    setRange(next);
    setPage(1);
  }, []);

  const changeKind = useCallback((next: ActivityKind | null) => {
    setKind(next);
    setPage(1);
  }, []);

  const meta = feed.data?.meta;

  /*
   * Same reliability handle as every other report. The activity feed is the one
   * most likely to be read on a bad connection — it is what somebody checks to
   * find out whether the thing they just did actually happened — so saying how
   * old it is matters more here than anywhere.
   */
  const refetchAll = useCallback(async () => {
    await feed.refetch();
  }, [feed]);

  const reliability = useReliableQuery({
    refetch: refetchAll,
    dataUpdatedAt: feed.dataUpdatedAt,
    hasData: feed.data !== undefined,
  });

  return (
    <Screen
      scroll
      padded={false}
      refreshControl={
        <RefreshControl
          refreshing={feed.isRefetching || reliability.refreshing}
          onRefresh={reliability.onRefresh}
          tintColor={colors.muted}
          colors={[colors.primary]}
          progressBackgroundColor={colors.surface}
        />
      }
    >
      <View className="px-gutter">
        <Header
          title="Recent activity"
          subtitle={meta === undefined ? undefined : `${formatCount(meta.total)} events`}
          onBack={goBack}
        />
      </View>

      {reliability.showingSavedData ? (
        <StaleNotice updatedAt={reliability.updatedAt} className="px-gutter" />
      ) : null}

      {reliability.notice === null ? null : (
        <RefreshNotice message={reliability.notice} className="mx-gutter mt-2" />
      )}

      <View className="pt-3">
        <PeriodPicker value={range} onChange={changeRange} />
      </View>

      <View className="flex-row gap-2 px-gutter pb-3 pt-3">
        {[null, ...ACTIVITY_KINDS].map((option) => {
          const selected = kind === option;
          const label = option === null ? 'All' : ACTIVITY_KIND_LABEL[option];

          return (
            <Pressable
              key={label}
              onPress={() => changeKind(option)}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={label}
              className={cn(
                'min-h-touch-min flex-1 items-center justify-center rounded-full border px-3 py-2',
                selected ? 'border-primary bg-primary-subtle' : 'border-border bg-surface',
                !selected && 'active:bg-surface-secondary',
              )}
            >
              <Text
                variant="label"
                weight={selected ? 'semibold' : 'medium'}
                tone={selected ? 'primary' : 'muted'}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <View className="gap-4 px-gutter pb-8">
        <ReportSection
          title="Events"
          isPending={feed.isPending}
          isError={feed.isError}
          error={feed.error}
          onRetry={() => void feed.refetch()}
          isEmpty={feed.data?.items.length === 0}
          emptyIcon="time-outline"
          emptyTitle="Nothing happened in this period"
          emptyDescription="Sales, deliveries and stock changes will appear here as they happen."
        >
          <ActivityList entries={feed.data?.items ?? []} onOpen={open} showDates />
        </ReportSection>

        {meta === undefined || meta.totalPages <= 1 ? null : (
          <View className="flex-row items-center gap-3">
            <View className="flex-1">
              <Button
                label="Previous"
                variant="outline"
                disabled={page <= 1 || feed.isFetching}
                onPress={() => setPage((current) => Math.max(1, current - 1))}
                fullWidth
              />
            </View>
            <Text variant="caption" tone="subtle">
              {page} / {meta.totalPages}
            </Text>
            <View className="flex-1">
              <Button
                label="Next"
                variant="outline"
                disabled={!meta.hasMore || feed.isFetching}
                onPress={() => setPage((current) => current + 1)}
                fullWidth
              />
            </View>
          </View>
        )}

        {/* Said plainly rather than discovered by scrolling into an empty page. */}
        <Text variant="caption" tone="subtle" className="text-center">
          The feed shows the most recent 200 events. For older records, use the history on the
          sales, purchase and stock screens.
        </Text>
      </View>
    </Screen>
  );
}
