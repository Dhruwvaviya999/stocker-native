import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, View, RefreshControl } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EmptyState, ErrorState, ListSkeleton, OfflineEmptyState, RefreshNotice, StaleNotice } from '@/components/feedback';
import { SearchInput } from '@/components/form';
import { Header } from '@/components/layout';
import { Button, Text } from '@/components/ui';
import {
  EMPTY_INVENTORY_FILTERS,
  InventoryCard,
  LocationChips,
  STOCK_STATE_LABEL,
  useInventoryList,
  type Inventory,
  type InventoryFilters,
  type StockState,
} from '@/features/inventory';
import { ScanButton, ScanIconButton } from '@/features/scanner';
import { cn } from '@/lib/cn';
import { useReliableQuery } from '@/lib/query';
import { usePerItemHandler } from '@/lib/use-per-item-handler';
import { useThemeColors } from '@/lib/theme';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { useHasPermission } from '@/store/company-store';
import { SizeTypeChips } from '@/features/catalog/size-type-chips';

const TOOLBAR_ICON_SIZE = 18;

/** Server-side permission names. These gate what is OFFERED, never what is allowed. */
const VIEW_HISTORY = 'inventory:history';
const STOCK_IN = 'inventory:stock_in';
const STOCK_OUT = 'inventory:stock_out';

/**
 * Current stock, by location.
 *
 * A FlatList rather than a ScrollView: virtualisation is what keeps a few
 * thousand positions scrollable on a mid-range Android phone. Pages arrive from
 * the server as the user scrolls — the whole inventory is never in memory, and
 * never fetched to be filtered on the client.
 *
 * ROWS ARE POSITIONS, NOT PRODUCTS. One variant held at both locations is two
 * rows, because "20 in total" is not an answer anybody can act on when they are
 * standing in one of two buildings.
 */
export default function InventoryScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const canViewHistory = useHasPermission(VIEW_HISTORY);
  const canStockIn = useHasPermission(STOCK_IN);
  const canStockOut = useHasPermission(STOCK_OUT);

  const [searchInput, setSearchInput] = useState('');
  const [filters, setFilters] = useState<InventoryFilters>(EMPTY_INVENTORY_FILTERS);

  // The FIELD updates on every keystroke so typing never feels laggy; the QUERY
  // follows the debounced value, so "sneaker" is one request rather than seven.
  const debouncedSearch = useDebouncedValue(searchInput);

  const appliedFilters = useMemo<InventoryFilters>(
    () => ({ ...filters, search: debouncedSearch }),
    [filters, debouncedSearch],
  );

  const { positions, total, query } = useInventoryList(appliedFilters);

  // Says whether these rows are live or saved, and answers a pull-to-refresh
  // that has nowhere to go. See `useReliableQuery`.
  const reliability = useReliableQuery({
    refetch: query.refetch,
    dataUpdatedAt: query.dataUpdatedAt,
    hasData: positions.length > 0,
  });

  const openPosition = useCallback(
    (inventoryId: string) =>
      router.push({ pathname: '/inventory/[id]', params: { id: inventoryId } }),
    [router],
  );

  /*
   * One cached press handler per row id.
   *
   * Every card here is wrapped in `React.memo`, and an inline
   * `onPress={() => open(item.id)}` defeats it completely — a new function on
   * every call means the memo comparison fails and all ten visible rows
   * re-render on every keystroke in the search box. See `usePerItemHandler`.
   */
  const pressHandler = usePerItemHandler(openPosition);

  /*
   * Row quick actions open the SAME operation screen the detail page does,
   * with the same params — the row is a shortcut to that form, not a second
   * way of changing stock. Looked up by id so the cached per-row handlers
   * stay stable across renders.
   */
  const positionsById = useMemo(
    () => new Map(positions.map((position) => [position.id, position])),
    [positions],
  );

  const openOperation = useCallback(
    (kind: 'stock-in' | 'stock-out', inventoryId: string) => {
      const position = positionsById.get(inventoryId);
      if (position === undefined || position.product === null) return;
      router.push({
        pathname: '/inventory/operation',
        params: { kind, variantId: position.product.variantId, location: position.location },
      });
    },
    [positionsById, router],
  );

  const stockInHandler = usePerItemHandler(
    useCallback((inventoryId: string) => { openOperation('stock-in', inventoryId); }, [openOperation]),
  );
  const stockOutHandler = usePerItemHandler(
    useCallback((inventoryId: string) => { openOperation('stock-out', inventoryId); }, [openOperation]),
  );

  const renderItem = useCallback(
    ({ item }: { item: Inventory }) => (
      <InventoryCard
        position={item}
        onPress={pressHandler(item.id)}
        {...(canStockIn ? { onStockIn: stockInHandler(item.id) } : {})}
        {...(canStockOut ? { onStockOut: stockOutHandler(item.id) } : {})}
      />
    ),
    [pressHandler, canStockIn, canStockOut, stockInHandler, stockOutHandler],
  );

  const keyExtractor = useCallback((item: Inventory) => item.id, []);

  const loadMore = useCallback(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) {
      void query.fetchNextPage();
    }
  }, [query]);

  const setStockState = useCallback((value: StockState | null) => {
    setFilters((current) => ({ ...current, stockState: value }));
  }, []);

  const hasFiltersOrSearch =
    debouncedSearch !== '' ||
    filters.location !== null ||
    filters.stockState !== null ||
    filters.sizeType !== null;

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <View className="px-gutter">
        <Header
          large
          title="Inventory"
          subtitle={query.isSuccess ? `${String(total)} stock positions` : undefined}
          description="Live stock at Shop and Godown. Tap an item to stock in, stock out or transfer."
          right={
            <ScanIconButton
              accessibilityLabel="Scan a barcode"
              onPress={() =>
                router.push({ pathname: '/scan', params: { context: 'inventory' } })
              }
            />
          }
        />

        <View className="gap-3 pb-3">
          {/*
            Low stock and history as LABELLED shortcuts rather than header
            icons. "What needs reordering" is a question people arrive at this
            tab already holding, and an unlabelled glyph makes a new user guess
            which of three circles answers it.
          */}
          <View className="flex-row flex-wrap gap-2">
            <Button
              label="Low stock"
              variant="secondary"
              size="sm"
              leftIcon="alert-circle-outline"
              onPress={() => router.push('/inventory/low-stock')}
              accessibilityHint="Opens the items at or below their min stock"
            />
            {canViewHistory ? (
              <Button
                label="History"
                accessibilityLabel="Movement history"
                variant="secondary"
                size="sm"
                leftIcon="time-outline"
                onPress={() => router.push('/inventory/movements')}
                accessibilityHint="Opens every recorded stock movement"
              />
            ) : null}
          </View>

          {/*
            Scanning is the faster way in and searching is the fallback, so scan
            leads. It is a full-width button rather than only the header icon
            because this is the screen where somebody is standing at a shelf
            with a phone in one hand — the header is the hardest place on a
            large phone for a thumb to reach.
          */}
          <ScanButton
            fullWidth
            onPress={() => router.push({ pathname: '/scan', params: { context: 'inventory' } })}
            label="Scan barcode"
          />
          <SearchInput
            value={searchInput}
            onChangeText={setSearchInput}
            placeholder="Search name, article, SKU or barcode"
          />
        </View>
      </View>

      {/*
        Outside the gutter padding so the chips can scroll edge to edge — a row
        that stops short of the screen edge reads as clipped rather than
        scrollable.
      */}
      <View className="gap-2 pb-3">
        <LocationChips
          value={filters.location}
          onChange={(location) => {
            setFilters((current) => ({ ...current, location }));
          }}
        />

        <SizeTypeChips
          includeAll
          scrollable
          value={filters.sizeType}
          onChange={(sizeType) => {
            setFilters((current) => ({ ...current, sizeType }));
          }}
        />

        <View className="flex-row items-center gap-2 px-gutter">
          {(['in_stock', 'out'] as const).map((state) => {
            const selected = filters.stockState === state;
            return (
              <Pressable
                key={state}
                onPress={() => {
                  // Tapping the active chip clears it. A filter you cannot turn
                  // off without hunting for a "clear" button is a trap.
                  setStockState(selected ? null : state);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={STOCK_STATE_LABEL[state]}
                className={cn(
                  'h-touch-min flex-row items-center gap-1.5 rounded-md border px-3',
                  selected ? 'border-primary bg-primary-subtle' : 'border-border-strong',
                  !selected && 'active:bg-surface-secondary',
                )}
              >
                <Ionicons
                  name={state === 'out' ? 'alert-circle-outline' : 'checkmark-circle-outline'}
                  size={TOOLBAR_ICON_SIZE}
                  color={selected ? colors.primary : colors.foreground}
                />
                <Text
                  variant="bodySm"
                  weight="medium"
                  tone={selected ? 'primary' : 'default'}
                >
                  {STOCK_STATE_LABEL[state]}
                </Text>
              </Pressable>
            );
          })}

          {hasFiltersOrSearch ? (
            <Pressable
              onPress={() => {
                setFilters(EMPTY_INVENTORY_FILTERS);
                setSearchInput('');
              }}
              accessibilityRole="button"
              accessibilityLabel="Clear filters and search"
              className="h-touch-min justify-center px-2 active:opacity-60"
            >
              <Text variant="bodySm" tone="primary" weight="medium">
                Clear
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>

      {reliability.showingSavedData ? (
        <StaleNotice updatedAt={reliability.updatedAt} className="px-gutter" />
      ) : null}

      {reliability.notice === null ? null : (
        <RefreshNotice message={reliability.notice} className="mx-gutter mb-2" />
      )}

      {query.isPending && !reliability.isOffline ? (
        <ListSkeleton label="Loading stock" variant="card" rows={6} />
      ) : null}

      {/*
        Offline with nothing saved is neither an error nor an empty result. It
        gets its own state, because an empty list here would be a claim about
        the business rather than a fact about the network.
      */}
      {query.isPending && reliability.isOffline ? (
        <OfflineEmptyState subject="stock" onRetry={reliability.onRefresh} />
      ) : null}

      {query.isError && !reliability.offlineWithoutData ? (
        <ErrorState
          title="Couldn't load stock"
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isError && reliability.offlineWithoutData ? (
        <OfflineEmptyState subject="stock" onRetry={reliability.onRefresh} />
      ) : null}

      {query.isSuccess ? (
        <FlatList
          data={positions}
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
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={
            positions.length === 0 ? { flexGrow: 1 } : { paddingBottom: insets.bottom + 16 }
          }
          ListEmptyComponent={
            <EmptyState
              icon={hasFiltersOrSearch ? 'search-outline' : 'file-tray-outline'}
              title={hasFiltersOrSearch ? 'No matching stock' : 'No stock recorded yet'}
              description={
                hasFiltersOrSearch
                  ? 'Try a different search, or clear the filters.'
                  : 'Stock appears here once something has been booked in. Open a product and use Stock in.'
              }
              {...(hasFiltersOrSearch
                ? {
                    actionLabel: 'Clear filters',
                    onAction: () => {
                      setFilters(EMPTY_INVENTORY_FILTERS);
                      setSearchInput('');
                    },
                  }
                : {
                    // Stock is booked in from a product, so an empty inventory
                    // points at the place where the first step actually is.
                    actionLabel: 'Go to products',
                    onAction: () => {
                      router.push('/products');
                    },
                  })}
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
