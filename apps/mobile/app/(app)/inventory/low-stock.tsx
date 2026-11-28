import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { FlatList, Pressable, RefreshControl, View } from 'react-native';

import { EmptyState, ErrorState, ListSkeleton, OfflineEmptyState, RefreshNotice, StaleNotice } from '@/components/feedback';
import { SearchInput } from '@/components/form';
import { Header, Screen } from '@/components/layout';
import { Text } from '@/components/ui';
import {
  EMPTY_LOW_STOCK_FILTERS,
  getStockErrorMessage,
  InventoryCard,
  LOCATION_LABEL,
  LOCATION_OPTIONS,
  PERSISTED_STOCK_STATE_LABEL,
  useLowStockList,
  type Inventory,
  type InventoryLocation,
  type LowStockFilters,
  type PersistedStockState,
} from '@/features/inventory';
import { cn } from '@/lib/cn';
import { useReliableQuery } from '@/lib/query';
import { useDebouncedValue } from '@/lib/use-debounced-value';

const STATE_OPTIONS: readonly PersistedStockState[] = ['LOW', 'OUT_OF_STOCK'];

interface ChipProps {
  label: string;
  selected: boolean;
  onPress: () => void;
}

function Chip({ label, selected, onPress }: ChipProps) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={label}
      className={cn(
        'min-h-touch-min justify-center rounded-full border px-3 py-1.5',
        selected ? 'border-primary bg-primary-subtle' : 'border-border bg-surface',
      )}
    >
      <Text variant="caption" weight="medium" tone={selected ? 'primary' : 'muted'}>
        {label}
      </Text>
    </Pressable>
  );
}

/**
 * Everything that needs attention, emptiest first.
 *
 * ============ WHY THIS IS NOT THE INVENTORY LIST WITH A FILTER ============
 * Because the restriction is not a filter here, it is the definition. The
 * endpoint behind this screen applies the state restriction as an argument that
 * no query parameter can widen, so a "low stock" screen can never quietly show
 * healthy stock — which is the failure mode that would matter, because somebody
 * looking at this list is deciding what to reorder.
 *
 * The state chips NARROW it further, to one attention state or the other. There
 * is no chip that widens it, and that is deliberate.
 * =========================================================================
 *
 * ============ NOTHING HERE ORDERS ANYTHING ============
 * There is no "reorder" button, and there must not be. The suggested quantity
 * on a position is a number for a person to act on, not an instruction the app
 * carries out.
 * ======================================================
 */
export default function LowStockScreen() {
  const router = useRouter();
  const [filters, setFilters] = useState<LowStockFilters>(EMPTY_LOW_STOCK_FILTERS);

  // Debounced so a five-letter search is one request rather than five, and so
  // the query key stops changing between keystrokes.
  const debouncedSearch = useDebouncedValue(filters.search);
  const { positions, total, query } = useLowStockList({ ...filters, search: debouncedSearch });

  const reliable = useReliableQuery({
    refetch: query.refetch,
    dataUpdatedAt: query.dataUpdatedAt,
    hasData: positions.length > 0,
  });

  const renderItem = useCallback(
    ({ item }: { item: Inventory }) => (
      <InventoryCard
        position={item}
        onPress={() => { router.push(`/inventory/${item.id}`); }}
      />
    ),
    [router],
  );

  function toggleState(state: PersistedStockState): void {
    setFilters((current) => ({ ...current, state: current.state === state ? null : state }));
  }

  function toggleLocation(location: InventoryLocation): void {
    setFilters((current) => ({
      ...current,
      location: current.location === location ? null : location,
    }));
  }

  if (query.isPending) {
    return (
      <Screen>
        <Header title="Low stock" onBack={() => router.back()} />
        <ListSkeleton label="Loading low stock" variant="card" rows={5} />
      </Screen>
    );
  }

  if (query.isError && positions.length === 0) {
    return (
      <Screen>
        <Header title="Low stock" onBack={() => router.back()} />
        <ErrorState
          description={getStockErrorMessage(query.error)}
          onRetry={() => { void query.refetch(); }}
        />
      </Screen>
    );
  }

  return (
    <Screen>
      <Header
        title="Low stock"
        subtitle={total === 0 ? undefined : `${String(total)} needing attention`}
        description="Items at or below their min stock. Tap one to open it and restock."
        onBack={() => router.back()}
      />

      <View className="gap-2 px-gutter py-2">
        <SearchInput
          value={filters.search}
          onChangeText={(search) => { setFilters((current) => ({ ...current, search })); }}
          placeholder="Search by name, article or SKU"
        />
        <View className="flex-row flex-wrap gap-2">
          {STATE_OPTIONS.map((state) => (
            <Chip
              key={state}
              label={PERSISTED_STOCK_STATE_LABEL[state]}
              selected={filters.state === state}
              onPress={() => { toggleState(state); }}
            />
          ))}
          {LOCATION_OPTIONS.map((location) => (
            <Chip
              key={location}
              label={LOCATION_LABEL[location]}
              selected={filters.location === location}
              onPress={() => { toggleLocation(location); }}
            />
          ))}
        </View>
      </View>

      {reliable.notice === null ? null : (
        <RefreshNotice message={reliable.notice} className="mx-gutter" />
      )}
      {reliable.showingSavedData ? (
        <StaleNotice updatedAt={reliable.updatedAt} className="mx-gutter" />
      ) : null}

      <FlatList
        data={positions}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        contentContainerClassName={cn(positions.length === 0 && 'flex-1')}
        refreshControl={
          <RefreshControl refreshing={reliable.refreshing} onRefresh={reliable.onRefresh} />
        }
        onEndReachedThreshold={0.4}
        onEndReached={() => {
          if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
        }}
        ListEmptyComponent={
          reliable.offlineWithoutData ? (
            <OfflineEmptyState subject="low stock" onRetry={reliable.onRefresh} />
          ) : (
            <EmptyState
              icon="checkmark-circle-outline"
              title="Nothing is running low"
              /*
               * The second sentence matters more than the first. "Nothing is
               * low" is only reassuring if somebody has said what low MEANS —
               * with no reorder points set, this screen shows empty shelves and
               * nothing else, and a person should know that rather than infer
               * calm from a tick.
               */
              description="Positions at or below their reorder point appear here. Set a reorder point on a stock position to start watching it."
            />
          )
        }
        ListFooterComponent={
          query.isFetchingNextPage ? (
            <View className="py-4">
              <Text variant="caption" tone="subtle" className="text-center">
                Loading more…
              </Text>
            </View>
          ) : null
        }
      />
    </Screen>
  );
}
