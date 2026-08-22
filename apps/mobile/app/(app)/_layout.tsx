import { Redirect, Stack } from 'expo-router';

import { useAuthStatus } from '@/store/auth-store';

/**
 * The signed-in half of the app.
 *
 * This guard only ever pushes in one direction — signed-out users out of the app
 * group — while `(auth)/_layout` only ever pushes the other way, and the root
 * renders nothing at all while the status is still 'loading'. Each layout
 * therefore fires on exactly one side of the boundary and never on an unknown
 * status, so the two cannot bounce a session back and forth.
 */
export default function AppLayout() {
  const status = useAuthStatus();

  if (status === 'unauthenticated') {
    return <Redirect href="/login" />;
  }

  return <Stack screenOptions={{ headerShown: false }} />;
}
