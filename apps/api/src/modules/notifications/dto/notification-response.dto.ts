import type { NotificationPreferenceDocument } from '../schemas/notification-preference.schema';
import type { NotificationDocument } from '../schemas/notification.schema';
import type {
  NotificationReferenceType,
  NotificationType,
} from '../enums/notification-type.enum';

/**
 * Outbound shapes for the notification centre.
 *
 * Type-only, and every projection is an explicit field-by-field copy — the same
 * rule the rest of the application follows. Two things are deliberately absent
 * from everything below: the recipient (the caller is the recipient, by
 * construction) and `stateVersion` (an internal deduplication key that would
 * only invite a client to reason about it).
 */

export interface NotificationMetadataView {
  quantity?: number;
  reorderPoint?: number;
  reorderTarget?: number;
  suggestedReplenishment?: number;
  location?: string;
  variantId?: string;
}

export interface NotificationView {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  isRead: boolean;
  readAt?: string;
  referenceType?: NotificationReferenceType;
  /** A stable id, never a route. The client resolves it through the API. */
  referenceId?: string;
  metadata?: NotificationMetadataView;
  createdAt: string;
}

export interface UnreadCountView {
  count: number;
}

export interface NotificationPreferencesView {
  pushEnabled: boolean;
  lowStockPushEnabled: boolean;
  outOfStockPushEnabled: boolean;
}

export function toNotificationView(document: NotificationDocument): NotificationView {
  const metadata = document.metadata;

  return {
    id: document._id.toString(),
    type: document.type,
    title: document.title,
    body: document.body,
    isRead: document.isRead,
    ...(document.readAt === undefined ? {} : { readAt: document.readAt.toISOString() }),
    ...(document.referenceType === undefined ? {} : { referenceType: document.referenceType }),
    ...(document.referenceId === undefined
      ? {}
      : { referenceId: document.referenceId.toString() }),
    ...(metadata === undefined
      ? {}
      : {
          metadata: {
            ...(metadata.quantity === undefined ? {} : { quantity: metadata.quantity }),
            ...(metadata.reorderPoint === undefined
              ? {}
              : { reorderPoint: metadata.reorderPoint }),
            ...(metadata.reorderTarget === undefined
              ? {}
              : { reorderTarget: metadata.reorderTarget }),
            ...(metadata.suggestedReplenishment === undefined
              ? {}
              : { suggestedReplenishment: metadata.suggestedReplenishment }),
            ...(metadata.location === undefined ? {} : { location: metadata.location }),
            ...(metadata.variant === undefined
              ? {}
              : { variantId: metadata.variant.toString() }),
          },
        }),
    createdAt: document.createdAt.toISOString(),
  };
}

export function toPreferencesView(
  document: NotificationPreferenceDocument,
): NotificationPreferencesView {
  return {
    pushEnabled: document.pushEnabled,
    lowStockPushEnabled: document.lowStockPushEnabled,
    outOfStockPushEnabled: document.outOfStockPushEnabled,
  };
}
