import { z } from 'zod';

import { paginationMetaSchema } from '@/features/catalog/types';

/**
 * Wire shapes for `/api/v1/notifications`.
 *
 * Schema first, type second — the network is the one boundary where
 * TypeScript's guarantees stop.
 *
 * NOTE WHAT IS ABSENT, deliberately, because the server never sends it: the
 * recipient (the caller IS the recipient) and `stateVersion` (an internal
 * deduplication key). If either ever appeared in a payload it would be a server
 * bug, and this app would still not read it.
 */

export { paginationMetaSchema };

/** Mirrors the server's `NotificationType`. */
export const notificationTypeSchema = z.enum(['LOW_STOCK', 'OUT_OF_STOCK']);

export type NotificationType = z.infer<typeof notificationTypeSchema>;

export const NOTIFICATION_TYPE_LABEL: Readonly<Record<NotificationType, string>> = {
  LOW_STOCK: 'Low stock',
  OUT_OF_STOCK: 'Out of stock',
};

/**
 * What a notification points at.
 *
 * An OPEN enum on the client — `catchall` — where the server's is closed. The
 * app must keep rendering a notification whose reference type it has never
 * heard of; it simply will not offer to navigate to it. A hard parse failure
 * here would blank the whole notification centre because one row mentioned
 * something added in a later phase.
 */
export const notificationReferenceTypeSchema = z.enum(['INVENTORY']).catch('INVENTORY');

export type NotificationReferenceType = z.infer<typeof notificationReferenceTypeSchema>;

export const notificationMetadataSchema = z.object({
  quantity: z.number().int().optional(),
  reorderPoint: z.number().int().optional(),
  reorderTarget: z.number().int().optional(),
  suggestedReplenishment: z.number().int().optional(),
  location: z.string().optional(),
  variantId: z.string().optional(),
});

export const notificationSchema = z.object({
  id: z.string().min(1),
  type: notificationTypeSchema,
  title: z.string(),
  body: z.string(),
  isRead: z.boolean(),
  readAt: z.string().optional(),
  referenceType: notificationReferenceTypeSchema.optional(),
  /** A stable id, never a route. The client resolves it through the API. */
  referenceId: z.string().optional(),
  metadata: notificationMetadataSchema.optional(),
  createdAt: z.string(),
});

export const unreadCountSchema = z.object({ count: z.number().int().nonnegative() });

export const notificationPreferencesSchema = z.object({
  pushEnabled: z.boolean(),
  lowStockPushEnabled: z.boolean(),
  outOfStockPushEnabled: z.boolean(),
});

export type Notification = z.infer<typeof notificationSchema>;
export type NotificationMetadata = z.infer<typeof notificationMetadataSchema>;
export type UnreadCount = z.infer<typeof unreadCountSchema>;
export type NotificationPreferences = z.infer<typeof notificationPreferencesSchema>;

/** Mirrors the server's `PushPlatform`. */
export type PushPlatform = 'ios' | 'android' | 'web';

/**
 * The notification-centre filter. One boolean, because there is one useful
 * question: "what have I not looked at yet?"
 */
export interface NotificationFilters {
  unreadOnly: boolean;
}

export const EMPTY_NOTIFICATION_FILTERS: NotificationFilters = { unreadOnly: false };

/**
 * The stock position a notification points at, if this app can open one.
 *
 * RETURNS NULL rather than guessing. A notification whose reference this app
 * does not understand is still worth showing — it says what happened — and a
 * tap that navigates nowhere is far better than one that navigates wrongly.
 *
 * AN ID, NOT A ROUTE. The screen builds the path from it, so the route stays
 * where the router's types can check it, and so the API is never in a position
 * to send a path this app follows blindly.
 */
export function notificationInventoryId(notification: Notification): string | null {
  if (notification.referenceType !== 'INVENTORY') return null;
  if (notification.referenceId === undefined || notification.referenceId === '') return null;
  return notification.referenceId;
}
