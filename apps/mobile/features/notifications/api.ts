/**
 * Transport for the notification endpoints — no state, no storage, no
 * navigation.
 *
 * The active company travels on every request as `X-Company-Id`, attached
 * centrally by the axios interceptor. No function here takes a company id, and
 * no function here takes a USER id either: every route acts on the caller's own
 * notifications, and the server decides who that is from the access token.
 *
 * NOTE WHAT IS ABSENT: there is no `createNotification` and no way to name a
 * recipient. The recipient list is computed on the server (section 20) and a
 * client that could nominate one would be a client that could spam a colleague.
 */

import { z } from 'zod';

import type { Page } from '@/features/catalog/api';
import { apiGet, apiPatch, apiPost, type RequestOptions } from '@/lib/api';

import {
  notificationPreferencesSchema,
  notificationSchema,
  paginationMetaSchema,
  unreadCountSchema,
  type Notification,
  type NotificationPreferences,
  type PushPlatform,
  type UnreadCount,
} from './types';

const BASE = '/api/v1/notifications';

export type { Page };

function paginated<TSchema extends z.ZodType>(item: TSchema) {
  return z.object({ items: z.array(item), meta: paginationMetaSchema });
}

function queryString(params: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded === '' ? '' : `?${encoded}`;
}

/* -------------------------------------------------------------------------- */
/* Reads                                                                      */
/* -------------------------------------------------------------------------- */

export interface NotificationPageQuery {
  page: number;
  limit: number;
  unreadOnly: boolean;
}

export async function fetchNotifications(
  query: NotificationPageQuery,
  options?: RequestOptions,
): Promise<Page<Notification>> {
  const payload: unknown = await apiGet(
    `${BASE}${queryString({
      page: query.page,
      limit: query.limit,
      // Sent only when true. `unreadOnly=false` and an absent parameter mean
      // the same thing, and the shorter URL is the more cacheable one.
      unreadOnly: query.unreadOnly ? true : undefined,
    })}`,
    options,
  );
  return paginated(notificationSchema).parse(payload);
}

/**
 * The badge number.
 *
 * A SEPARATE, TINY ENDPOINT rather than reading `meta.total` off a list. The
 * badge is refreshed far more often than the list is opened, and counting on
 * the server costs an index scan that fetches no documents — where a list
 * request would ship a page of titles nobody is going to read.
 */
export async function fetchUnreadCount(options?: RequestOptions): Promise<UnreadCount> {
  const payload: unknown = await apiGet(`${BASE}/unread-count`, options);
  return unreadCountSchema.parse(payload);
}

export async function fetchNotificationPreferences(
  options?: RequestOptions,
): Promise<NotificationPreferences> {
  const payload: unknown = await apiGet(`${BASE}/preferences`, options);
  return notificationPreferencesSchema.parse(payload);
}

/* -------------------------------------------------------------------------- */
/* Writes                                                                     */
/* -------------------------------------------------------------------------- */

export async function markNotificationRead(id: string): Promise<Notification> {
  const payload: unknown = await apiPatch(`${BASE}/${id}/read`, {});
  return notificationSchema.parse(payload);
}

export async function markAllNotificationsRead(): Promise<{ updated: number }> {
  const payload: unknown = await apiPatch(`${BASE}/read-all`, {});
  return z.object({ updated: z.number().int().nonnegative() }).parse(payload);
}

export async function updateNotificationPreferences(
  changes: Partial<NotificationPreferences>,
): Promise<NotificationPreferences> {
  const payload: unknown = await apiPatch(`${BASE}/preferences`, changes);
  return notificationPreferencesSchema.parse(payload);
}

/* -------------------------------------------------------------------------- */
/* Device registration                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Tells the server where to reach this device.
 *
 * IDEMPOTENT on the server — an upsert keyed by `(user, token)` — so calling it
 * on every foreground cannot accumulate rows. It is still rate limited there,
 * which is why `registerPushToken` in `./push.ts` does not call it on a loop.
 */
export async function registerPushToken(
  token: string,
  platform: PushPlatform,
): Promise<{ registered: true }> {
  const payload: unknown = await apiPost(`${BASE}/push-token`, { token, platform });
  return z.object({ registered: z.literal(true) }).parse(payload);
}

/**
 * Stops this device receiving alerts — sign-out.
 *
 * A POST rather than a DELETE because the row is DEACTIVATED, not removed: the
 * record is what explains, later, why a particular phone went quiet.
 */
export async function deactivatePushToken(token: string): Promise<{ deactivated: true }> {
  const payload: unknown = await apiPost(`${BASE}/push-token/deactivate`, { token });
  return z.object({ deactivated: z.literal(true) }).parse(payload);
}
