/**
 * Transport for the audit endpoints — no state, no storage, no navigation.
 *
 * The active company travels on every request as `X-Company-Id`, attached
 * centrally by the axios interceptor. No function here takes a company id, and
 * the server verifies membership independently.
 *
 * ==================== NOTE WHAT IS ABSENT ====================
 * There is no `createAuditLog`, no `updateAuditLog` and no `deleteAuditLog`,
 * and there must never be. The trail is written by the services that perform
 * the operations; a client that could write to it would be recording what it
 * was willing to admit to, and one that could edit it would make the whole
 * collection worthless as evidence.
 *
 * The server has no such routes either — this is not the only line of defence,
 * it is the one that stops somebody adding a helper here first.
 * =============================================================
 */

import { z } from 'zod';

import type { Page } from '@/features/catalog/api';
import { apiGet, type RequestOptions } from '@/lib/api';

import { auditLogSchema, paginationMetaSchema, type AuditFilters, type AuditLog } from './types';

const BASE = '/api/v1/audit-logs';

export type { Page };

function paginated<TSchema extends z.ZodType>(item: TSchema) {
  return z.object({ items: z.array(item), meta: paginationMetaSchema });
}

/**
 * Builds a query string from defined values only.
 *
 * An `undefined` or `null` filter must be ABSENT rather than sent as the string
 * `"null"`, which the server would reject as a malformed id.
 */
function queryString(params: Record<string, string | number | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded === '' ? '' : `?${encoded}`;
}

export interface AuditPageQuery extends AuditFilters {
  page: number;
  limit: number;
  /** Resolved from `filters.range` by the caller. ISO-8601, UTC. */
  from: string | null;
}

export async function fetchAuditLogs(
  query: AuditPageQuery,
  options?: RequestOptions,
): Promise<Page<AuditLog>> {
  const payload: unknown = await apiGet(
    `${BASE}${queryString({
      page: query.page,
      limit: query.limit,
      search: query.search,
      action: query.action,
      targetType: query.targetType,
      actor: query.actorId,
      from: query.from,
    })}`,
    options,
  );
  return paginated(auditLogSchema).parse(payload);
}

/**
 * One event.
 *
 * A 404 here is the server's answer for BOTH "no such record" and "not yours" —
 * see `AuditQueryService.findById`. The screen therefore says "not found"
 * rather than trying to distinguish them, which is the right thing to show and
 * also the only honest one.
 */
export async function fetchAuditLog(id: string, options?: RequestOptions): Promise<AuditLog> {
  const payload: unknown = await apiGet(`${BASE}/${id}`, options);
  return auditLogSchema.parse(payload);
}
