import '@/global.css';

import { QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useState } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ErrorBoundary, OfflineBannerHost, ToastProvider } from '@/components/feedback';
import { KeyboardRoom, OverlayHost } from '@/components/overlay';
import { useAuthBootstrap, useSessionRevalidation } from '@/features/auth';
import { markBoot } from '@/lib/boot-timing';
import { NetworkStatusProvider } from '@/lib/network';
import { createQueryClient, QueryCachePersistence } from '@/lib/query';
import { ThemeProvider } from '@/lib/theme';
import { usePreferencesStore } from '@/store/preferences-store';

// Called at module scope so the native splash is held from the very first frame,
// before any component mounts. A rejection only means the splash had already
// been dismissed by the runtime, which is never worth crashing the app over.
void SplashScreen.preventAutoHideAsync().catch(() => undefined);

/**
 * Sits inside the providers because restoring a session needs both of them: the
 * bootstrap hook reads the query client and writes the auth store.
 *
 * Nothing renders until the stored session has been resolved. That is what stops
 * the login screen appearing for a frame in front of a user who is already
 * signed in — the group layouts never get to act on an answer that does not
 * exist yet, because they are not mounted while the status is 'loading'.
 *
 * WHAT THE SPLASH WAITS FOR, exactly: a keychain read, a snapshot read, and —
 * only when there is a network — one `/auth/me` on an eight-second budget. It
 * does not wait for products, inventory, the dashboard or any other screen's
 * data. Those load when their screen does.
 */
function RootNavigator() {
  const status = useAuthBootstrap();
  const ready = status !== 'loading';

  // The other half of the offline start: confirm the restored session the
  // moment the API is reachable again. See `useSessionRevalidation`.
  useSessionRevalidation();

  useEffect(() => {
    if (!ready) return;
    markBoot('firstScreen');
    // Runs after the commit that rendered the real navigator, so the splash is
    // replaced by content rather than by a blank screen.
    void SplashScreen.hideAsync().catch(() => undefined);
  }, [ready]);

  if (!ready) return null;

  return (
    <Stack screenOptions={{ headerShown: false }}>
      <Stack.Screen name="(app)" />
      <Stack.Screen name="(auth)" />
      <Stack.Screen name="+not-found" />
    </Stack>
  );
}

/**
 * The single composition root.
 *
 * Provider order is load-bearing, outermost first:
 *
 *   GestureHandlerRootView   must wrap everything it will ever handle.
 *   SafeAreaProvider         insets are read by the offline banner as well as
 *                            by every screen, so it goes above both.
 *   NetworkStatusProvider    owns the one connectivity listener. Above the
 *                            query client because the query client's
 *                            `onlineManager` binding reads from it.
 *   QueryClientProvider      the cache, plus the persistence that mirrors it.
 *   ErrorBoundary            the last line: a crash above this point is a white
 *                            screen, so nothing that can throw goes above it.
 *   ThemeProvider            palette for everything below.
 *   KeyboardRoom             Android: shrinks everything below to the space
 *                            above the keyboard, the resize that edge to edge
 *                            took away. Above the overlays so they shrink too.
 *   OfflineBannerHost        claims the top inset when offline, so it must sit
 *                            above the screens that would otherwise claim it.
 *   ToastProvider            above the navigator so a confirmation survives the
 *                            navigation that usually follows it; below the
 *                            banner so a toast never covers it.
 *   OverlayHost              where every bottom sheet and dialog is drawn, over
 *                            all the screens and the tab bar; inside the toast
 *                            provider so a toast still shows above them.
 */
export default function RootLayout() {
  // Created inside the component (not at module scope) so Fast Refresh cannot
  // leave two apps sharing one cache, and so a client is never built at import time.
  const [queryClient] = useState(() => createQueryClient());

  // Theme and palette choices live in AsyncStorage. The store skips automatic
  // hydration so that a test rendering the providers never reads storage; the
  // app reads it exactly once, here, at the root.
  useEffect(() => {
    void usePreferencesStore.persist.rehydrate();
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <NetworkStatusProvider>
          <QueryClientProvider client={queryClient}>
            {/* Renders nothing; restores and mirrors the cache for the active company. */}
            <QueryCachePersistence />
            <ThemeProvider>
              {/*
                The root boundary. Its only job is that a render crash anywhere
                below produces a screen with a button on it rather than white
                nothing — the group and screen boundaries below catch the same
                errors closer to where they happen, and this one is what catches
                a crash in the navigator itself.
              */}
              <ErrorBoundary label="the app">
                <KeyboardRoom>
                  <OfflineBannerHost>
                    <ToastProvider>
                      <OverlayHost>
                        <RootNavigator />
                      </OverlayHost>
                    </ToastProvider>
                  </OfflineBannerHost>
                </KeyboardRoom>
              </ErrorBoundary>
            </ThemeProvider>
          </QueryClientProvider>
        </NetworkStatusProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
