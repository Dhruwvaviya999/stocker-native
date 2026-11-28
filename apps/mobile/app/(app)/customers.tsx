import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, View, RefreshControl } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EmptyState, ErrorState, ListSkeleton, OfflineEmptyState, RefreshNotice, StaleNotice } from '@/components/feedback';
import { SearchInput } from '@/components/form';
import { Header } from '@/components/layout';
import { Button, Text } from '@/components/ui';
import {
  CustomerCard,
  EMPTY_CUSTOMER_FILTERS,
  getSalesErrorMessage,
  useCustomerList,
  type Customer,
  type CustomerFilters,
} from '@/features/sales';
import { cn } from '@/lib/cn';
import { useReliableQuery } from '@/lib/query';
import { usePerItemHandler } from '@/lib/use-per-item-handler';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { useHasPermission } from '@/store/company-store';

/** Server-side permission names. These gate what is OFFERED, never what is allowed. */
const CREATE_CUSTOMER = 'customer:create';

const STATUS_FILTERS: readonly { key: string; label: string; value: boolean | null }[] = [
  { key: 'all', label: 'All', value: null },
  { key: 'active', label: 'Active', value: true },
  { key: 'inactive', label: 'Inactive', value: false },
];

/**
 * The people this company sells to.
 *
 * A FlatList with server-side search and pagination — a customer list is a
 * handful of names for some businesses and thousands for others, and the screen
 * must not assume which.
 *
 * No balances, no lifetime value, no segments. Those are accounting and
 * analytics, and this is a record of who bought what.
 */
export default function CustomersScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const canCreate = useHasPermission(CREATE_CUSTOMER);

  const [searchInput, setSearchInput] = useState('');
  const [filters, setFilters] = useState<CustomerFilters>(EMPTY_CUSTOMER_FILTERS);

  // The FIELD updates on every keystroke so typing never feels laggy; the QUERY
  // follows the debounced value.
  const debouncedSearch = useDebouncedValue(searchInput);

  const appliedFilters = useMemo<CustomerFilters>(
    () => ({ ...filters, search: debouncedSearch }),
    [filters, debouncedSearch],
  );

  const { customers, total, query } = useCustomerList(appliedFilters);

  // Says whether these rows are live or saved, and answers a pull-to-refresh
  // that has nowhere to go. See `useReliableQuery`.
  const reliability = useReliableQuery({
    refetch: query.refetch,
    dataUpdatedAt: query.dataUpdatedAt,
    hasData: customers.length > 0,
  });

  const openCustomer = useCallback(
    (customerId: string) =>
      router.push({ pathname: '/customers/[id]', params: { id: customerId } }),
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
  const pressHandler = usePerItemHandler(openCustomer);

  const renderItem = useCallback(
    ({ item }: { item: Customer }) => (
      <CustomerCard customer={item} onPress={pressHandler(item.id)} />
    ),
    [pressHandler],
  );

  const keyExtractor = useCallback((item: Customer) => item.id, []);

  const loadMore = useCallback(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) {
      void query.fetchNextPage();
    }
  }, [query]);

  const hasFiltersOrSearch = debouncedSearch !== '' || filters.isActive !== null;

  const clearAll = useCallback(() => {
    setFilters(EMPTY_CUSTOMER_FILTERS);
    setSearchInput('');
  }, []);

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <View className="px-gutter">
        <Header
          title="Customers"
          subtitle={query.isSuccess ? `${String(total)} on file` : undefined}
          description="Who you sell to. Open a customer to see what they have bought."
          onBack={() => router.back()}
          right={
            canCreate ? (
              <Button
                label="New customer"
                size="sm"
                leftIcon="add"
                onPress={() => router.push('/customers/new')}
                accessibilityHint="Opens the new customer form"
              />
            ) : undefined
          }
        />

        <View className="flex-row items-center gap-2 pb-3">
          <View className="flex-1">
            <SearchInput
              value={searchInput}
              onChangeText={setSearchInput}
              placeholder="Search name, phone or email"
            />
          </View>
        </View>

        <View className="flex-row gap-2 pb-3">
          {STATUS_FILTERS.map((option) => {
            const selected = filters.isActive === option.value;
            return (
              <Pressable
                key={option.key}
                onPress={() => setFilters((current) => ({ ...current, isActive: option.value }))}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={option.label}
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
                  {option.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      {reliability.showingSavedData ? (
        <StaleNotice updatedAt={reliability.updatedAt} className="px-gutter" />
      ) : null}

      {reliability.notice === null ? null : (
        <RefreshNotice message={reliability.notice} className="mx-gutter mb-2" />
      )}

      {query.isPending && !reliability.isOffline ? (
        <ListSkeleton label="Loading customers" variant="card" rows={6} />
      ) : null}

      {/*
        Offline with nothing saved is neither an error nor an empty result. It
        gets its own state, because an empty list here would be a claim about
        the business rather than a fact about the network.
      */}
      {query.isPending && reliability.isOffline ? (
        <OfflineEmptyState subject="customers" onRetry={reliability.onRefresh} />
      ) : null}

      {query.isError && !reliability.offlineWithoutData ? (
        <ErrorState
          title="Couldn't load customers"
          description={getSalesErrorMessage(query.error)}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isError && reliability.offlineWithoutData ? (
        <OfflineEmptyState subject="customers" onRetry={reliability.onRefresh} />
      ) : null}

      {query.isSuccess ? (
        <FlatList
          data={customers}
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
            customers.length === 0 ? { flexGrow: 1 } : { paddingBottom: insets.bottom + 16 }
          }
          ListEmptyComponent={
            <EmptyState
              icon={hasFiltersOrSearch ? 'search-outline' : 'people-outline'}
              title={hasFiltersOrSearch ? 'No matching customers' : 'No customers yet'}
              description={
                hasFiltersOrSearch
                  ? 'Try a different search, or clear the filters.'
                  : 'Sales can be recorded without one — add a customer only when the name is worth keeping.'
              }
              {...(hasFiltersOrSearch
                ? { actionLabel: 'Clear filters', onAction: clearAll }
                : canCreate
                  ? { actionLabel: 'New customer', onAction: () => router.push('/customers/new') }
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
