import '@/global.css';

import { QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import { useState } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { createQueryClient } from '@/lib/query';
import { ThemeProvider } from '@/lib/theme';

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
            <Stack screenOptions={{ headerShown: false }}>
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="+not-found" />
            </Stack>
          </ThemeProvider>
        </QueryClientProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
