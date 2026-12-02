/**
 * The bottom sheet's contract: what is in it is reachable while it is open and
 * gone when it is not, and the fields inside it know they sit on `surface`.
 * The sheet's gestures and springs are native and mocked away.
 */

import { act, renderHook, screen } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { BackHandler, Keyboard, Platform, StyleSheet, type ViewStyle } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { TextInput } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
import { useKeyboardOverlap } from '@/components/overlay/keyboard';
import { Card, Text } from '@/components/ui';
import { lightColors } from '@/constants/colors';
import { renderWithProviders } from '@/test-utils';

type Element = ReturnType<typeof screen.getByText>;

/** The background the floating label paints its notch in: the nearest styled ancestor's. */
function notchColor(label: Element): string | undefined {
  let node: Element | null = label;
  for (let depth = 0; node !== null && depth < 8; depth += 1) {
    const style = StyleSheet.flatten(node.props.style as ViewStyle | undefined);
    if (style?.backgroundColor !== undefined) return String(style.backgroundColor);
    node = node.parent;
  }
  return undefined;
}

describe('BottomSheet', () => {
  it('shows its title and content only while visible', async () => {
    const view = await renderWithProviders(
      <BottomSheet visible={false} onClose={jest.fn()} title="Filter and sort">
        <Text>Status</Text>
      </BottomSheet>,
    );
    expect(screen.queryByText('Filter and sort')).toBeNull();

    await view.rerender(
      <BottomSheet visible onClose={jest.fn()} title="Filter and sort">
        <Text>Status</Text>
      </BottomSheet>,
    );

    expect(await screen.findByText('Filter and sort')).toBeOnTheScreen();
    expect(screen.getByText('Status')).toBeOnTheScreen();
  });

  it('tells the fields inside that they sit on surface', async () => {
    await renderWithProviders(
      <BottomSheet visible onClose={jest.fn()}>
        <TextInput label="Min" value="5" onChangeText={jest.fn()} />
      </BottomSheet>,
    );

    expect(notchColor(await screen.findByText('Min'))).toBe(lightColors.surface);
  });
});

describe('BottomSheet as a modal', () => {
  it('closes on the Android back button, before the screen behind it does', async () => {
    type BackListener = Parameters<typeof BackHandler.addEventListener>[1];
    let onBack: BackListener | undefined;
    const addListener = jest
      .spyOn(BackHandler, 'addEventListener')
      .mockImplementation((_event, handler) => {
        onBack = handler;
        return { remove: jest.fn() };
      });
    const onClose = jest.fn();

    try {
      await renderWithProviders(
        <BottomSheet visible onClose={onClose}>
          <Text>Status</Text>
        </BottomSheet>,
      );

      let handled: boolean | null | undefined;
      await act(async () => {
        handled = onBack?.({} as Parameters<BackListener>[0]);
      });

      expect(handled).toBe(true);
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      addListener.mockRestore();
    }
  });

  it('hides the screens below from screen readers while it is open', async () => {
    function App({ open }: { open: boolean }) {
      return (
        <>
          <Text>Products</Text>
          <BottomSheet visible={open} onClose={jest.fn()}>
            <Text>Status</Text>
          </BottomSheet>
        </>
      );
    }

    /** The nearest ancestor that sets whether its subtree is reachable. */
    function a11yLayer(label: Element) {
      let node: Element | null = label;
      while (node !== null && node.props.importantForAccessibility === undefined) {
        node = node.parent;
      }
      return node?.props.importantForAccessibility as string | undefined;
    }

    const view = await renderWithProviders(<App open={false} />);
    expect(a11yLayer(screen.getByText('Products'))).toBe('auto');

    await view.rerender(<App open />);
    expect(a11yLayer(screen.getByText('Products', { includeHiddenElements: true }))).toBe(
      'no-hide-descendants',
    );

    await view.rerender(<App open={false} />);
    expect(a11yLayer(screen.getByText('Products'))).toBe('auto');
  });
});

describe('useKeyboardOverlap', () => {
  const METRICS = {
    frame: { x: 0, y: 0, width: 412, height: 915 },
    insets: { top: 32, right: 0, bottom: 24, left: 0 },
  };

  function wrapper({ children }: { children: ReactNode }) {
    return <SafeAreaProvider initialMetrics={METRICS}>{children}</SafeAreaProvider>;
  }

  it('on Android, is the keyboard plus the navigation bar it sits on, and 0 once it is down', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'android');
    const listeners = new Map<string, (event: unknown) => void>();
    const addListener = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      listener: (event: unknown) => void,
    ) => {
      listeners.set(event, listener);
      return { remove: jest.fn() };
    }) as unknown as typeof Keyboard.addListener);

    try {
      const { result } = await renderHook(() => useKeyboardOverlap(), { wrapper });
      expect(result.current).toBe(0);

      // React Native reports the keyboard's height above the navigation bar.
      await act(async () =>
        listeners.get('keyboardDidShow')?.({ endCoordinates: { height: 300 } }),
      );
      expect(result.current).toBe(300 + METRICS.insets.bottom);

      await act(async () => listeners.get('keyboardDidHide')?.({}));
      expect(result.current).toBe(0);
    } finally {
      addListener.mockRestore();
      platform.restore();
    }
  });

  it('on iOS, is the height iOS reports, which already includes the home indicator', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'ios');
    const listeners = new Map<string, (event: unknown) => void>();
    const addListener = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      listener: (event: unknown) => void,
    ) => {
      listeners.set(event, listener);
      return { remove: jest.fn() };
    }) as unknown as typeof Keyboard.addListener);

    try {
      const { result } = await renderHook(() => useKeyboardOverlap(), { wrapper });

      await act(async () =>
        listeners.get('keyboardWillShow')?.({ endCoordinates: { height: 336 } }),
      );
      expect(result.current).toBe(336);

      await act(async () => listeners.get('keyboardWillHide')?.({}));
      expect(result.current).toBe(0);
    } finally {
      addListener.mockRestore();
      platform.restore();
    }
  });
});

describe('FieldFrame notch', () => {
  it('is painted in the screen background by default, and in the card on a card', async () => {
    await renderWithProviders(
      <>
        <TextInput label="On the screen" value="a" onChangeText={jest.fn()} />
        <Card>
          <TextInput label="On a card" value="b" onChangeText={jest.fn()} />
        </Card>
        <Card variant="flat">
          <TextInput label="On a flat card" value="c" onChangeText={jest.fn()} />
        </Card>
      </>,
    );

    expect(notchColor(await screen.findByText('On the screen'))).toBe(lightColors.background);
    expect(notchColor(screen.getByText('On a card'))).toBe(lightColors.surface);
    expect(notchColor(screen.getByText('On a flat card'))).toBe(lightColors.surfaceSecondary);
  });
});
