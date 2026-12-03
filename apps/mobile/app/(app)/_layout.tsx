import { Redirect, Stack, usePathname } from 'expo-router';

import { ErrorBoundary } from '@/components/feedback';
import { useNotificationTapHandler, usePushRegistration } from '@/features/notifications';
import { useAuthStatus } from '@/store/auth-store';

/**
 * The signed-in half of the app.
 *
 * This guard only ever pushes in one direction — signed-out users out of the app
 * group — while `(auth)/_layout` only ever pushes the other way, and the root
 * renders nothing at all while the status is still 'loading'. Each layout
 * therefore fires on exactly one side of the boundary and never on an unknown
 * status, so the two cannot bounce a session back and forth.
 *
 * The boundary here is the one that does the day-to-day work. A crash in a
 * report, a product card or a list row is caught at this level, which means the
 * session, the navigation state and the cache all survive it — the user gets a
 * "Try again" instead of being thrown back to a sign-in screen for a null
 * dereference in a badge.
 *
 * It resets on navigation. Without that, a screen that crashed once would keep
 * showing its fallback after the user had navigated somewhere else entirely.
 *
 * PUSH LIFECYCLE lives here too, for the same reason the guard does: this is
 * the shallowest place that only exists when there is a session. Both hooks are
 * best effort and neither can fail this layout — see `use-push-lifecycle.ts`.
 */
export default function AppLayout() {
  const status = useAuthStatus();
  const pathname = usePathname();

  // Before the early return, because hooks cannot be conditional. Both no-op
  // without an active company, which is exactly the signed-out state.
  usePushRegistration();
  useNotificationTapHandler();

  if (status === 'unauthenticated') {
    return <Redirect href="/login" />;
  }

  return (
    <ErrorBoundary label="this screen" resetKeys={[pathname]}>
      <Stack screenOptions={{ headerShown: false }} />
    </ErrorBoundary>
  );
}
