/**
 * The single mount point for connectivity.
 *
 * There is deliberately no React context here. The monitor is already a shared
 * external store, and `useSyncExternalStore` reads it directly — a context would
 * add a second copy of the same value and re-render every consumer through the
 * provider instead of through the store's own subscription.
 *
 * What the provider IS for: owning the monitor's lifetime. It starts on mount
 * and stops on unmount, so there is exactly one native listener for as long as
 * the app is running and none at all afterwards.
 */

import { useEffect, useSyncExternalStore, type ReactNode } from 'react';

import { getNetworkStatus, startNetworkMonitor, subscribeToNetworkStatus } from './monitor';
import type { NetworkStatus } from './types';

export interface NetworkStatusProviderProps {
  children: ReactNode;
}

export function NetworkStatusProvider({ children }: NetworkStatusProviderProps) {
  useEffect(() => {
    // Reference-counted inside the monitor, so React 19's double-invoked
    // StrictMode effects open one listener, not two.
    const stop = startNetworkMonitor();
    return stop;
  }, []);

  return <>{children}</>;
}

/**
 * The current connectivity, as a value that re-renders its consumer when it
 * changes.
 *
 * Safe to call outside the provider — it will simply report the monitor's last
 * known status, which without the provider is the optimistic initial one. That
 * is the right failure mode for a test or a screen rendered in isolation:
 * nothing crashes and nothing claims to be offline.
 */
export function useNetworkStatus(): NetworkStatus {
  return useSyncExternalStore(subscribeToNetworkStatus, getNetworkStatus, getNetworkStatus);
}

/**
 * Just the boolean, for the many consumers that only want to disable a button.
 *
 * `reconnecting` counts as NOT usable: the API is not answering, so a mutation
 * fired now will fail. It is a separate state from `offline` for what the UI
 * SAYS, not for what it allows.
 */
export function useIsApiReachable(): boolean {
  return useNetworkStatus().state === 'online';
}
