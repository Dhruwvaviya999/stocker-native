/**
 * React Query configuration.
 *
 * Defaults are deliberately few — every one below exists because the RN/native
 * default is wrong for this app, not for the sake of tuning.
 */

import { QueryClient, focusManager } from '@tanstack/react-query';
import { AppState, type AppStateStatus } from 'react-native';

import { ApiError } from '@/lib/api/errors';

/** Inventory data is not real-time; this stops tab switches refetching constantly. */
const STALE_TIME_MS = 60_000;

/** How long an unused cache entry survives before collection. */
const GC_TIME_MS = 5 * 60_000;

const MAX_QUERY_RETRIES = 2;
const MAX_RETRY_DELAY_MS = 30_000;

/**
 * Retry only what a retry can actually fix. A 4xx is the client's fault and
 * will fail identically on every attempt; timeouts, offline blips and 5xx are
 * transient.
 */
function shouldRetry(failureCount: number, error: Error): boolean {
  if (failureCount >= MAX_QUERY_RETRIES) return false;
  if (!(error instanceof ApiError)) return false;

  if (error.isTimeout || error.isNetworkError) return true;

  const status = error.status;
  if (status === undefined) return false;
  // 4xx included 429 — rate limiting is handled by backing off in the UI, not
  // by hammering the endpoint again.
  if (status >= 400 && status < 500) return false;

  return status >= 500;
}

/**
 * Exponential backoff: 1s then 2s. The cap only matters if MAX_QUERY_RETRIES
 * grows. Note the wait a user actually sees is dominated by the request
 * timeout, not by this — three attempts against an unreachable host is roughly
 * `3 * apiTimeoutMs`, so lower the timeout rather than the backoff if that
 * needs to be shorter.
 */
function retryDelay(attemptIndex: number): number {
  return Math.min(1_000 * 2 ** attemptIndex, MAX_RETRY_DELAY_MS);
}

let focusManagerBound = false;

/**
 * React Query's default focus detection listens for browser `visibilitychange`,
 * which never fires on native. Driving it from `AppState` restores
 * refetch-on-foreground.
 *
 * `onlineManager` is deliberately left alone: real connectivity detection needs
 * `@react-native-community/netinfo`, which is not installed. Until the offline
 * phase adds it, React Query assumes it is always online and failed requests
 * surface as `NETWORK_ERROR` instead.
 */
function bindFocusManagerToAppState(): void {
  if (focusManagerBound) return;
  focusManagerBound = true;

  focusManager.setEventListener((setFocused) => {
    const subscription = AppState.addEventListener('change', (status: AppStateStatus) => {
      setFocused(status === 'active');
    });
    return () => subscription.remove();
  });
}

export function createQueryClient(): QueryClient {
  bindFocusManagerToAppState();

  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: STALE_TIME_MS,
        gcTime: GC_TIME_MS,
        retry: shouldRetry,
        retryDelay,
        // "Window focus" means app foreground here, because `focusManager` is
        // driven by AppState above. Leaving it off would make that binding
        // pointless; `staleTime` is what stops it refetching on every switch.
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
      },
      mutations: {
        // A mutation is rarely idempotent; a silent retry can double-write.
        retry: false,
      },
    },
  });
}
