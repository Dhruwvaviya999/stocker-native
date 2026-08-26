import Ionicons from '@expo/vector-icons/Ionicons';
import { memo } from 'react';
import { Pressable, View } from 'react-native';

import type { IoniconName } from '@/components/ui';
import { Text } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useThemeColors } from '@/lib/theme';

import type { Notification, NotificationType } from './types';

const ICON_SIZE = 20;
const UNREAD_DOT_SIZE = 8;

const ICON: Readonly<Record<NotificationType, IoniconName>> = {
  LOW_STOCK: 'alert-circle-outline',
  OUT_OF_STOCK: 'close-circle-outline',
};

/**
 * Warning for low, destructive for empty — the same distinction the stock-state
 * badge draws, for the same reason: one is "act today", the other is "a sale is
 * already being lost".
 */
const TINT: Readonly<Record<NotificationType, 'warning' | 'destructive'>> = {
  LOW_STOCK: 'warning',
  OUT_OF_STOCK: 'destructive',
};

/**
 * How long ago, in the shortest true form.
 *
 * "3h" not "3 hours ago", because this sits at the end of a row that already
 * has a title and a body competing for width. Falls back to a date past a week,
 * where a relative figure stops being useful — nobody counts in days after that.
 */
export function formatRelativeTime(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';

  const seconds = Math.max(0, Math.round((now - then) / 1000));
  if (seconds < 60) return 'now';

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)}m`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)}h`;

  const days = Math.floor(hours / 24);
  if (days < 7) return `${String(days)}d`;

  return new Date(then).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

export interface NotificationRowProps {
  notification: Notification;
  onPress: () => void;
  /** False when the notification points at something this app cannot open. */
  canOpen: boolean;
}

function NotificationRowComponent({ notification, onPress, canOpen }: NotificationRowProps) {
  const colors = useThemeColors();
  const tint = TINT[notification.type];
  const unread = !notification.isRead;

  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={`${unread ? 'Unread. ' : ''}${notification.title}. ${notification.body}`}
      accessibilityHint={canOpen ? 'Opens the stock position' : 'Marks this as read'}
      className={cn(
        'min-h-touch-min flex-row items-start gap-3 border-b border-border px-gutter py-3',
        'active:bg-surface-secondary',
        // Unread rows are tinted, not bolded alone: weight alone is hard to
        // judge without a read row next to it for comparison.
        unread && 'bg-surface-secondary/60',
      )}
    >
      <View
        className={cn(
          'mt-0.5 h-9 w-9 items-center justify-center rounded-full',
          tint === 'warning' ? 'bg-warning-subtle' : 'bg-destructive-subtle',
        )}
      >
        <Ionicons name={ICON[notification.type]} size={ICON_SIZE} color={colors[tint]} />
      </View>

      <View className="flex-1 gap-0.5">
        <Text variant="body" weight={unread ? 'semibold' : 'medium'} numberOfLines={2}>
          {notification.title}
        </Text>
        <Text variant="caption" tone="subtle" numberOfLines={2}>
          {notification.body}
        </Text>
      </View>

      <View className="items-end gap-1.5">
        <Text variant="caption" tone="subtle">
          {formatRelativeTime(notification.createdAt)}
        </Text>
        {unread ? (
          <View
            // Decorative: "Unread" is already in the row's accessibility label,
            // and a screen reader announcing an unlabelled dot helps nobody.
            accessibilityElementsHidden
            importantForAccessibility="no"
            style={{ width: UNREAD_DOT_SIZE, height: UNREAD_DOT_SIZE }}
            className="rounded-full bg-primary"
          />
        ) : null}
      </View>
    </Pressable>
  );
}

/**
 * Memoised: a FlatList re-renders every visible row whenever the parent does,
 * and marking one read re-renders the parent.
 */
export const NotificationRow = memo(NotificationRowComponent);
