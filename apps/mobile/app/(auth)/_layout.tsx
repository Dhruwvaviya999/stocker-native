import { Redirect, Stack } from 'expo-router';

import { useAuthStatus } from '@/store/auth-store';

/**
 * The signed-out half of the app.
 *
 * This guard only ever pushes in one direction — authenticated users out of the
 * auth group — while `(app)/_layout` only ever pushes the other way, and the
 * root renders nothing at all while the status is still 'loading'. Each layout
 * therefore fires on exactly one side of the boundary and never on an unknown
 * status, so the two cannot bounce a session back and forth.
 */
export default function AuthLayout() {
  const status = useAuthStatus();

  if (status === 'authenticated') {
    return <Redirect href="/" />;
  }

  return <Stack screenOptions={{ headerShown: false }} />;
}
