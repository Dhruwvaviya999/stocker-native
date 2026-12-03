/**
 * Protected navigation and sign-out (sections 20, 24, 25).
 *
 * The two group layouts are the entire access-control story on the client, and
 * the property that matters most is that they can never fight each other: each
 * redirects on exactly one status, and neither acts while the status is still
 * being resolved.
 */

import { screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';

import AppLayout from '@/app/(app)/_layout';
import AuthLayout from '@/app/(auth)/_layout';
import { useAuthStore, type AuthStatus } from '@/store/auth-store';
import { renderWithProviders } from '@/test-utils';

/**
 * Stand-ins that make routing decisions assertable: a `Redirect` renders its
 * destination as text, and a `Stack` renders the word "stack". Anything else
 * about expo-router is irrelevant to what these layouts decide.
 */
jest.mock('expo-router', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react') as typeof import('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require('react-native') as typeof import('react-native');

  return {
    Redirect: ({ href }: { href: string }) =>
      React.createElement(Text, null, `redirect:${href}`),
    Stack: () => React.createElement(Text, null, 'stack'),
    // Read by the app layout's error boundary, which resets on navigation so a
    // screen that crashed once does not keep showing its fallback everywhere.
    usePathname: () => '/',
    // Read by the push lifecycle in the app layout, which registers this
    // device for alerts and opens the position behind a tapped notification.
    // Both are best effort and neither navigates in these tests — the stub only
    // has to exist.
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  };
});

function setStatus(status: AuthStatus): void {
  useAuthStore.setState({ status, user: null });
}

describe('(app) layout — the protected half', () => {
  it('sends a signed-out visitor to the sign-in screen', async () => {
    setStatus('unauthenticated');

    await renderWithProviders(<AppLayout />);

    expect(screen.getByText('redirect:/login')).toBeOnTheScreen();
  });

  it('renders the app for a signed-in user', async () => {
    setStatus('authenticated');

    await renderWithProviders(<AppLayout />);

    expect(screen.getByText('stack')).toBeOnTheScreen();
    expect(screen.queryByText(/^redirect:/)).toBeNull();
  });

  it('does NOT redirect while the stored session is still being resolved', async () => {
    setStatus('loading');

    await renderWithProviders(<AppLayout />);

    // Redirecting here is exactly what makes the login screen flash in front of
    // a user who turns out to be signed in.
    expect(screen.queryByText(/^redirect:/)).toBeNull();
  });
});

describe('(auth) layout — the public half', () => {
  it('pushes a signed-in user out of the sign-in screen', async () => {
    setStatus('authenticated');

    await renderWithProviders(<AuthLayout />);

    expect(screen.getByText('redirect:/')).toBeOnTheScreen();
  });

  it('renders the sign-in stack for a signed-out visitor', async () => {
    setStatus('unauthenticated');

    await renderWithProviders(<AuthLayout />);

    expect(screen.getByText('stack')).toBeOnTheScreen();
  });

  it('does NOT redirect while the status is unresolved', async () => {
    setStatus('loading');

    await renderWithProviders(<AuthLayout />);

    expect(screen.queryByText(/^redirect:/)).toBeNull();
  });
});

describe('the two guards cannot loop', () => {
  /**
   * A redirect loop needs both layouts to push at once. Rendering them side by
   * side for every status proves at most one ever does.
   */
  function Both(): ReactNode {
    return (
      <>
        <AppLayout />
        <AuthLayout />
      </>
    );
  }

  it.each<AuthStatus>(['loading', 'authenticated', 'unauthenticated'])(
    'has at most one guard redirecting when the status is %s',
    async (status) => {
      setStatus(status);

      await renderWithProviders(<Both />);

      expect(screen.queryAllByText(/^redirect:/).length).toBeLessThanOrEqual(1);
    },
  );
});
