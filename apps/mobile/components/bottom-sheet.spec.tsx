/**
 * The bottom sheet's contract: what is in it is reachable while it is open and
 * gone when it is not, and the fields inside it know they sit on `surface`.
 * The sheet's gestures and springs are native and mocked away.
 */

import { act, fireEvent, screen } from '@testing-library/react-native';
import { BackHandler, StyleSheet, type ViewStyle } from 'react-native';

import { TextInput } from '@/components/form';
import { BottomSheet, SheetTextInput } from '@/components/overlay';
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

describe('SheetTextInput', () => {
  function Field({ value }: { value: string }) {
    return <SheetTextInput testID="field" value={value} onChangeText={onChangeText} />;
  }
  const onChangeText = jest.fn();
  const field = () => screen.getByTestId('field');

  beforeEach(() => {
    onChangeText.mockClear();
  });

  it('never hands the field an older text than was typed while its owner catches up', async () => {
    const view = await renderWithProviders(<Field value="" />);

    // Two keys before the owner re-renders, as through a sheet's portal.
    await fireEvent.changeText(field(), 'a');
    await fireEvent.changeText(field(), 'ab');
    expect(field().props.value).toBe('ab');
    expect(onChangeText.mock.calls).toEqual([['a'], ['ab']]);

    // The owner a keystroke behind, then level.
    await view.rerender(<Field value="a" />);
    expect(field().props.value).toBe('ab');
    await view.rerender(<Field value="ab" />);
    expect(field().props.value).toBe('ab');
  });

  it('takes a text set from outside: cleared, reset or set in code', async () => {
    const view = await renderWithProviders(<Field value="" />);
    await fireEvent.changeText(field(), 'nike');
    await view.rerender(<Field value="nike" />);

    await view.rerender(<Field value="" />);
    expect(field().props.value).toBe('');

    await view.rerender(<Field value="Puma" />);
    expect(field().props.value).toBe('Puma');
  });

  it('stays uncontrolled without a value', async () => {
    await renderWithProviders(
      <SheetTextInput testID="field" defaultValue="Bata" onChangeText={onChangeText} />,
    );
    await fireEvent.changeText(field(), 'Batas');

    expect(field().props.value).toBeUndefined();
    expect(onChangeText).toHaveBeenCalledWith('Batas');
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
