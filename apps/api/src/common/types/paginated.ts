import { DEFAULT_PAGE } from '../dto/pagination-query.dto';

/**
 * The shape every list endpoint returns as its `data` payload.
 *
 * Sits INSIDE the Phase 1 success envelope rather than replacing it, so a
 * collection response is `{ success, data: { items, meta }, timestamp, path }`.
 * One envelope for the whole API, as Phase 1 established.
 *
 * `meta` is separate from `items` on purpose: a client can read the page
 * counters without walking the array, and adding a counter later cannot
 * collide with a field name on the items.
 */
export interface PaginationMeta {
  page: number;
  limit: number;
  /** Total matching documents, ignoring pagination. */
  total: number;
  totalPages: number;
  /** True when another page exists — saves the client doing the arithmetic. */
  hasMore: boolean;
}

export interface PaginatedResult<T> {
  items: T[];
  meta: PaginationMeta;
}

export interface PaginationInput {
  page: number;
  limit: number;
}

/**
 * Assembles a paginated payload from a page of documents and the total count.
 *
 * `totalPages` is at least 1 even for an empty result: a UI that renders
 * "page 1 of 0" is reporting a state that cannot exist, and clamping here keeps
 * every consumer from special-casing it.
 */
export function paginate<T>(
  items: T[],
  total: number,
  { page, limit }: PaginationInput,
): PaginatedResult<T> {
  const totalPages = Math.max(DEFAULT_PAGE, Math.ceil(total / limit));

  return {
    items,
    meta: {
      page,
      limit,
      total,
      totalPages,
      hasMore: page * limit < total,
    },
  };
}
