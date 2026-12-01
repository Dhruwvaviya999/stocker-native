/**
 * The toast's promise: an outcome is confirmed, the confirmation goes away on
 * its own or on a tap, and a screen rendered without a provider still works.
 */

import { act, fireEvent, screen, within } from '@testing-library/react-native';
import { AccessibilityInfo, Dimensions, Platform, StyleSheet } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { Button } from '@/components/ui';
import { renderWithProviders } from '@/test-utils';

import {
  TOAST_DURATION_MS,
  TOAST_TOP_OFFSET,
  ToastProvider,
  toastTopOffset,
  useToast,
} from './toast';

/** What a screen reader hears for the default trigger: the message, then the description. */
const SPOKEN = 'Product created. AB-101 is in the catalog';

/** A status bar's worth of top inset, so "below the inset" and "below the top" differ. */
const METRICS = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 47, right: 0, bottom: 34, left: 0 },
};

/**
 * Sets the system text size through `Dimensions.set`, where the OS's change
 * event lands, so `useWindowDimensions` reports it. React Native's Jest
 * environment starts at 2, its mock device's, not at the default of 1.
 */
function setFontScale(fontScale: number): void {
  Dimensions.set({
    window: { ...Dimensions.get('window'), fontScale },
    screen: { ...Dimensions.get('screen'), fontScale },
  });
}

interface TriggerProps {
  label?: string;
  message?: string;
  description?: string;
}

function Trigger({
  label = 'Save',
  message = 'Product created',
  description = 'AB-101 is in the catalog',
}: TriggerProps) {
  const toast = useToast();
  return (
    <Button
      label={label}
      onPress={() => {
        toast.success(message, description);
      }}
    />
  );
}

describe('Toast', () => {
  /** What React Native's Jest environment reports, put back once these tests are done. */
  const environmentFontScale = Dimensions.get('window').fontScale;

  beforeEach(() => {
    // The default text size, so where a toast sits is the app's choice and not
    // the mock device's.
    setFontScale(1);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  afterAll(() => {
    setFontScale(environmentFontScale);
  });

  it('shows the message and its description', async () => {
    await renderWithProviders(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Product created')).toBeTruthy();
    expect(screen.getByText('AB-101 is in the catalog')).toBeTruthy();
  });

  it('dismisses on tap', async () => {
    await renderWithProviders(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await fireEvent.press(
      await screen.findByLabelText('Product created. AB-101 is in the catalog'),
    );

    expect(screen.queryByText('Product created')).toBeNull();
  });

  it('dismisses itself after a few seconds', async () => {
    jest.useFakeTimers();
    await renderWithProviders(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Product created')).toBeTruthy();

    await act(async () => {
      jest.advanceTimersByTime(TOAST_DURATION_MS);
    });

    expect(screen.queryByText('Product created')).toBeNull();
  });

  it('does nothing, rather than crash, with no provider above it', async () => {
    await renderWithProviders(<Trigger />);

    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));

    expect(screen.queryByText('Product created')).toBeNull();
  });

  it('replaces the toast on screen, and gives the new one its full time', async () => {
    // The arithmetic below is for a three-second toast.
    expect(TOAST_DURATION_MS).toBe(3000);
    jest.useFakeTimers();
    await renderWithProviders(
      <ToastProvider>
        <Trigger />
        <Trigger label="Archive" message="Product archived" description="AB-101 is off sale" />
      </ToastProvider>,
    );

    // A at 0 s, then B at 2 s, a second before A would have gone on its own.
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Archive' }));

    // 4 s: past A's three seconds, inside B's. Only B, and B is still up.
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    expect(screen.getByText('Product archived')).toBeTruthy();
    expect(screen.queryByText('Product created')).toBeNull();

    // 5 s: three seconds after B appeared, not after A did.
    await act(async () => {
      jest.advanceTimersByTime(1000);
    });
    expect(screen.queryByText('Product archived')).toBeNull();
  });

  it('clears its own timer when it unmounts with a toast still up', async () => {
    jest.useFakeTimers();
    // Spied after the fake clock is installed, so the spies wrap the fakes.
    const setTimer = jest.spyOn(globalThis, 'setTimeout');
    const clearTimer = jest.spyOn(globalThis, 'clearTimeout');
    const view = await renderWithProviders(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByText('Product created')).toBeTruthy();

    // The toast's own timer, picked out by its duration. Not a count of every
    // pending timer: React Native's environment keeps timers of its own.
    const own = setTimer.mock.calls.flatMap((call, index) =>
      call[1] === TOAST_DURATION_MS ? [setTimer.mock.results[index]?.value] : [],
    );
    expect(own).toHaveLength(1);
    expect(clearTimer).not.toHaveBeenCalledWith(own[0]);

    await view.unmount();

    expect(clearTimer).toHaveBeenCalledWith(own[0]);
    setTimer.mockRestore();
    clearTimer.mockRestore();
  });

  /** Shows the default toast under a status bar's inset; resolves to the band the card sits in. */
  async function showToastBand() {
    await renderWithProviders(
      <SafeAreaProvider initialMetrics={METRICS}>
        <ToastProvider>
          <Trigger />
        </ToastProvider>
      </SafeAreaProvider>,
    );

    await fireEvent.press(await screen.findByRole('button', { name: 'Save' }));

    // The card, inside its entrance animation, inside the band it sits in.
    return (await screen.findByLabelText(SPOKEN)).parent?.parent;
  }

  it('sits below the inset and the header row, and lets a touch beside the card through', async () => {
    const band = await showToastBand();

    expect(StyleSheet.flatten(band?.props.style)).toMatchObject({
      position: 'absolute',
      top: METRICS.insets.top + TOAST_TOP_OFFSET,
      pointerEvents: 'box-none',
    });
  });

  it('moves down with the header when the system text is larger', async () => {
    // Android's 150% text: the header's lines are taller, so its controls end lower.
    setFontScale(1.5);
    const band = await showToastBand();

    expect(toastTopOffset(1.5)).toBeGreaterThan(TOAST_TOP_OFFSET);
    expect(StyleSheet.flatten(band?.props.style)).toMatchObject({
      top: METRICS.insets.top + toastTopOffset(1.5),
    });
  });

  it('is 72 at the default text size or smaller, and clears a two-line header at larger', () => {
    // iOS's smallest text size, then the default.
    expect(toastTopOffset(0.823)).toBe(TOAST_TOP_OFFSET);
    expect(toastTopOffset(1)).toBe(TOAST_TOP_OFFSET);
    // A header with a two-line subtitle, on native: Back ends at 84.375 at
    // 1.5, and a small labelled Button's touch target at 103.375 at 2. Each
    // keeps the 4.625pt that 72 leaves below them at 1.
    expect(toastTopOffset(1.5)).toBe(89);
    expect(toastTopOffset(2)).toBe(108);
  });
});

describe('Toast for screen readers', () => {
  let queued: jest.SpiedFunction<typeof AccessibilityInfo.announceForAccessibilityWithOptions>;
  let plain: jest.SpiedFunction<typeof AccessibilityInfo.announceForAccessibility>;
  let platform: jest.ReplaceProperty<typeof Platform.OS> | undefined;

  beforeEach(() => {
    queued = jest.spyOn(AccessibilityInfo, 'announceForAccessibilityWithOptions');
    plain = jest.spyOn(AccessibilityInfo, 'announceForAccessibility');
  });

  afterEach(() => {
    queued.mockRestore();
    plain.mockRestore();
    platform?.restore();
    platform = undefined;
  });

  /** The roles ARIA makes live regions by themselves: `alert` is assertive, `status` polite. */
  const LIVE_ROLES = ['alert', 'status'];

  /**
   * Every element that reads its content out on its own, whatever its
   * politeness: `aria-live` that is not off, Android's `accessibilityLiveRegion`
   * that is not none, and a live role through either `role` or
   * `accessibilityRole`.
   */
  function liveRegions(view: Awaited<ReturnType<typeof renderWithProviders>>) {
    return view.container.queryAll(
      ({ props }) =>
        (props['aria-live'] !== undefined && props['aria-live'] !== 'off') ||
        (props.accessibilityLiveRegion !== undefined && props.accessibilityLiveRegion !== 'none') ||
        LIVE_ROLES.includes(props.role) ||
        LIVE_ROLES.includes(props.accessibilityRole),
    );
  }

  it('is announced once on iOS, queued, as the message and its description', async () => {
    // The Jest preset runs as iOS.
    const view = await renderWithProviders(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Product created');
    // A render that is not a new toast says nothing more.
    await view.rerender(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    expect(queued).toHaveBeenCalledTimes(1);
    expect(queued).toHaveBeenCalledWith(SPOKEN, { queue: true });
    expect(plain).not.toHaveBeenCalled();
    // The announcer is the only voice: no live region to read it a second time.
    expect(liveRegions(view)).toHaveLength(0);
  });

  it('is announced once on Android, through the plain announcer', async () => {
    platform = jest.replaceProperty(Platform, 'OS', 'android');
    const view = await renderWithProviders(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('Product created');

    expect(plain).toHaveBeenCalledTimes(1);
    expect(plain).toHaveBeenCalledWith(SPOKEN);
    expect(queued).not.toHaveBeenCalled();
    expect(liveRegions(view)).toHaveLength(0);
  });

  it('on web, speaks through a live region that was there before the toast', async () => {
    platform = jest.replaceProperty(Platform, 'OS', 'web');
    const view = await renderWithProviders(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );

    // Mounted, and empty, before anything has happened: a region that arrives
    // together with its text is often not read at all.
    const regions = liveRegions(view);
    expect(regions).toHaveLength(1);
    const region = regions[0]!;
    expect(region.props['aria-live']).toBe('polite');
    expect(region.props.role).toBe('status');
    expect(region.children).toHaveLength(0);
    // Never a touch target.
    expect(StyleSheet.flatten(region.props.style)).toMatchObject({ pointerEvents: 'none' });

    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));

    // The same node, now holding the words.
    expect(within(region).getByText(SPOKEN)).toBeTruthy();
    // And still the only region: the card on screen is not a second voice.
    const after = liveRegions(view);
    expect(after).toHaveLength(1);
    expect(after[0]).toBe(region);
    // react-native-web's announcer is a no-op, so the region is the only voice.
    expect(queued).not.toHaveBeenCalled();
    expect(plain).not.toHaveBeenCalled();
  });
});
