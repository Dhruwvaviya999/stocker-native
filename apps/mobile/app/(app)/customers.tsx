import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EmptyState, ErrorState, LoadingState } from '@/components/feedback';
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

  const openCustomer = useCallback(
    (customerId: string) =>
      router.push({ pathname: '/customers/[id]', params: { id: customerId } }),
    [router],
  );

  const renderItem = useCallback(
    ({ item }: { item: Customer }) => (
      <CustomerCard customer={item} onPress={() => openCustomer(item.id)} />
    ),
    [openCustomer],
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
          onBack={() => router.back()}
          right={
            canCreate ? (
              <Button
                label="New"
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

      {query.isPending ? <LoadingState label="Loading customers" /> : null}

      {query.isError ? (
        <ErrorState
          title="Couldn't load customers"
          description={getSalesErrorMessage(query.error)}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isSuccess ? (
        <FlatList
          data={customers}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          onEndReached={loadMore}
          onEndReachedThreshold={0.5}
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
