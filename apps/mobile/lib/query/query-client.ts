/**
 * React Query configuration.
 *
 * Defaults are deliberately few — every one below exists because the RN/native
 * default is wrong for this app, not for the sake of tuning.
 *
 * The three that matter most, and the reasoning behind each:
 *
 *   networkMode (queries)    `offlineFirst`. Cached data is shown immediately
 *                            and ONE attempt is made even when the app believes
 *                            it is offline, because that belief comes from an
 *                            operating system that is regularly wrong. Retries
 *                            then wait for connectivity rather than burning
 *                            through the backoff against a dead radio.
 *
 *   networkMode (mutations)  `always`. The default (`online`) PAUSES a mutation
 *                            while offline and fires it later — a silent queue,
 *                            which for a stock movement is the single worst
 *                            behaviour this app could have. `always` makes an
 *                            offline mutation fail immediately and visibly, and
 *                            the UI blocks it before that on purpose.
 *
 *   retry                    A function, never a number. See `shouldRetry`.
 */

import { QueryClient, focusManager, onlineManager } from '@tanstack/react-query';

import { subscribeToAppState } from '@/lib/app-state';
import { ApiError } from '@/lib/api/errors';
import { getNetworkStatus, subscribeToNetworkStatus } from '@/lib/network/monitor';

/** Inventory data is not real-time; this stops tab switches refetching constantly. */
const STALE_TIME_MS = 60_000;

/** How long an unused cache entry survives before collection. */
const GC_TIME_MS = 5 * 60_000;

const MAX_QUERY_RETRIES = 2;
const MAX_RETRY_DELAY_MS = 30_000;

/**
 * Retry only what a retry can actually fix.
 *
 * A 4xx is the client's fault and will fail identically on every attempt;
 * timeouts, offline blips and 5xx are transient. Two categories are called out
 * because getting them wrong is expensive:
 *
 *   CANCELLED   the app aborted this itself — a superseded search, an unmounted
 *               screen. Retrying it would resurrect exactly the request that
 *               was cancelled for being obsolete.
 *
 *   429         rate limiting. Backing off is the remedy, and React Query's
 *               fixed exponential backoff is not one — hammering a limiter is
 *               how a soft limit becomes a hard one.
 *
 * Business-rule failures (INSUFFICIENT_STOCK, IDEMPOTENCY_KEY_REUSED, and the
 * rest of the application codes) all arrive as 4xx, so they are covered by the
 * status rule rather than by a list that would need maintaining.
 */
function shouldRetry(failureCount: number, error: Error): boolean {
  if (failureCount >= MAX_QUERY_RETRIES) return false;
  if (!(error instanceof ApiError)) return false;

  if (error.isCancelled) return false;

  if (error.isTimeout || error.isNetworkError) return true;

  const status = error.status;
  if (status === undefined) return false;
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
let onlineManagerBound = false;

/**
 * React Query's default focus detection listens for browser `visibilitychange`,
 * which never fires on native. Driving it from `AppState` restores
 * refetch-on-foreground.
 *
 * Goes through `@/lib/app-state` rather than `AppState` directly so there is
 * one native subscription for the whole app — see that file.
 */
function bindFocusManagerToAppState(): void {
  if (focusManagerBound) return;
  focusManagerBound = true;

  focusManager.setEventListener((setFocused) =>
    subscribeToAppState((status) => {
      setFocused(status === 'active');
    }),
  );
}

/**
 * Teaches React Query what "online" means here.
 *
 * `online` is reported ONLY for the monitor's `online` state — not for
 * `reconnecting`. That is what makes recovery work in both directions: when the
 * device rejoins a network OR when a server that was refusing connections
 * starts answering again, this flips false -> true and React Query refetches.
 *
 * And it refetches CAREFULLY. `refetchOnReconnect: true` (not `'always'`) means
 * only queries that are both mounted and stale are refetched, so coming back
 * online costs one request per visible screen rather than one per cache entry
 * the user has ever touched. That is the whole of the anti-storm strategy;
 * there is no separate throttle to tune.
 */
function bindOnlineManagerToNetwork(): void {
  if (onlineManagerBound) return;
  onlineManagerBound = true;

  onlineManager.setEventListener((setOnline) => {
    setOnline(getNetworkStatus().state === 'online');
    return subscribeToNetworkStatus((status) => {
      setOnline(status.state === 'online');
    });
  });
}

export function createQueryClient(): QueryClient {
  bindFocusManagerToAppState();
  bindOnlineManagerToNetwork();

  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: STALE_TIME_MS,
        gcTime: GC_TIME_MS,
        retry: shouldRetry,
        retryDelay,
        // See the file header: cached data first, one honest attempt, then wait
        // for connectivity rather than retrying into a void.
        networkMode: 'offlineFirst',
        // "Window focus" means app foreground here, because `focusManager` is
        // driven by AppState above. Leaving it off would make that binding
        // pointless; `staleTime` is what stops it refetching on every switch.
        refetchOnWindowFocus: true,
        refetchOnReconnect: true,
      },
      mutations: {
        // A mutation is rarely idempotent; a silent retry can double-write.
        retry: false,
        // NEVER pause-and-replay. See the file header.
        networkMode: 'always',
      },
    },
  });
}

/** Exposed for the retry-policy tests, which assert on the rules directly. */
export const queryRetryPolicy = { shouldRetry, retryDelay, MAX_QUERY_RETRIES } as const;
