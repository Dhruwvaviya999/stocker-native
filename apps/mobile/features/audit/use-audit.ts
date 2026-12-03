/**
 * React bindings for the audit trail.
 *
 * Every hook is keyed by the ACTIVE COMPANY, because the server scopes the
 * trail by company: an event recorded in one shop must never appear while
 * somebody is working in another. `useSelectCompany` also clears the cache, so
 * this is belt and braces — but a key that cannot collide is the cheaper of the
 * two guarantees.
 *
 * ==================== READ-ONLY, ON PURPOSE ====================
 * There are no mutation hooks in this file and there must never be. The trail
 * is written by the services that perform the operations; nothing a client can
 * call creates, edits or removes a record. See `api.ts`.
 * ==============================================================
 */

import {
  useInfiniteQuery,
  useQuery,
  type UseInfiniteQueryResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useMemo } from 'react';

import { auditKeys } from '@/lib/query';
import { useActiveCompanyId } from '@/store/company-store';

import { fetchAuditLog, fetchAuditLogs, type Page } from './api';
import type { AuditFilters, AuditLog, AuditRange } from './types';

const PAGE_SIZE = 20;

const DAY_MS = 24 * 60 * 60 * 1_000;

/**
 * The `from` bound for a range preset, as an ISO-8601 instant, or null.
 *
 * ============ TODAY MEANS THE DEVICE'S TODAY ============
 * `today` starts at LOCAL midnight, not at "24 hours ago" and not at UTC
 * midnight. Somebody asking what happened today means since this morning where
 * they are standing; a UTC boundary would put the first five and a half hours
 * of an Indian working day into yesterday.
 *
 * The bound is sent as an instant, which the server compares against UTC
 * timestamps. One timezone implementation, at the edge, exactly where the
 * device's own clock is the authority on what local midnight was.
 *
 * `now` is injectable so this is testable without freezing the clock.
 */
export function auditRangeStart(range: AuditRange, now: Date = new Date()): string | null {
  if (range === 'all') return null;

  if (range === 'today') {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    return midnight.toISOString();
  }

  const days = range === 'week' ? 7 : 30;
  return new Date(now.getTime() - days * DAY_MS).toISOString();
}

export interface AuditListResult {
  logs: AuditLog[];
  total: number;
  query: UseInfiniteQueryResult<unknown, Error>;
}

export function useAuditList(filters: AuditFilters): AuditListResult {
  const companyId = useActiveCompanyId();

  /*
   * Resolved ONCE per filter change rather than inside `queryFn`.
   *
   * If `auditRangeStart` were called per fetch, "today" would produce a
   * slightly different `from` on every page — and page two would be filtered
   * against a different window than page one, which is how rows go missing from
   * the middle of a paginated result.
   */
  const from = useMemo(() => auditRangeStart(filters.range), [filters.range]);

  const query = useInfiniteQuery({
    // `from` is part of the key so a range change is a new cache entry rather
    // than a refetch of the old window.
    queryKey: auditKeys.list(companyId ?? 'none', { ...filters, from }),
    queryFn: ({ pageParam, signal }) =>
      fetchAuditLogs({ ...filters, from, page: pageParam, limit: PAGE_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage: Page<AuditLog>) =>
      lastPage.meta.hasMore ? lastPage.meta.page + 1 : undefined,
    enabled: companyId !== null,
  });

  const logs = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);

  return {
    logs,
    total: query.data?.pages[0]?.meta.total ?? 0,
    query: query as UseInfiniteQueryResult<unknown, Error>,
  };
}

export function useAuditLog(auditId: string | undefined): UseQueryResult<AuditLog, Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: auditKeys.detail(companyId ?? 'none', auditId ?? 'none'),
    queryFn: ({ signal }) => fetchAuditLog(auditId ?? '', { signal }),
    enabled: companyId !== null && auditId !== undefined && auditId !== '',
  });
}
