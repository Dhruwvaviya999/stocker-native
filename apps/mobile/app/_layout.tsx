import '@/global.css';

import { QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useState } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { useAuthBootstrap } from '@/features/auth';
import { createQueryClient } from '@/lib/query';
import { ThemeProvider } from '@/lib/theme';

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
 */
function RootNavigator() {
  const status = useAuthBootstrap();
  const ready = status !== 'loading';

  useEffect(() => {
    if (!ready) return;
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
 * The single composition root. Provider order matters: gestures and safe-area
 * insets must wrap everything, the query cache must be available to the theme
 * layer's children, and navigation is innermost so screens can consume all of it.
 */
export default function RootLayout() {
  // Created inside the component (not at module scope) so Fast Refresh cannot
  // leave two apps sharing one cache, and so a client is never built at import time.
  const [queryClient] = useState(() => createQueryClient());

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <QueryClientProvider client={queryClient}>
          <ThemeProvider>
            <RootNavigator />
          </ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
