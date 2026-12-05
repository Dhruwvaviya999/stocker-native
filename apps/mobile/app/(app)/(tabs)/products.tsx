import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, RefreshControl, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import {
  EmptyState,
  ErrorState,
  ListSkeleton,
  OfflineEmptyState,
  RefreshNotice,
  StaleNotice,
} from '@/components/feedback';
import { SearchInput } from '@/components/form';
import { Header } from '@/components/layout';
import { Fab, FAB_CLEARANCE } from '@/components/ui';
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
import { useReliableQuery } from '@/lib/query';
import { usePerItemHandler } from '@/lib/use-per-item-handler';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { useHasPermission } from '@/store/company-store';

/** Server-side permission names. These gate what is OFFERED, never what is allowed. */
const CREATE_PRODUCT = 'product:create';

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
  // Lets the last row scroll clear of the New product button.
  const fabClearance = canCreate ? FAB_CLEARANCE : 0;

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <View className="px-gutter">
        <Header
          large
          title="Products"
          subtitle={query.isSuccess ? `${String(total)} in the catalog` : undefined}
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
            </>
          }
        />

        <View className="pb-3">
          <SearchInput
            value={searchInput}
            onChangeText={setSearchInput}
            placeholder="Search name, article, SKU or barcode"
            filter={{
              onPress: () => setFilterOpen(true),
              activeCount: activeFilterCount,
              accessibilityLabel: 'Filter and sort',
            }}
          />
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
        <OfflineEmptyState onRetry={reliability.onRefresh} />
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
        <OfflineEmptyState onRetry={reliability.onRefresh} />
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
            products.length === 0
              ? { flexGrow: 1, paddingBottom: fabClearance }
              : { paddingBottom: insets.bottom + 16 + fabClearance }
          }
          ListEmptyComponent={
            <EmptyState
              icon={hasFiltersOrSearch ? 'search-outline' : 'cube-outline'}
              title={hasFiltersOrSearch ? 'No matching products' : 'No products yet'}
              {...(hasFiltersOrSearch
                ? {
                    actionLabel: 'Clear filters',
                    onAction: () => {
                      setFilters(EMPTY_PRODUCT_FILTERS);
                      setSearchInput('');
                    },
                  }
                : {})}
            />
          }
          ListFooterComponent={
            query.isFetchingNextPage ? (
              <View className="items-center py-6">
                <ActivityIndicator />
              </View>
            ) : undefined
          }
        />
      ) : null}

      <ProductFilterSheet
        visible={filterOpen}
        filters={appliedFilters}
        onClose={() => setFilterOpen(false)}
        onApply={setFilters}
      />

      {canCreate ? (
        <Fab
          label="New product"
          icon="add"
          aboveTabBar
          accessibilityHint="Opens the new product form"
          onPress={() => router.push('/products/new')}
        />
      ) : null}
    </View>
  );
}
