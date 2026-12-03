/**
 * The centred dialog, drawn by `OverlayHost` in the app's own window: it makes
 * room for the keyboard, the back button closes it, and the screen behind it
 * is out of a screen reader's reach while it is open.
 */

import { act, fireEvent, screen } from '@testing-library/react-native';
import { BackHandler, Keyboard, Platform, StyleSheet, type ViewStyle } from 'react-native';

import { Modal } from '@/components/overlay';
import { Text } from '@/components/ui';
import { renderWithProviders } from '@/test-utils';

type Element = ReturnType<typeof screen.getByText>;

/** The first ancestor that sets `prop` in its style, and that value. */
function styleAbove(node: Element, prop: keyof ViewStyle): unknown {
  let current: Element | null = node;
  while (current !== null) {
    const style = StyleSheet.flatten(current.props.style as ViewStyle | undefined);
    if (style?.[prop] !== undefined) return style[prop];
    current = current.parent;
  }
  return undefined;
}

describe('Modal', () => {
  it('shows its content only while visible, and closes from its close button', async () => {
    const onClose = jest.fn();
    const view = await renderWithProviders(
      <Modal visible={false} onClose={onClose} title="New category">
        <Text>Name</Text>
      </Modal>,
    );
    expect(screen.queryByText('New category')).toBeNull();

    await view.rerender(
      <Modal visible onClose={onClose} title="New category">
        <Text>Name</Text>
      </Modal>,
    );
    expect(await screen.findByText('Name')).toBeOnTheScreen();

    await fireEvent.press(screen.getAllByRole('button', { name: 'Close' }).at(-1)!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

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
        <Modal visible onClose={onClose}>
          <Text>Name</Text>
        </Modal>,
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

  it('hides the screen behind it from screen readers while it is open', async () => {
    function App({ open }: { open: boolean }) {
      return (
        <>
          <Text>Categories</Text>
          <Modal visible={open} onClose={jest.fn()}>
            <Text>Name</Text>
          </Modal>
        </>
      );
    }

    const view = await renderWithProviders(<App open={false} />);
    expect(screen.getByText('Categories')).toBeOnTheScreen();

    await view.rerender(<App open />);
    expect(screen.queryByText('Categories')).toBeNull();
    expect(screen.getByText('Categories', { includeHiddenElements: true })).toBeOnTheScreen();
    expect(screen.getByText('Name')).toBeOnTheScreen();

    await view.rerender(<App open={false} />);
    expect(screen.getByText('Categories')).toBeOnTheScreen();
  });

  it('centres itself above the keyboard on iOS, and drops back once it is down', async () => {
    // On Android the whole app shrinks above the keyboard instead (`KeyboardRoom`).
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
      await renderWithProviders(
        <Modal visible onClose={jest.fn()}>
          <Text>Name</Text>
        </Modal>,
      );
      const body = await screen.findByText('Name');
      expect(styleAbove(body, 'paddingBottom')).toBe(0);

      await act(async () =>
        listeners.get('keyboardWillShow')?.({ endCoordinates: { height: 336 } }),
      );
      expect(styleAbove(screen.getByText('Name'), 'paddingBottom')).toBe(336);

      await act(async () => listeners.get('keyboardWillHide')?.({}));
      expect(styleAbove(screen.getByText('Name'), 'paddingBottom')).toBe(0);
    } finally {
      addListener.mockRestore();
      platform.restore();
    }
  });
});
