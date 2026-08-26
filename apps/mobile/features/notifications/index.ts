export {
  deactivatePushToken,
  fetchNotificationPreferences,
  fetchNotifications,
  fetchUnreadCount,
  markAllNotificationsRead,
  markNotificationRead,
  registerPushToken,
  updateNotificationPreferences,
} from './api';
export type { NotificationPageQuery, Page } from './api';

export { NotificationBell, formatBadgeCount } from './notification-bell';
export type { NotificationBellProps } from './notification-bell';

export { NotificationRow, formatRelativeTime } from './notification-row';
export type { NotificationRowProps } from './notification-row';

export {
  acquirePushToken,
  currentPushToken,
  describeToken,
  ensurePushRegistration,
  resetPushTokenForTesting,
  retirePushRegistration,
} from './push';
export type { PushRegistration, PushTokenResult, PushUnavailableReason } from './push';

export {
  EMPTY_NOTIFICATION_FILTERS,
  NOTIFICATION_TYPE_LABEL,
  notificationMetadataSchema,
  notificationPreferencesSchema,
  notificationSchema,
  notificationInventoryId,
  notificationTypeSchema,
  unreadCountSchema,
} from './types';
export type {
  Notification,
  NotificationFilters,
  NotificationMetadata,
  NotificationPreferences,
  NotificationReferenceType,
  NotificationType,
  PushPlatform,
  UnreadCount,
} from './types';

export {
  inventoryIdFromPushData,
  useNotificationTapHandler,
  usePushRegistration,
} from './use-push-lifecycle';

export {
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotificationList,
  useNotificationPreferences,
  useOpenNotification,
  useUnreadNotificationCount,
  useUpdateNotificationPreferences,
} from './use-notifications';
export type { NotificationListResult, NotificationMutation } from './use-notifications';
