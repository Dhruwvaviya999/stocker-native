import { useQuery } from '@tanstack/react-query';

import { queryKeys } from '@/lib/query';

import { fetchHealth } from './api';

/**
 * Health is cheap and short-lived: keep it fresh for half a minute so tab
 * switches reuse the cache, but let pull-to-refresh force a real request.
 */
const HEALTH_STALE_TIME = 30_000;

export function useHealth() {
  return useQuery({
    queryKey: queryKeys.health.status(),
    queryFn: ({ signal }) => fetchHealth({ signal }),
    staleTime: HEALTH_STALE_TIME,
  });
}
