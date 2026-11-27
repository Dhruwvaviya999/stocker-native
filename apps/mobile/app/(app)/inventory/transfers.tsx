import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback } from 'react';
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
import { Header } from '@/components/layout';
import {
  getStockErrorMessage,
  TransferRecordRow,
  useTransferList,
  type StockTransfer,
} from '@/features/inventory';
import { useReliableQuery } from '@/lib/query';

/**
 * Transfer records, newest first: `TR-2026-000012 · 6 · Godown → Shop`.
 *
 * Read-only, like the ledger it summarises. Optionally scoped to one variant via
 * `?variantId=`. Transfers made before records existed are not listed here;
 * they are still in the movement history.
 */
export default function TransfersScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ variantId?: string }>();

  const variantId =
    params.variantId !== undefined && params.variantId !== '' ? params.variantId : null;
  const { transfers, total, query } = useTransferList(variantId);

  const reliability = useReliableQuery({
    refetch: query.refetch,
    dataUpdatedAt: query.dataUpdatedAt,
    hasData: transfers.length > 0,
  });

  const renderItem = useCallback(
    ({ item }: { item: StockTransfer }) => (
      <TransferRecordRow transfer={item} hideProduct={variantId !== null} />
    ),
    [variantId],
  );
  const keyExtractor = useCallback((item: StockTransfer) => item.id, []);

  const loadMore = useCallback(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) {
      void query.fetchNextPage();
    }
  }, [query]);

  return (
    <View className="flex-1 bg-background" style={{ paddingTop: insets.top }}>
      <View className="px-gutter">
        <Header
          title="Transfers"
          subtitle={
            query.isSuccess
              ? `${String(total)} recorded${variantId === null ? '' : ' for this item'}`
              : undefined
          }
          onBack={() => router.back()}
        />
      </View>

      {reliability.showingSavedData ? (
        <StaleNotice updatedAt={reliability.updatedAt} className="px-gutter" />
      ) : null}

      {reliability.notice === null ? null : (
        <RefreshNotice message={reliability.notice} className="mx-gutter mb-2" />
      )}

      {query.isPending && !reliability.isOffline ? (
        <ListSkeleton label="Loading transfers" variant="row" rows={7} />
      ) : null}

      {query.isPending && reliability.isOffline ? (
        <OfflineEmptyState subject="the transfers" onRetry={reliability.onRefresh} />
      ) : null}

      {query.isError && !reliability.offlineWithoutData ? (
        <ErrorState
          title="Couldn't load transfers"
          description={getStockErrorMessage(query.error)}
          onRetry={() => {
            void query.refetch();
          }}
        />
      ) : null}

      {query.isError && reliability.offlineWithoutData ? (
        <OfflineEmptyState subject="the transfers" onRetry={reliability.onRefresh} />
      ) : null}

      {query.isSuccess ? (
        <FlatList
          data={transfers}
          renderItem={renderItem}
          keyExtractor={keyExtractor}
          onEndReached={loadMore}
          onEndReachedThreshold={0.5}
          refreshControl={
            <RefreshControl refreshing={reliability.refreshing} onRefresh={reliability.onRefresh} />
          }
          contentContainerStyle={
            transfers.length === 0 ? { flexGrow: 1 } : { paddingBottom: insets.bottom + 16 }
          }
          ListEmptyComponent={
            <EmptyState
              icon="swap-horizontal"
              title="No transfers yet"
              description="Every move between the shop and the godown gets a number and is listed here."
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
