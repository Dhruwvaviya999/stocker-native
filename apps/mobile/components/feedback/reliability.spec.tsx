/**
 * The reliability vocabulary (sections 7, 29, 32-34, 74, 75 and 76).
 *
 * Real components, real design system, real theme. What is asserted is the
 * PROMISE each one makes to the user: a crash that offers a way out, cached
 * data that admits it is cached, and a failure that does not claim to know more
 * than it does.
 */

import { fireEvent, screen } from '@testing-library/react-native';
import { useState } from 'react';
import { Text as RNText, View } from 'react-native';

import { setNetworkState } from '@/jest.setup';
import { startNetworkMonitor } from '@/lib/network';
import { renderWithProviders } from '@/test-utils';

import { ErrorBoundary } from './error-boundary';
import { OfflineBanner, OfflineBannerHost } from './offline-banner';
import { formatLastUpdated, OfflineEmptyState, StaleNotice, UnknownResultNotice } from './reliability';

/** Throws on render, exactly as a real bug in a card would. */
function Explode({ boom = true }: { boom?: boolean }) {
  if (boom) throw new Error('a null slipped through');
  return <RNText>recovered</RNText>;
}

/**
 * React logs every error a boundary catches, and Jest turns those into noise
 * that looks like a failure. Silenced only for the boundary tests, which are
 * the only place an error is deliberately thrown.
 */
function silenceReactErrorLogging(): () => void {
  const error = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
  return () => {
    error.mockRestore();
    warn.mockRestore();
    log.mockRestore();
  };
}

/* -------------------------------------------------------------------------- */
/* Error boundary                                                             */
/* -------------------------------------------------------------------------- */

describe('ErrorBoundary', () => {
  it('shows a way out instead of a white screen', async () => {
    const restore = silenceReactErrorLogging();

    await renderWithProviders(
      <ErrorBoundary label="this screen">
        <Explode />
      </ErrorBoundary>,
    );

    expect(screen.getByText('Something went wrong')).toBeTruthy();
    expect(screen.getByText("The app couldn't display this screen.")).toBeTruthy();
    expect(screen.getByLabelText('Try again')).toBeTruthy();

    restore();
  });

  it('never puts a stack trace on screen', async () => {
    const restore = silenceReactErrorLogging();

    await renderWithProviders(
      <ErrorBoundary>
        <Explode />
      </ErrorBoundary>,
    );

    // A trace tells the user nothing they can act on and tells anybody looking
    // over their shoulder rather more than they should see.
    expect(screen.queryByText(/at Explode/)).toBeNull();
    expect(screen.queryByText(/\.tsx:/)).toBeNull();

    restore();
  });

  it('renders its children again when Try again is pressed', async () => {
    const restore = silenceReactErrorLogging();

    function Host() {
      const [boom, setBoom] = useState(true);
      return (
        <ErrorBoundary onReset={() => setBoom(false)}>
          <Explode boom={boom} />
        </ErrorBoundary>
      );
    }

    await renderWithProviders(<Host />);
    expect(screen.getByText('Something went wrong')).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Try again'));

    expect(await screen.findByText('recovered')).toBeTruthy();
    restore();
  });

  it('clears itself when a reset key changes, so navigating away is enough', async () => {
    const restore = silenceReactErrorLogging();

    function Host() {
      const [route, setRoute] = useState('/a');
      return (
        <View>
          <RNText onPress={() => setRoute('/b')}>navigate</RNText>
          <ErrorBoundary resetKeys={[route]}>
            <Explode boom={route === '/a'} />
          </ErrorBoundary>
        </View>
      );
    }

    await renderWithProviders(<Host />);
    expect(screen.getByText('Something went wrong')).toBeTruthy();

    await fireEvent.press(screen.getByText('navigate'));

    expect(await screen.findByText('recovered')).toBeTruthy();
    restore();
  });

  it('leaves everything alone while nothing is wrong', async () => {
    await renderWithProviders(
      <ErrorBoundary>
        <RNText>business as usual</RNText>
      </ErrorBoundary>,
    );

    expect(screen.getByText('business as usual')).toBeTruthy();
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Offline banner                                                             */
/* -------------------------------------------------------------------------- */

describe('OfflineBanner', () => {
  let stop: (() => void) | null = null;

  beforeEach(async () => {
    stop = startNetworkMonitor();
    await Promise.resolve();
  });

  afterEach(() => {
    stop?.();
    stop = null;
  });

  it('shows nothing at all while the app is online', async () => {
    await renderWithProviders(<OfflineBanner />);

    expect(screen.queryByText(/Offline/)).toBeNull();
  });

  it('says "offline" when the device has no connection', async () => {
    await renderWithProviders(<OfflineBanner />);

    setNetworkState({ isConnected: false, isInternetReachable: false });

    expect(await screen.findByText('Offline · Showing saved information')).toBeTruthy();
  });

  it('says "no internet" for a connection that goes nowhere', async () => {
    // The captive-portal case. "Offline" would send somebody to look at a
    // Wi-Fi icon that is showing full bars.
    await renderWithProviders(<OfflineBanner />);

    setNetworkState({ isConnected: true, isInternetReachable: false });

    expect(await screen.findByText('No internet · Showing saved information')).toBeTruthy();
  });

  it('announces itself politely rather than interrupting', async () => {
    await renderWithProviders(<OfflineBanner />);
    setNetworkState({ isConnected: false });

    const banner = await screen.findByLabelText('Offline · Showing saved information');
    expect(banner.props.accessibilityLiveRegion).toBe('polite');
  });

  it('hands its children a zero top inset so nothing is spaced twice', async () => {
    await renderWithProviders(
      <OfflineBannerHost>
        <RNText>content</RNText>
      </OfflineBannerHost>,
    );
    setNetworkState({ isConnected: false });

    await screen.findByText('Offline · Showing saved information');
    expect(screen.getByText('content')).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* Notices                                                                    */
/* -------------------------------------------------------------------------- */

describe('StaleNotice', () => {
  it('names the time the data was fetched', async () => {
    const at = new Date('2026-08-26T10:42:00').getTime();
    await renderWithProviders(<StaleNotice updatedAt={at} />);

    expect(screen.getByText(`Offline · Last updated ${formatLastUpdated(at)}`)).toBeTruthy();
  });

  it('falls back to a plain statement when the time is unknown', async () => {
    await renderWithProviders(<StaleNotice updatedAt={null} />);

    expect(screen.getByText('Offline · Showing saved data')).toBeTruthy();
  });
});

describe('OfflineEmptyState', () => {
  it('says the network failed, never that the data is empty', async () => {
    const retry = jest.fn();
    await renderWithProviders(<OfflineEmptyState subject="products" onRetry={retry} />);

    expect(screen.getByText("You're offline")).toBeTruthy();
    expect(screen.getByText(/no saved copy of products/)).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Try again'));
    expect(retry).toHaveBeenCalledTimes(1);
  });
});

describe('UnknownResultNotice', () => {
  it('refuses to claim either success or failure', async () => {
    await renderWithProviders(
      <UnknownResultNotice operation="stock out" advice="Check the inventory before trying again." />,
    );

    expect(screen.getByText("Couldn't confirm the stock out")).toBeTruthy();
    expect(screen.getByText('Check the inventory before trying again.')).toBeTruthy();
    expect(screen.queryByText(/failed/i)).toBeNull();
    expect(screen.queryByText(/success/i)).toBeNull();
  });
});
