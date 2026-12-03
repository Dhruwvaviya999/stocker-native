/**
 * What a notification is about.
 *
 * Values are a wire contract shared with the mobile client — never rename, only
 * add. Deliberately SHORT: Phase 12 is about inventory attention, and adding
 * `SALE_FULFILLED` or `PURCHASE_RECEIVED` merely to make the feature look
 * bigger would put routine confirmations in the same channel as the two events
 * somebody actually has to act on. An alert channel is only useful while
 * everything in it deserves attention.
 */
export enum NotificationType {
  /** A position fell to or below its reorder point. */
  LOW_STOCK = 'LOW_STOCK',
  /** A position reached zero. */
  OUT_OF_STOCK = 'OUT_OF_STOCK',
}

/**
 * What a notification points at, so the client can navigate.
 *
 * An id and a type, never a route or a payload — see `docs/notifications.md`.
 * A stored navigation path would let a notification written today dictate where
 * a client three versions from now sends the user.
 */
export enum NotificationReferenceType {
  INVENTORY = 'INVENTORY',
}

export const NOTIFICATION_TYPE_VALUES = Object.values(NotificationType);
