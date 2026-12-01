/**
 * The offline banner's host, and what it promises the app below it: losing and
 * regaining the connection changes the bar and the top inset, and nothing else.
 *
 * The host wraps the navigator, every mounted screen and the toast provider, so
 * a remount here is not a flicker. It throws away a half-typed sale or purchase
 * order and the toast on screen, every time the signal drops or comes back.
 */

import { act, fireEvent, screen } from '@testing-library/react-native';
import { useEffect, useState } from 'react';
import { Text as RNText, TextInput, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';

import { Pressable } from '@/components/ui';
import { setNetworkState } from '@/jest.setup';
import { startNetworkMonitor } from '@/lib/network';
import { renderWithProviders } from '@/test-utils';

import { OfflineBannerHost } from './offline-banner';

const OFFLINE = 'Offline · Showing saved information';

/** A status bar's worth of top inset, so "the real inset" and "zero" differ. */
const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, right: 0, bottom: 34, left: 0 },
};

const onMount = jest.fn();

/**
 * Stands in for a screen with work in progress on it: a tap count, a draft in
 * a text field, and the top inset it was handed.
 */
function DraftScreen() {
  const [taps, setTaps] = useState(0);
  const [draft, setDraft] = useState('');
  const insets = useSafeAreaInsets();

  useEffect(() => {
    onMount();
  }, []);

  return (
    <View>
      <RNText>{`taps: ${taps}`}</RNText>
      <Pressable accessibilityRole="button" onPress={() => setTaps((count) => count + 1)}>
        <RNText>Tap</RNText>
      </Pressable>
      <TextInput accessibilityLabel="Draft" value={draft} onChangeText={setDraft} />
      <RNText>{`top inset: ${insets.top}`}</RNText>
    </View>
  );
}

async function renderHost(): Promise<void> {
  await renderWithProviders(
    <SafeAreaProvider initialMetrics={METRICS}>
      <OfflineBannerHost>
        <DraftScreen />
      </OfflineBannerHost>
    </SafeAreaProvider>,
  );
}

/** Inside `act`: the OS reporting a change is an event from outside React. */
async function goOffline(): Promise<void> {
  await act(async () => {
    setNetworkState({ isConnected: false, isInternetReachable: false });
  });
}

async function goOnline(): Promise<void> {
  await act(async () => {
    setNetworkState({ isConnected: true, isInternetReachable: true });
  });
}

describe('OfflineBannerHost', () => {
  let stop: (() => void) | null = null;

  beforeEach(async () => {
    stop = startNetworkMonitor();
    await Promise.resolve();
  });

  afterEach(() => {
    stop?.();
    stop = null;
  });

  it('keeps the screen below it, and the work on it, as the banner comes and goes', async () => {
    await renderHost();
    await fireEvent.press(screen.getByRole('button', { name: 'Tap' }));
    await fireEvent.changeText(screen.getByLabelText('Draft'), 'AB-101 size 9');
    expect(onMount).toHaveBeenCalledTimes(1);

    await goOffline();

    expect(screen.getByText(OFFLINE)).toBeOnTheScreen();
    expect(screen.getByText('taps: 1')).toBeOnTheScreen();
    expect(screen.getByLabelText('Draft')).toHaveDisplayValue('AB-101 size 9');

    await fireEvent.press(screen.getByRole('button', { name: 'Tap' }));
    await goOnline();

    expect(screen.queryByText(OFFLINE)).toBeNull();
    expect(screen.getByText('taps: 2')).toBeOnTheScreen();
    expect(screen.getByLabelText('Draft')).toHaveDisplayValue('AB-101 size 9');
    expect(onMount).toHaveBeenCalledTimes(1);
  });

  it('claims the top inset only while the banner is showing', async () => {
    await renderHost();

    expect(screen.getByText('top inset: 47')).toBeOnTheScreen();

    await goOffline();

    // The bar takes the status-bar gap, and the screen below is told there is
    // none left, so it is not counted twice.
    expect(screen.getByLabelText(OFFLINE)).toHaveStyle({ paddingTop: 47 });
    expect(screen.getByText('top inset: 0')).toBeOnTheScreen();

    await goOnline();

    expect(screen.getByText('top inset: 47')).toBeOnTheScreen();
  });
});
