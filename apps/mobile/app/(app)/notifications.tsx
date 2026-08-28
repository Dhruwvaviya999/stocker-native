import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';

import { EmptyState, ErrorState, ListSkeleton, OfflineEmptyState, RefreshNotice, StaleNotice } from '@/components/feedback';
import { Header, Screen } from '@/components/layout';
import { Button, Text } from '@/components/ui';
import {
  NotificationRow,
  notificationInventoryId,
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotificationList,
  type Notification,
  type NotificationFilters,
} from '@/features/notifications';
import { getUserMessage, normalizeError } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useReliableQuery } from '@/lib/query';

/**
 * The notification centre.
 *
 * ============ WHAT A NOTIFICATION IS, ON THIS SCREEN ============
 * A record of something that happened, addressed to the person reading it. It
 * is NOT a live view of stock: a notification saying "Low stock: Air Max" was
 * true when it was raised, and the position it points at may well have been
 * restocked since. That is why tapping one navigates to the POSITION rather
 * than rendering the numbers held in the notification — the notification says
 * what happened, the position says what is true now.
 * ===============================================================
 */
export default function NotificationsScreen() {
  const router = useRouter();
  const [filters, setFilters] = useState<NotificationFilters>({ unreadOnly: false });

  const { notifications, total, query } = useNotificationList(filters);
  const markRead = useMarkNotificationRead();
  const markAllRead = useMarkAllNotificationsRead();

  const reliable = useReliableQuery({
    refetch: query.refetch,
    dataUpdatedAt: query.dataUpdatedAt,
    hasData: notifications.length > 0,
  });

  const open = useCallback(
    (notification: Notification) => {
      // Marked read WITHOUT waiting. A tap that does nothing for two seconds on
      // a slow connection is a tap somebody repeats; the badge corrects itself
      // on the next refresh either way.
      if (!notification.isRead) markRead.mutate(notification.id);

      const inventoryId = notificationInventoryId(notification);
      if (inventoryId !== null) router.push(`/inventory/${inventoryId}`);
    },
    [markRead, router],
  );

  const renderItem = useCallback(
    ({ item }: { item: Notification }) => (
      <NotificationRow
        notification={item}
        canOpen={notificationInventoryId(item) !== null}
        onPress={() => { open(item); }}
      />
    ),
    [open],
  );

  function toggleUnreadOnly(): void {
    setFilters((current) => ({ unreadOnly: !current.unreadOnly }));
  }

  if (query.isPending) {
    return (
      <Screen>
        <Header title="Notifications" onBack={() => router.back()} />
        <ListSkeleton label="Loading notifications" variant="row" rows={6} />
      </Screen>
    );
  }

  if (query.isError && notifications.length === 0) {
    return (
      <Screen>
        <Header title="Notifications" onBack={() => router.back()} />
        <ErrorState
          description={getUserMessage(normalizeError(query.error))}
          onRetry={() => { void query.refetch(); }}
        />
      </Screen>
    );
  }

  return (
    <Screen>
      <Header title="Notifications" onBack={() => router.back()} />

      <View className="flex-row items-center justify-between gap-2 px-gutter py-2">
        {/*
          A two-state filter as a button rather than a segmented control: there
          are exactly two states, and the label can then say which one is next
          instead of which one is current.
        */}
        <Button
          label={filters.unreadOnly ? 'Showing unread' : 'Show unread only'}
          variant={filters.unreadOnly ? 'primary' : 'secondary'}
          size="sm"
          leftIcon={filters.unreadOnly ? 'filter' : 'filter-outline'}
          onPress={toggleUnreadOnly}
        />
        <Button
          label="Mark all read"
          variant="ghost"
          size="sm"
          onPress={() => { markAllRead.mutate(); }}
          loading={markAllRead.isPending}
          // Nothing unread and nothing on screen is nothing to mark. The button
          // stays visible so its absence is never mistaken for a missing
          // feature; it is simply inert.
          disabled={total === 0}
        />
      </View>

      {reliable.notice === null ? null : (
        <RefreshNotice message={reliable.notice} className="mx-gutter" />
      )}
      {reliable.showingSavedData ? (
        <StaleNotice updatedAt={reliable.updatedAt} className="mx-gutter" />
      ) : null}

      <FlatList
        data={notifications}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        contentContainerClassName={cn(notifications.length === 0 && 'flex-1')}
        refreshControl={
          <RefreshControl refreshing={reliable.refreshing} onRefresh={reliable.onRefresh} />
        }
        onEndReachedThreshold={0.4}
        onEndReached={() => {
          if (query.hasNextPage && !query.isFetchingNextPage) void query.fetchNextPage();
        }}
        ListEmptyComponent={
          reliable.offlineWithoutData ? (
            <OfflineEmptyState subject="notifications" onRetry={reliable.onRefresh} />
          ) : (
            <EmptyState
              icon="notifications-off-outline"
              title={filters.unreadOnly ? 'Nothing unread' : 'No notifications'}
              description={
                filters.unreadOnly
                  ? 'Everything here has been read.'
                  : 'Low-stock and out-of-stock alerts will appear here. Set a reorder point on a stock position to start getting them.'
              }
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
