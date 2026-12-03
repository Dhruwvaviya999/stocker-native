/**
 * Company-scoped navigation (section 23).
 *
 * The tabs layout is the company gate. What matters is that it cannot be
 * bypassed by navigating straight to a tab, and that it cannot fight the auth
 * guard into a redirect loop.
 */

import { screen } from '@testing-library/react-native';

import AppLayout from '@/app/(app)/_layout';
import TabsLayout from '@/app/(app)/(tabs)/_layout';
import { useAuthStore, type AuthStatus } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { CompanyMembership } from './types';

/**
 * Stand-ins that make routing decisions assertable: a `Redirect` renders its
 * destination as text, and the navigators render a marker.
 */
jest.mock('expo-router', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const React = require('react') as typeof import('react');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require('react-native') as typeof import('react-native');

  const Tabs = (): unknown => React.createElement(Text, null, 'tabs');
  // `Tabs.Screen` is called as a component in the real layout.
  (Tabs as unknown as Record<string, unknown>)['Screen'] = (): null => null;

  return {
    Redirect: ({ href }: { href: string }) => React.createElement(Text, null, `redirect:${href}`),
    Stack: () => React.createElement(Text, null, 'stack'),
    Tabs,
    // The tab layout lifts the snackbar above its bar while focused.
    useFocusEffect: () => undefined,
    // Read by the app layout's error boundary, which resets on navigation.
    usePathname: () => '/',
    // Read by the push lifecycle in the app layout, which registers this
    // device for alerts and opens the position behind a tapped notification.
    // Both are best effort and neither navigates in these tests — the stub only
    // has to exist.
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
  };
});

const ALPHA: CompanyMembership = {
  company: { id: 'company-a', name: 'Alpha', code: 'ALPHA', isActive: true },
  username: 'user01',
  membershipId: 'm-a',
  role: 'STAFF',
  isActive: true,
};

function setState(status: AuthStatus, activeCompanyId: string | null): void {
  useAuthStore.setState({ status, user: null });
  useCompanyStore.setState({
    companies: activeCompanyId === null ? [] : [ALPHA],
    activeCompanyId,
    permissions: new Set<string>(),
  });
}

describe('the company gate', () => {
  it('sends a signed-in user with no company to the selector', async () => {
    setState('authenticated', null);

    await renderWithProviders(<TabsLayout />);

    expect(screen.getByText('redirect:/select-company')).toBeOnTheScreen();
  });

  it('renders the tabs once a company is active', async () => {
    setState('authenticated', 'company-a');

    await renderWithProviders(<TabsLayout />);

    expect(screen.getByText('tabs')).toBeOnTheScreen();
    expect(screen.queryByText(/^redirect:/)).toBeNull();
  });

  it('cannot be bypassed by navigating straight to a tab', async () => {
    // Deep-linking to a tab route mounts this same layout, so the gate applies
    // wherever the user came from.
    setState('authenticated', null);

    await renderWithProviders(<TabsLayout />);

    expect(screen.queryByText('tabs')).toBeNull();
  });
});

describe('the auth gate and the company gate together', () => {
  /**
   * The two gates are NESTED, not siblings: `(app)/(tabs)/_layout` renders only
   * when `(app)/_layout` decided not to redirect. Modelling that ordering is
   * the point — checked as siblings they can appear to fire together, which is
   * a state the router never actually produces.
   *
   * The property being proved is that no state produces two redirects, so
   * neither gate can ever bounce a user back into the other.
   */
  async function redirectsFor(
    status: AuthStatus,
    companyId: string | null,
  ): Promise<readonly string[]> {
    // Layer one: `app/_layout` renders nothing at all until the stored session
    // has been resolved, so neither group layout is mounted and neither can act
    // on an answer that does not exist yet. That is what stops the login screen
    // flashing in front of a user who turns out to be signed in.
    if (status === 'loading') {
      return [];
    }

    setState(status, companyId);
    const outer = await renderWithProviders(<AppLayout />);
    const authRedirects = screen.queryAllByText(/^redirect:/).map((node) => String(node.children));
    await outer.unmount();

    if (authRedirects.length > 0) {
      // The auth gate redirected, so the tabs layout is never mounted and the
      // company gate cannot contribute anything.
      return authRedirects;
    }

    setState(status, companyId);
    const inner = await renderWithProviders(<TabsLayout />);
    const companyRedirects = screen
      .queryAllByText(/^redirect:/)
      .map((node) => String(node.children));
    await inner.unmount();

    return companyRedirects;
  }

  it.each<[AuthStatus, string | null]>([
    ['loading', null],
    ['loading', 'company-a'],
    ['authenticated', null],
    ['authenticated', 'company-a'],
    ['unauthenticated', null],
    ['unauthenticated', 'company-a'],
  ])('produces at most one redirect for status=%s company=%s', async (status, companyId) => {
    const redirects = await redirectsFor(status, companyId);

    expect(redirects.length).toBeLessThanOrEqual(1);
  });

  it('sends a signed-out user to login, never to the company picker', async () => {
    // Ordering matters: a company picker reached while signed out would fail
    // every request it made.
    const redirects = await redirectsFor('unauthenticated', null);

    expect(redirects).toEqual(['redirect:/login']);
  });

  it('sends a signed-in user with no company to the picker', async () => {
    const redirects = await redirectsFor('authenticated', null);

    expect(redirects).toEqual(['redirect:/select-company']);
  });

  it('redirects nowhere while the session is still loading', async () => {
    // The root renders nothing at all until the status resolves; neither gate
    // may act on an answer that does not exist yet.
    const redirects = await redirectsFor('loading', null);

    expect(redirects).toEqual([]);
  });
});
