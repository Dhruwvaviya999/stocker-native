import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { EmptyState, ErrorState, ListSkeleton } from '@/components/feedback';
import { SearchInput } from '@/components/form';
import { Header } from '@/components/layout';
import { Button, Text } from '@/components/ui';
import {
  EMPTY_SUPPLIER_FILTERS,
  getPurchasingErrorMessage,
  SupplierCard,
  useSupplierList,
  type Supplier,
  type SupplierFilters,
} from '@/features/purchasing';
import { cn } from '@/lib/cn';
import { useDebouncedValue } from '@/lib/use-debounced-value';
import { useHasPermission } from '@/store/company-store';

/** Server-side permission names. These gate what is OFFERED, never what is allowed. */
const CREATE_SUPPLIER = 'supplier:create';

/**
 * The businesses this company buys from.
 *
 * A FlatList with server-side search and pagination — a supplier list is small
 * for most businesses and large for some, and the screen must not assume which.
 */
export default function SuppliersScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const canCreate = useHasPermission(CREATE_SUPPLIER);

  const [searchInput, setSearchInput] = useState('');
  const [filters, setFilters] = useState<SupplierFilters>(EMPTY_SUPPLIER_FILTERS);

  // The FIELD updates on every keystroke so typing never feels laggy; the QUERY
  // follows the debounced value.
  const debouncedSearch = useDebouncedValue(searchInput);

  const appliedFilters = useMemo<SupplierFilters>(
    () => ({ ...filters, search: debouncedSearch }),
    [filters, debouncedSearch],
  );

  const { suppliers, total, query } = useSupplierList(appliedFilters);

  const openSupplier = useCallback(
    (supplierId: string) =>
      router.push({ pathname: '/suppliers/[id]', params: { id: supplierId } }),
    [router],
  );

  const renderItem = useCallback(
    ({ item }: { item: Supplier }) => (
      <SupplierCard supplier={item} onPress={() => openSupplier(item.id)} />
    ),
    [openSupplier],
  );

  const keyExtractor = useCallback((item: Supplier) => item.id, []);

  const loadMore = useCallback(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) {
      void query.fetchNextPage();
    }
  }, [query]);

  const hasFiltersOrSearch = debouncedSearch !== '' || filters.isActive !== null;

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <View className="px-gutter">
        <Header
          title="Suppliers"
          subtitle={query.isSuccess ? `${String(total)} on file` : undefined}
          description="Who you buy stock from. Open a supplier to see their orders."
          onBack={() => router.back()}
          right={
            canCreate ? (
              <Button
                label="New supplier"
                size="sm"
                leftIcon="add"
                onPress={() => router.push('/suppliers/new')}
                accessibilityHint="Opens the new supplier form"
              />
            ) : undefined
          }
        />

        <View className="gap-3 pb-3">
          <SearchInput
            value={searchInput}
            onChangeText={setSearchInput}
            placeholder="Search name, contact or phone"
          />

          <View className="flex-row items-center gap-2">
            {([
              { label: 'Active', value: true },
              { label: 'Inactive', value: false },
            ] as const).map((option) => {
              const selected = filters.isActive === option.value;
              return (
                <Pressable
                  key={option.label}
                  onPress={() => {
                    // Tapping the active chip clears it. A filter you cannot turn
                    // off without hunting for a "clear" button is a trap.
                    setFilters((current) => ({
                      ...current,
                      isActive: selected ? null : option.value,
                    }));
                  }}
                  accessibilityRole="button"
                  accessibilityState={{ selected }}
                  accessibilityLabel={option.label}
                  className={cn(
                    'h-touch-min justify-center rounded-md border px-3',
                    selected ? 'border-primary bg-primary-subtle' : 'border-border-strong',
                    !selected && 'active:bg-surface-secondary',
                  )}
                >
                  <Text
                    variant="bodySm"
                    weight="medium"
                    tone={selected ? 'primary' : 'default'}
                  >
                    {option.label}
                  </Text>
                </Pressable>
              );
            })}

            {hasFiltersOrSearch ? (
              <Pressable
                onPress={() => {
                  setFilters(EMPTY_SUPPLIER_FILTERS);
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

      {query.isPending ? <ListSkeleton label="Loading suppliers" variant="card" rows={6} /> : null}

      {query.isError ? (
        <ErrorState
          title="Couldn't load suppliers"
          description={getPurchasingErrorMessage(query.error)}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isSuccess ? (
        <FlatList
          data={suppliers}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          onEndReached={loadMore}
          onEndReachedThreshold={0.5}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={
            suppliers.length === 0 ? { flexGrow: 1 } : { paddingBottom: insets.bottom + 16 }
          }
          ListEmptyComponent={
            <EmptyState
              icon={hasFiltersOrSearch ? 'search-outline' : 'people-outline'}
              title={hasFiltersOrSearch ? 'No matching suppliers' : 'No suppliers yet'}
              description={
                hasFiltersOrSearch
                  ? 'Try a different search, or clear the filters.'
                  : canCreate
                    ? 'Add the businesses you buy stock from to start raising purchase orders.'
                    : 'Ask a manager to add suppliers.'
              }
              {...(hasFiltersOrSearch
                ? {
                    actionLabel: 'Clear filters',
                    onAction: () => {
                      setFilters(EMPTY_SUPPLIER_FILTERS);
                      setSearchInput('');
                    },
                  }
                : canCreate
                  ? { actionLabel: 'Add supplier', onAction: () => router.push('/suppliers/new') }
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
