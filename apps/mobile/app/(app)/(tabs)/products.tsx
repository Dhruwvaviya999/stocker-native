import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EmptyState, ErrorState, ListSkeleton, OfflineEmptyState, RefreshNotice, StaleNotice } from '@/components/feedback';
import { SearchInput } from '@/components/form';
import { Header } from '@/components/layout';
import { Badge, Button, Text } from '@/components/ui';
import {
  countActiveFilters,
  EMPTY_PRODUCT_FILTERS,
  ProductCard,
  ProductFilterSheet,
  useProductList,
  type ProductFilters,
  type ProductListItem,
} from '@/features/catalog';
import { ScanIconButton } from '@/features/scanner';
import { cn } from '@/lib/cn';
import { useReliableQuery } from '@/lib/query';
import { usePerItemHandler } from '@/lib/use-per-item-handler';
import { useThemeColors } from '@/lib/theme';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { useHasPermission } from '@/store/company-store';

const TOOLBAR_ICON_SIZE = 18;

/** Server-side permission names. These gate what is OFFERED, never what is allowed. */
const CREATE_PRODUCT = 'product:create';

interface ToolbarButtonProps {
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  badge?: number;
  onPress: () => void;
}

function ToolbarButton({ label, icon, badge, onPress }: ToolbarButtonProps) {
  const colors = useThemeColors();

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      className={cn(
        'h-touch-min flex-row items-center gap-1.5 rounded-md border border-border-strong px-3',
        'active:bg-surface-secondary',
      )}
    >
      <Ionicons name={icon} size={TOOLBAR_ICON_SIZE} color={colors.foreground} />
      <Text variant="bodySm" weight="medium">
        {label}
      </Text>
      {badge !== undefined && badge > 0 ? (
        <Badge label={String(badge)} tone="primary" size="sm" />
      ) : null}
    </Pressable>
  );
}

/**
 * The product catalog.
 *
 * A FlatList rather than a ScrollView of cards: virtualisation is what keeps a
 * catalog of a few thousand articles scrollable on a mid-range Android phone.
 * Pages arrive from the server as the user reaches the end — the whole catalog
 * is never in memory, and never fetched to be filtered on the client.
 */
export default function ProductsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const canCreate = useHasPermission(CREATE_PRODUCT);

  const [searchInput, setSearchInput] = useState('');
  const [filters, setFilters] = useState<ProductFilters>(EMPTY_PRODUCT_FILTERS);
  const [filterOpen, setFilterOpen] = useState(false);

  // The FIELD updates on every keystroke so typing never feels laggy; the QUERY
  // follows the debounced value, so "sneaker" is one request rather than seven.
  const debouncedSearch = useDebouncedValue(searchInput);

  const appliedFilters = useMemo<ProductFilters>(
    () => ({ ...filters, search: debouncedSearch }),
    [filters, debouncedSearch],
  );

  const { products, total, query } = useProductList(appliedFilters);
  const activeFilterCount = countActiveFilters(appliedFilters);

  // Says whether these rows are live or saved, and answers a pull-to-refresh
  // that has nowhere to go. See `useReliableQuery`.
  const reliability = useReliableQuery({
    refetch: query.refetch,
    dataUpdatedAt: query.dataUpdatedAt,
    hasData: products.length > 0,
  });

  // Stable identities, so the memoised rows are not invalidated on every render.
  const openProduct = useCallback(
    (productId: string) => router.push({ pathname: '/products/[id]', params: { id: productId } }),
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
  const pressHandler = usePerItemHandler(openProduct);

  const renderItem = useCallback(
    ({ item }: { item: ProductListItem }) => (
      <ProductCard product={item} onPress={pressHandler(item.id)} />
    ),
    [pressHandler],
  );

  const keyExtractor = useCallback((item: ProductListItem) => item.id, []);

  const loadMore = useCallback(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) {
      void query.fetchNextPage();
    }
  }, [query]);

  const hasFiltersOrSearch = activeFilterCount > 0 || debouncedSearch !== '';

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <View className="px-gutter">
        <Header
          large
          title="Products"
          subtitle={query.isSuccess ? `${String(total)} in the catalog` : undefined}
          description="Your articles with their sizes, colours and prices. Tap one for its details."
          right={
            <>
              {/*
                Scanning here answers "what is this thing in my hand?" — a shop
                assistant checking a price or a size. It opens the product the
                barcode belongs to, using the same detail screen everything else
                does.
              */}
              <ScanIconButton
                accessibilityLabel="Scan to find a product"
                onPress={() => router.push({ pathname: '/scan', params: { context: 'lookup' } })}
              />
              {canCreate ? (
                <Button
                  label="New product"
                  size="sm"
                  leftIcon="add"
                  onPress={() => router.push('/products/new')}
                  accessibilityHint="Opens the new product form"
                />
              ) : null}
            </>
          }
        />

        <View className="gap-3 pb-3">
          <SearchInput
            value={searchInput}
            onChangeText={setSearchInput}
            placeholder="Search name, article, SKU or barcode"
          />

          <View className="flex-row items-center gap-2">
            <ToolbarButton
              label="Filter"
              icon="options-outline"
              badge={activeFilterCount}
              onPress={() => setFilterOpen(true)}
            />
            {hasFiltersOrSearch ? (
              <Pressable
                onPress={() => {
                  setFilters(EMPTY_PRODUCT_FILTERS);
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
      </View>

      {reliability.showingSavedData ? (
        <StaleNotice updatedAt={reliability.updatedAt} className="px-gutter" />
      ) : null}

      {reliability.notice === null ? null : (
        <RefreshNotice message={reliability.notice} className="mx-gutter mb-2" />
      )}

      {query.isPending && !reliability.isOffline ? (
        <ListSkeleton label="Loading products" variant="card" rows={6} />
      ) : null}

      {/*
        Offline with nothing saved is NOT an error and NOT an empty catalog. It
        gets its own state, because "No products" here would be a lie about the
        business rather than a fact about the network.
      */}
      {query.isPending && reliability.isOffline ? (
        <OfflineEmptyState subject="products" onRetry={reliability.onRefresh} />
      ) : null}

      {query.isError && !reliability.offlineWithoutData ? (
        <ErrorState
          title="Couldn't load products"
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isError && reliability.offlineWithoutData ? (
        <OfflineEmptyState subject="products" onRetry={reliability.onRefresh} />
      ) : null}

      {query.isSuccess ? (
        <FlatList
          data={products}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          // Fires before the user reaches the very bottom, so the next page is
          // usually already there by the time they get to it.
          onEndReached={loadMore}
          onEndReachedThreshold={0.5}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl refreshing={reliability.refreshing} onRefresh={reliability.onRefresh} />
          }
          contentContainerStyle={
            products.length === 0 ? { flexGrow: 1 } : { paddingBottom: insets.bottom + 16 }
          }
          ListEmptyComponent={
            <EmptyState
              icon={hasFiltersOrSearch ? 'search-outline' : 'cube-outline'}
              title={hasFiltersOrSearch ? 'No matching products' : 'No products yet'}
              description={
                hasFiltersOrSearch
                  ? 'Try a different search, or clear the filters.'
                  : canCreate
                    ? 'Add your first product to start building the catalog.'
                    : 'Ask a manager to add products to this catalog.'
              }
              {...(hasFiltersOrSearch
                ? {
                    actionLabel: 'Clear filters',
                    onAction: () => {
                      setFilters(EMPTY_PRODUCT_FILTERS);
                      setSearchInput('');
                    },
                  }
                : canCreate
                  ? { actionLabel: 'Add product', onAction: () => router.push('/products/new') }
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

      <ProductFilterSheet
        visible={filterOpen}
        filters={appliedFilters}
        onClose={() => setFilterOpen(false)}
        onApply={setFilters}
      />
    </View>
  );
}
