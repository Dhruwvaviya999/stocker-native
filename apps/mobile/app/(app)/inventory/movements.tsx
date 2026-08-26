import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, View, RefreshControl } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  EmptyState,
  ErrorState,
  LoadingState,
  OfflineEmptyState,
  RefreshNotice,
  StaleNotice,
} from '@/components/feedback';
import { Header } from '@/components/layout';
import { Text } from '@/components/ui';
import {
  EMPTY_MOVEMENT_FILTERS,
  getStockErrorMessage,
  LocationChips,
  MOVEMENT_TYPE_LABEL,
  MovementRow,
  useMovementList,
  type Movement,
  type MovementFilters,
  type MovementType,
} from '@/features/inventory';
import { cn } from '@/lib/cn';
import { useReliableQuery } from '@/lib/query';

const TYPE_OPTIONS: readonly MovementType[] = [
  'PURCHASE',
  'SALE',
  'TRANSFER_OUT',
  'TRANSFER_IN',
  'ADJUSTMENT',
  'RETURN',
];

/**
 * The movement ledger.
 *
 * Append-only on the server, and read-only here — there is no edit and no
 * delete, because a mistake is corrected by recording another operation rather
 * than by rewriting what happened. A history that could be edited would not be
 * worth keeping.
 *
 * Optionally scoped to one variant via `?variantId=`, which is how the detail
 * screen's "See all" arrives.
 */
export default function MovementHistoryScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ variantId?: string }>();

  const [filters, setFilters] = useState<MovementFilters>(EMPTY_MOVEMENT_FILTERS);

  const appliedFilters = useMemo<MovementFilters>(
    () => ({
      ...filters,
      // From the route, not the filter chips: this screen was opened FOR one
      // item, so the scope is not something the chips can clear.
      variantId:
        params.variantId !== undefined && params.variantId !== ''
          ? params.variantId
          : filters.variantId,
    }),
    [filters, params.variantId],
  );

  const { movements, total, query } = useMovementList(appliedFilters);

  // Says whether these rows are live or saved, and answers a pull-to-refresh
  // that has nowhere to go. See `useReliableQuery`.
  const reliability = useReliableQuery({
    refetch: query.refetch,
    dataUpdatedAt: query.dataUpdatedAt,
    hasData: movements.length > 0,
  });

  const scopedToVariant = params.variantId !== undefined && params.variantId !== '';

  const renderItem = useCallback(
    ({ item }: { item: Movement }) => (
      <MovementRow movement={item} hideProduct={scopedToVariant} />
    ),
    [scopedToVariant],
  );

  const keyExtractor = useCallback((item: Movement) => item.id, []);

  const loadMore = useCallback(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) {
      void query.fetchNextPage();
    }
  }, [query]);

  const hasFilters = filters.location !== null || filters.type !== null;

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <View className="px-gutter">
        <Header
          title="Movement history"
          subtitle={
            query.isSuccess
              ? `${String(total)} recorded${scopedToVariant ? ' for this item' : ''}`
              : undefined
          }
          onBack={() => router.back()}
        />
      </View>

      <View className="gap-2 py-3">
        <LocationChips
          value={filters.location}
          onChange={(location) => {
            setFilters((current) => ({ ...current, location }));
          }}
        />

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}
          className="grow-0"
        >
          {TYPE_OPTIONS.map((type) => {
            const selected = filters.type === type;
            return (
              <Pressable
                key={type}
                onPress={() => {
                  // Tapping the active chip clears it — a filter you cannot
                  // turn off without hunting for a "clear" button is a trap.
                  setFilters((current) => ({ ...current, type: selected ? null : type }));
                }}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={MOVEMENT_TYPE_LABEL[type]}
                className={cn(
                  'min-h-touch-min justify-center rounded-full border px-4 py-2',
                  selected ? 'border-primary bg-primary-subtle' : 'border-border bg-surface',
                  !selected && 'active:bg-surface-secondary',
                )}
              >
                <Text
                  variant="label"
                  weight={selected ? 'semibold' : 'medium'}
                  tone={selected ? 'primary' : 'muted'}
                >
                  {MOVEMENT_TYPE_LABEL[type]}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {hasFilters ? (
          <Pressable
            onPress={() => setFilters(EMPTY_MOVEMENT_FILTERS)}
            accessibilityRole="button"
            accessibilityLabel="Clear filters"
            className="h-touch-min justify-center px-gutter active:opacity-60"
          >
            <Text variant="bodySm" tone="primary" weight="medium">
              Clear filters
            </Text>
          </Pressable>
        ) : null}
      </View>

      {reliability.showingSavedData ? (
        <StaleNotice updatedAt={reliability.updatedAt} className="px-gutter" />
      ) : null}

      {reliability.notice === null ? null : (
        <RefreshNotice message={reliability.notice} className="mx-gutter mb-2" />
      )}

      {query.isPending && !reliability.isOffline ? (
        <LoadingState label="Loading history" />
      ) : null}

      {/*
        Offline with nothing saved is neither an error nor an empty result. It
        gets its own state, because an empty list here would be a claim about
        the business rather than a fact about the network.
      */}
      {query.isPending && reliability.isOffline ? (
        <OfflineEmptyState subject="the movement history" onRetry={reliability.onRefresh} />
      ) : null}

      {query.isError && !reliability.offlineWithoutData ? (
        <ErrorState
          title="Couldn't load history"
          description={getStockErrorMessage(query.error)}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isError && reliability.offlineWithoutData ? (
        <OfflineEmptyState subject="the movement history" onRetry={reliability.onRefresh} />
      ) : null}

      {query.isSuccess ? (
        <FlatList
          data={movements}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          onEndReached={loadMore}
          onEndReachedThreshold={0.5}
          refreshControl={
            <RefreshControl
              refreshing={reliability.refreshing}
              onRefresh={reliability.onRefresh}
            />
          }
          contentContainerStyle={
            movements.length === 0 ? { flexGrow: 1 } : { paddingBottom: insets.bottom + 16 }
          }
          ListEmptyComponent={
            <EmptyState
              icon="time-outline"
              title={hasFilters ? 'No matching movements' : 'No movements yet'}
              description={
                hasFilters
                  ? 'Try a different filter, or clear them.'
                  : 'Every stock change will be recorded here.'
              }
              {...(hasFilters
                ? {
                    actionLabel: 'Clear filters',
                    onAction: () => setFilters(EMPTY_MOVEMENT_FILTERS),
                  }
                : {})}
            />
          }
          ListFooterComponent={
            query.isFetchingNextPage ? (
              <View className="items-center py-6">
                <ActivityIndicator />
              </View>
            ) : null
          }
        />
      ) : null}
    </View>
  );
}
