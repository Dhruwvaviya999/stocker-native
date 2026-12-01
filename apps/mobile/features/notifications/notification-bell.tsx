import Ionicons from '@expo/vector-icons/Ionicons';
import { useRouter } from 'expo-router';
import { View } from 'react-native';

import { Pressable, Text } from '@/components/ui';
import { useThemeColors } from '@/lib/theme';

import { useUnreadNotificationCount } from './use-notifications';

const ICON_SIZE = 22;

/**
 * Anything past this is shown as "99+".
 *
 * Not a display nicety — a four-digit badge stops being a number and becomes a
 * shape. Past a hundred the exact figure changes no decision anybody makes; the
 * message is "a lot, go and look".
 */
const MAX_DISPLAYED = 99;

export function formatBadgeCount(count: number): string {
  return count > MAX_DISPLAYED ? `${String(MAX_DISPLAYED)}+` : String(count);
}

export interface NotificationBellProps {
  /** Where tapping goes. Overridable so a test can assert it without a router. */
  onPress?: () => void;
}

/**
 * The bell, with its unread count.
 *
 * ============ WHY THE COUNT IS ITS OWN REQUEST ============
 * `useUnreadNotificationCount` hits a dedicated endpoint that counts on the
 * server and returns one integer. The alternative — reading `meta.total` from a
 * list — would ship a page of notification titles to render a number, on a
 * screen where the list is usually never opened.
 *
 * It also returns ZERO rather than null while loading, so the bell never wears
 * a badge it cannot justify. A badge is an invitation, and an invitation to an
 * empty screen is worse than no badge at all.
 * =========================================================
 */
export function NotificationBell({ onPress }: NotificationBellProps) {
  const colors = useThemeColors();
  const router = useRouter();
  const count = useUnreadNotificationCount();

  const open = onPress ?? (() => { router.push('/notifications'); });
  const hasUnread = count > 0;

  return (
    <Pressable
      onPress={open}
      accessibilityRole="button"
      accessibilityLabel={
        hasUnread
          ? `Notifications, ${String(count)} unread`
          : 'Notifications'
      }
      hitSlop={8}
      className="min-h-touch-min min-w-touch-min items-center justify-center active:opacity-70"
    >
      <View>
        <Ionicons
          name={hasUnread ? 'notifications' : 'notifications-outline'}
          size={ICON_SIZE}
          color={colors.foreground}
        />
        {hasUnread ? (
          <View
            // Decorative: the count is already in the accessibility label above,
            // and reading it twice is worse than reading it once.
            accessibilityElementsHidden
            importantForAccessibility="no"
            className="absolute -right-2 -top-1.5 min-w-[18px] items-center justify-center rounded-full bg-destructive px-1"
          >
            <Text
              variant="caption"
              weight="bold"
              tone="onDestructive"
              className="text-[10px] leading-[14px]"
            >
              {formatBadgeCount(count)}
            </Text>
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}
