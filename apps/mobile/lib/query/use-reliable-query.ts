/**
 * Everything a list or report screen needs to be honest about its data, in one
 * hook.
 *
 * Three questions get asked on every screen in this app, and answering them
 * separately in twenty places is how they end up answered differently:
 *
 *   1. Is what I am looking at live, or saved?
 *   2. What happens when I pull to refresh with no signal?
 *   3. Is "nothing here" a fact about the data, or about the network?
 *
 * The third is the one that matters most. A screen that renders "No products"
 * because a request failed is not merely unhelpful — it is wrong, and it is the
 * kind of wrong somebody acts on by creating duplicates of things that already
 * exist.
 */

import { useCallback, useMemo } from 'react';

import { useNetworkStatus } from '@/lib/network/network-provider';

import { useRefreshHandle } from './use-refresh';

export interface ReliableQueryInput {
  /** Usually `query.refetch`. */
  refetch: () => Promise<unknown>;
  /** `query.dataUpdatedAt` — 0 when nothing has ever loaded. */
  dataUpdatedAt: number;
  /** Whether there is anything on screen to look at. */
  hasData: boolean;
}

export interface ReliableQuery {
  /** Wire to `RefreshControl`. */
  readonly refreshing: boolean;
  readonly onRefresh: () => void;
  /** A sentence explaining a refresh that could not reach the server. */
  readonly notice: string | null;
  /** Not online, and there IS cached data — show the stale line. */
  readonly showingSavedData: boolean;
  /** Not online, and there is nothing cached — show the offline empty state. */
  readonly offlineWithoutData: boolean;
  /** When the visible data was fetched, or `null`. */
  readonly updatedAt: number | null;
  readonly isOffline: boolean;
}

export function useReliableQuery({
  refetch,
  dataUpdatedAt,
  hasData,
}: ReliableQueryInput): ReliableQuery {
  const status = useNetworkStatus();

  // Wrapped so the identity does not change with every render of the query
  // object it came from, which would restart the refresh handle's callbacks.
  const run = useCallback(() => refetch(), [refetch]);
  const { refreshing, onRefresh, notice } = useRefreshHandle(run);

  return useMemo(() => {
    // `reconnecting` counts as not-live: the API is not answering, so whatever
    // is on screen came from the cache regardless of what the radio says.
    const live = status.state === 'online';
    const updatedAt = dataUpdatedAt > 0 ? dataUpdatedAt : null;

    return {
      refreshing,
      onRefresh,
      notice,
      showingSavedData: !live && hasData,
      offlineWithoutData: !live && !hasData,
      updatedAt,
      isOffline: !live,
    };
  }, [status.state, dataUpdatedAt, hasData, refreshing, onRefresh, notice]);
}
