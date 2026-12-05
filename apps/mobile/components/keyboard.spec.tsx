/**
 * Room for the keyboard: how tall React Native says it is, and, on Android,
 * the app shrinking to the space above it, the resize edge to edge took away.
 */

import { act, renderHook, screen } from '@testing-library/react-native';
import { Keyboard, Platform, StyleSheet, type ViewStyle } from 'react-native';

import { KeyboardRoom } from '@/components/overlay';
import { useKeyboardHeight } from '@/components/overlay/keyboard';
import { Text } from '@/components/ui';
import { renderWithProviders } from '@/test-utils';

type Listener = (event: unknown) => void;

/** Captures the keyboard listeners, so a test can raise and lower the keyboard. */
function fakeKeyboard() {
  const listeners = new Map<string, Listener>();
  const spy = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
    event: string,
    listener: Listener,
  ) => {
    listeners.set(event, listener);
    return { remove: jest.fn() };
  }) as unknown as typeof Keyboard.addListener);

  return {
    emit: (event: string, payload: unknown = {}) =>
      act(async () => {
        listeners.get(event)?.(payload);
      }),
    restore: () => {
      spy.mockRestore();
    },
  };
}

describe('useKeyboardHeight', () => {
  it('on Android, is the height reported once the keyboard is up, and 0 once it is down', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'android');
    const keyboard = fakeKeyboard();
    try {
      const { result } = await renderHook(() => useKeyboardHeight());
      expect(result.current).toBe(0);

      await keyboard.emit('keyboardDidShow', { endCoordinates: { height: 300 } });
      expect(result.current).toBe(300);

      await keyboard.emit('keyboardDidHide');
      expect(result.current).toBe(0);
    } finally {
      keyboard.restore();
      platform.restore();
    }
  });

  it('on iOS, follows the keyboard as it starts to move', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'ios');
    const keyboard = fakeKeyboard();
    try {
      const { result } = await renderHook(() => useKeyboardHeight());

      await keyboard.emit('keyboardWillShow', { endCoordinates: { height: 336 } });
      expect(result.current).toBe(336);

      await keyboard.emit('keyboardWillHide');
      expect(result.current).toBe(0);
    } finally {
      keyboard.restore();
      platform.restore();
    }
  });
});

describe('KeyboardRoom', () => {
  function roomOf(label: string): ViewStyle | undefined {
    return (
      StyleSheet.flatten(screen.getByText(label).parent?.props.style as ViewStyle) ?? undefined
    );
  }

  it('on Android, shrinks the app to the space above the keyboard', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'android');
    const keyboard = fakeKeyboard();
    try {
      await renderWithProviders(
        <KeyboardRoom>
          <Text>App</Text>
        </KeyboardRoom>,
      );
      expect(roomOf('App')?.marginBottom).toBe(0);

      await keyboard.emit('keyboardDidShow', { endCoordinates: { height: 300 } });
      expect(roomOf('App')?.marginBottom).toBe(300);

      await keyboard.emit('keyboardDidHide');
      expect(roomOf('App')?.marginBottom).toBe(0);
    } finally {
      keyboard.restore();
      platform.restore();
    }
  });

  it('leaves the app alone on iOS, where screens avoid the keyboard themselves', async () => {
    const platform = jest.replaceProperty(Platform, 'OS', 'ios');
    const keyboard = fakeKeyboard();
    try {
      await renderWithProviders(
        <KeyboardRoom>
          <Text>App</Text>
        </KeyboardRoom>,
      );

      await keyboard.emit('keyboardWillShow', { endCoordinates: { height: 336 } });
      expect(roomOf('App')?.marginBottom).toBe(0);
    } finally {
      keyboard.restore();
      platform.restore();
    }
  });
});
