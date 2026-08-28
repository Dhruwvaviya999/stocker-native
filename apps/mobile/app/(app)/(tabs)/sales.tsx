import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, ScrollView, View, RefreshControl } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EmptyState, ErrorState, ListSkeleton, OfflineEmptyState, RefreshNotice, StaleNotice } from '@/components/feedback';
import { SearchInput } from '@/components/form';
import { Header } from '@/components/layout';
import { Button, Text } from '@/components/ui';
import {
  EMPTY_SALE_FILTERS,
  getSalesErrorMessage,
  SALE_STATUS_LABEL,
  SALE_STATUSES,
  SaleCard,
  useSaleList,
  type SaleFilters,
  type SaleListItem,
} from '@/features/sales';
import { cn } from '@/lib/cn';
import { useReliableQuery } from '@/lib/query';
import { usePerItemHandler } from '@/lib/use-per-item-handler';
import { useThemeColors } from '@/lib/theme';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { useHasPermission } from '@/store/company-store';

/** Server-side permission names. These gate what is OFFERED, never what is allowed. */
const CREATE_SALE = 'sale:create';
const READ_CUSTOMERS = 'customer:read';

/**
 * Sales.
 *
 * A FlatList with server-side search, filtering and pagination. The whole list
 * is never in memory and never fetched to be filtered on the device.
 *
 * No dashboard, no revenue figures and no analytics. The status chips are a
 * filter, not a report.
 */
export default function SalesScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();

  const canCreate = useHasPermission(CREATE_SALE);
  const canReadCustomers = useHasPermission(READ_CUSTOMERS);

  const [searchInput, setSearchInput] = useState('');
  const [filters, setFilters] = useState<SaleFilters>(EMPTY_SALE_FILTERS);

  // The FIELD updates on every keystroke so typing never feels laggy; the QUERY
  // follows the debounced value.
  const debouncedSearch = useDebouncedValue(searchInput);

  const appliedFilters = useMemo<SaleFilters>(
    () => ({ ...filters, search: debouncedSearch }),
    [filters, debouncedSearch],
  );

  const { sales, total, query } = useSaleList(appliedFilters);

  // Says whether these rows are live or saved, and answers a pull-to-refresh
  // that has nowhere to go. See `useReliableQuery`.
  const reliability = useReliableQuery({
    refetch: query.refetch,
    dataUpdatedAt: query.dataUpdatedAt,
    hasData: sales.length > 0,
  });

  const openSale = useCallback(
    (saleId: string) => router.push({ pathname: '/sales/[id]', params: { id: saleId } }),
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
  const pressHandler = usePerItemHandler(openSale);

  const renderItem = useCallback(
    ({ item }: { item: SaleListItem }) => (
      <SaleCard sale={item} onPress={pressHandler(item.id)} />
    ),
    [pressHandler],
  );

  const keyExtractor = useCallback((item: SaleListItem) => item.id, []);

  const loadMore = useCallback(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) {
      void query.fetchNextPage();
    }
  }, [query]);

  const hasFiltersOrSearch = debouncedSearch !== '' || filters.status !== null;

  const clearAll = useCallback(() => {
    setFilters(EMPTY_SALE_FILTERS);
    setSearchInput('');
  }, []);

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <View className="px-gutter">
        <Header
          large
          title="Sales"
          subtitle={query.isSuccess ? `${String(total)} sales` : undefined}
          right={
            <View className="flex-row items-center gap-2">
              {canReadCustomers ? (
                <Pressable
                  onPress={() => router.push('/customers')}
                  accessibilityRole="button"
                  accessibilityLabel="Customers"
                  accessibilityHint="Opens the customer list"
                  className="h-touch-min w-touch-min items-center justify-center rounded-full active:bg-surface-secondary"
                >
                  <Ionicons name="people-outline" size={22} color={colors.foreground} />
                </Pressable>
              ) : null}
              {canCreate ? (
                <Button
                  label="New"
                  size="sm"
                  leftIcon="add"
                  onPress={() => router.push('/sales/new')}
                  accessibilityHint="Opens the new sale form"
                />
              ) : null}
            </View>
          }
        />

        <View className="gap-3 pb-3">
          <SearchInput
            value={searchInput}
            onChangeText={setSearchInput}
            placeholder="Search sale number, customer or phone"
          />
        </View>
      </View>

      {/*
        Outside the gutter so the chips scroll edge to edge — a row that stops
        short of the screen edge reads as clipped rather than scrollable.
      */}
      <View className="gap-2 pb-3">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, gap: 8 }}
          className="grow-0"
        >
          {SALE_STATUSES.map((status) => {
            const selected = filters.status === status;
            return (
              <Pressable
                key={status}
                onPress={() => {
                  // Tapping the active chip clears it.
                  setFilters((current) => ({ ...current, status: selected ? null : status }));
                }}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={SALE_STATUS_LABEL[status]}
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
                  {SALE_STATUS_LABEL[status]}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {hasFiltersOrSearch ? (
          <Pressable
            onPress={clearAll}
            accessibilityRole="button"
            accessibilityLabel="Clear filters and search"
            className="h-touch-min justify-center px-gutter active:opacity-60"
          >
            <Text variant="bodySm" tone="primary" weight="medium">
              Clear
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
        <ListSkeleton label="Loading sales" variant="card" rows={5} />
      ) : null}

      {/*
        Offline with nothing saved is neither an error nor an empty result. It
        gets its own state, because an empty list here would be a claim about
        the business rather than a fact about the network.
      */}
      {query.isPending && reliability.isOffline ? (
        <OfflineEmptyState subject="sales" onRetry={reliability.onRefresh} />
      ) : null}

      {query.isError && !reliability.offlineWithoutData ? (
        <ErrorState
          title="Couldn't load sales"
          description={getSalesErrorMessage(query.error)}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isError && reliability.offlineWithoutData ? (
        <OfflineEmptyState subject="sales" onRetry={reliability.onRefresh} />
      ) : null}

      {query.isSuccess ? (
        <FlatList
          data={sales}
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
            sales.length === 0 ? { flexGrow: 1 } : { paddingBottom: insets.bottom + 16 }
          }
          ListEmptyComponent={
            <EmptyState
              icon={hasFiltersOrSearch ? 'search-outline' : 'cart-outline'}
              title={hasFiltersOrSearch ? 'No matching sales' : 'No sales yet'}
              description={
                hasFiltersOrSearch
                  ? 'Try a different search, or clear the filters.'
                  : canCreate
                    ? 'Record your first sale to start moving stock out.'
                    : 'Ask a colleague to record a sale.'
              }
              {...(hasFiltersOrSearch
                ? { actionLabel: 'Clear filters', onAction: clearAll }
                : canCreate
                  ? { actionLabel: 'New sale', onAction: () => router.push('/sales/new') }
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
