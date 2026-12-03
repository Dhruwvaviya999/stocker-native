/**
 * React bindings for the notification centre.
 *
 * Every hook is keyed by the active company, because the server scopes
 * notifications by company: an alert raised in one shop must not appear, or be
 * counted in a badge, while somebody is working in another. The exception is
 * push preferences, which belong to the person rather than to a membership.
 */

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useCallback, useMemo } from 'react';

import { getUserMessage, normalizeError } from '@/lib/api';
import { notificationKeys } from '@/lib/query';
import { useActiveCompanyId } from '@/store/company-store';

import {
  fetchNotificationPreferences,
  fetchNotifications,
  fetchUnreadCount,
  markAllNotificationsRead,
  markNotificationRead,
  updateNotificationPreferences,
  type Page,
} from './api';
import type { Notification, NotificationFilters, NotificationPreferences } from './types';

const PAGE_SIZE = 20;

/**
 * How stale the badge may be before it is refetched.
 *
 * Thirty seconds is a compromise with a reason on each side. Shorter and a
 * phone in somebody's pocket makes a request every time a screen mounts;
 * longer and an alert that arrived while the app was open sits behind a stale
 * zero. The count is also invalidated outright whenever anything is marked
 * read, so this only governs alerts arriving from elsewhere.
 */
const UNREAD_COUNT_STALE_MS = 30_000;

function toErrorMessage(error: Error | null): string | null {
  return error === null ? null : getUserMessage(normalizeError(error));
}

/* -------------------------------------------------------------------------- */
/* Reads                                                                      */
/* -------------------------------------------------------------------------- */

export interface NotificationListResult {
  notifications: Notification[];
  total: number;
  query: UseInfiniteQueryResult<unknown, Error>;
}

export function useNotificationList(filters: NotificationFilters): NotificationListResult {
  const companyId = useActiveCompanyId();

  const query = useInfiniteQuery({
    queryKey: notificationKeys.list(companyId ?? 'none', filters),
    queryFn: ({ pageParam, signal }) =>
      fetchNotifications(
        { page: pageParam, limit: PAGE_SIZE, unreadOnly: filters.unreadOnly },
        { signal },
      ),
    initialPageParam: 1,
    getNextPageParam: (lastPage: Page<Notification>) =>
      lastPage.meta.hasMore ? lastPage.meta.page + 1 : undefined,
    enabled: companyId !== null,
  });

  const notifications = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );

  return {
    notifications,
    total: query.data?.pages[0]?.meta.total ?? 0,
    query: query as UseInfiniteQueryResult<unknown, Error>,
  };
}

/**
 * The badge number.
 *
 * RETURNS ZERO, NOT NULL, while loading or offline. A badge is an invitation to
 * look; showing one because a request has not answered yet would send somebody
 * to an empty screen. Zero is the honest default — "nothing to show you that I
 * know of".
 */
export function useUnreadNotificationCount(): number {
  const companyId = useActiveCompanyId();

  const query = useQuery({
    queryKey: notificationKeys.unreadCount(companyId ?? 'none'),
    queryFn: ({ signal }) => fetchUnreadCount({ signal }),
    enabled: companyId !== null,
    staleTime: UNREAD_COUNT_STALE_MS,
  });

  return query.data?.count ?? 0;
}

export function useNotificationPreferences(): UseQueryResult<NotificationPreferences, Error> {
  return useQuery({
    queryKey: notificationKeys.preferences(),
    queryFn: ({ signal }) => fetchNotificationPreferences({ signal }),
  });
}

/* -------------------------------------------------------------------------- */
/* Writes                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * What marking something read invalidates.
 *
 * The LISTS, because an `unreadOnly` page no longer contains it, and the COUNT,
 * because the badge is the whole point. Nothing else — a notification is not
 * stock, and reading one changes no inventory anywhere.
 */
async function invalidateAfterRead(client: QueryClient, companyId: string): Promise<void> {
  await Promise.all([
    client.invalidateQueries({ queryKey: notificationKeys.lists(companyId) }),
    client.invalidateQueries({ queryKey: notificationKeys.unreadCount(companyId) }),
  ]);
}

export type NotificationMutation<TVariables, TResult> = UseMutationResult<
  TResult,
  Error,
  TVariables
> & {
  readonly errorMessage: string | null;
};

export function useMarkNotificationRead(): NotificationMutation<string, Notification> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId();

  const mutation = useMutation<Notification, Error, string>({
    mutationFn: markNotificationRead,
    onSuccess: async () => {
      if (companyId !== null) await invalidateAfterRead(client, companyId);
    },
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

export function useMarkAllNotificationsRead(): NotificationMutation<void, { updated: number }> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId();

  const mutation = useMutation<{ updated: number }, Error, void>({
    mutationFn: markAllNotificationsRead,
    onSuccess: async () => {
      if (companyId !== null) await invalidateAfterRead(client, companyId);
    },
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

export function useUpdateNotificationPreferences(): NotificationMutation<
  Partial<NotificationPreferences>,
  NotificationPreferences
> {
  const client = useQueryClient();

  const mutation = useMutation<NotificationPreferences, Error, Partial<NotificationPreferences>>({
    mutationFn: updateNotificationPreferences,
    // The response IS the new state, so it is written straight into the cache
    // rather than triggering a refetch of what was just returned. A toggle that
    // flickers back to its old position while a round trip completes reads as a
    // failure even when it succeeded.
    onSuccess: (preferences) => {
      client.setQueryData(notificationKeys.preferences(), preferences);
    },
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

/**
 * Opens one notification: marks it read, then hands back where to go.
 *
 * MARKING IS FIRE-AND-FORGET. Navigation must not wait for a round trip — a
 * tap that does nothing for two seconds on a slow connection is a tap somebody
 * repeats — and an already-read notification is not worth a failure message.
 * The badge corrects itself on the next refresh either way.
 */
export function useOpenNotification(): (notification: Notification) => void {
  const markRead = useMarkNotificationRead();
  const { mutate } = markRead;

  return useCallback(
    (notification: Notification) => {
      if (!notification.isRead) mutate(notification.id);
    },
    [mutate],
  );
}
