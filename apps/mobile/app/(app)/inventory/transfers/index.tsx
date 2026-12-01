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
import { Fab, FAB_CLEARANCE } from '@/components/ui';
import {
  getStockErrorMessage,
  TransferRecordRow,
  useTransferList,
  type StockTransfer,
} from '@/features/inventory';
import { useReliableQuery } from '@/lib/query';
import { useHasPermission } from '@/store/company-store';

/**
 * Transfer records, newest first: `TR-2026-000012 · 6 · Godown → Shop`.
 *
 * Read-only, like the ledger it summarises; a row opens the transfer with all
 * its lines. Optionally scoped to one variant via `?variantId=`. Transfers made
 * before records existed are not listed here; they are still in the movement
 * history. Someone who may transfer starts a new multi-item transfer from here.
 */
export default function TransfersScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ variantId?: string }>();

  const variantId =
    params.variantId !== undefined && params.variantId !== '' ? params.variantId : null;
  const { transfers, total, query } = useTransferList(variantId);
  const canTransfer = useHasPermission('inventory:transfer');

  const reliability = useReliableQuery({
    refetch: query.refetch,
    dataUpdatedAt: query.dataUpdatedAt,
    hasData: transfers.length > 0,
  });

  const goBack = (): void => {
    if (router.canGoBack()) {
      router.back();
      return;
    }
    // A deep link straight into this screen has nothing to go back to.
    router.replace('/inventory');
  };

  const openTransfer = useCallback(
    (transfer: StockTransfer) => {
      router.push({ pathname: '/inventory/transfers/[id]', params: { id: transfer.id } });
    },
    [router],
  );

  const renderItem = useCallback(
    ({ item }: { item: StockTransfer }) => (
      <TransferRecordRow transfer={item} onPress={openTransfer} />
    ),
    [openTransfer],
  );
  const keyExtractor = useCallback((item: StockTransfer) => item.id, []);

  const loadMore = useCallback(() => {
    if (query.hasNextPage && !query.isFetchingNextPage) {
      void query.fetchNextPage();
    }
  }, [query]);

  // Room for the last row to scroll clear of the New transfer button floating over the list.
  const fabClearance = canTransfer ? FAB_CLEARANCE : 0;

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
          description="Stock moved between Shop and Godown, one record per transfer."
          onBack={goBack}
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
            transfers.length === 0
              ? { flexGrow: 1, paddingBottom: fabClearance }
              : { paddingBottom: insets.bottom + 16 + fabClearance }
          }
          ListEmptyComponent={
            // Not "no transfers": a company that moved stock before transfers
            // were numbered has those moves in the ledger, not here.
            <EmptyState
              icon="swap-horizontal"
              title="No numbered transfers yet"
              description="Transfers now get a number and are listed here. Earlier transfers are in Movement history."
              actionLabel="Movement history"
              // `dismissTo`, not `push`: Transfers is opened from Movement
              // history, so this returns to it instead of stacking a second
              // copy; from a link, with nothing below, it replaces this screen.
              onAction={() => router.dismissTo('/inventory/movements')}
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

      {canTransfer ? (
        <Fab
          label="New transfer"
          icon="add"
          onPress={() => router.push('/inventory/transfers/new')}
          accessibilityHint="Starts a transfer of several items"
        />
      ) : null}
    </View>
  );
}
