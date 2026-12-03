/**
 * The Material 3 controls' contract: what a screen relies on when it swaps a
 * hand-built control for one of these. Selection has to be announced, not just
 * coloured; a radio has to say it is checked; a press on the current segment
 * must not re-fire a change; and the FAB must step aside for the keyboard.
 */

import { act, fireEvent, screen } from '@testing-library/react-native';
import { Keyboard, Platform, StyleSheet, type ViewStyle } from 'react-native';

import { Chip, Fab, Pressable, SegmentedButtons, Text } from '@/components/ui';
import {
  hasRoundedCorners,
  hitSlopInsets,
  rippleConfig,
  withoutPressedClasses,
} from '@/components/ui/pressable';
import { renderWithProviders } from '@/test-utils';

/*
 * The Android branch of Pressable cannot run under jest-expo's iOS default, so
 * the decisions it makes are tested through the helpers it is built from.
 */
describe('Pressable on Android', () => {
  it('paints the ripple as the M3 10% pressed state layer of the ink', () => {
    expect(rippleConfig('#6B47BB', false)).toEqual({
      color: '#6B47BB1A',
      borderless: false,
      foreground: false,
    });
  });

  it('draws the ripple in the foreground on rounded views, where the corner clip applies', () => {
    expect(rippleConfig('#FFFFFF', true).foreground).toBe(true);
  });

  it('treats any rounded class as rounded, except rounded-none', () => {
    expect(hasRoundedCorners('min-h-8 rounded-sm border')).toBe(true);
    expect(hasRoundedCorners('rounded-full')).toBe(true);
    expect(hasRoundedCorners('absolute rounded-[6px]')).toBe(true);
    expect(hasRoundedCorners('flex-row rounded-none')).toBe(false);
    expect(hasRoundedCorners('flex-row px-4')).toBe(false);
    expect(hasRoundedCorners(undefined)).toBe(false);
  });

  it('drops the pressed classes the ripple replaces, and keeps everything else', () => {
    expect(
      withoutPressedClasses('bg-primary active:bg-primary-pressed px-4 active:opacity-70'),
    ).toBe('bg-primary px-4');
  });
});

/*
 * react-native-web ignores `hitSlop`, so on web the wrapper draws the slop as a
 * box. These run the real web branch by switching Platform.OS, as the toast
 * spec does.
 */
describe('Pressable hit slop on web', () => {
  let platform: jest.ReplaceProperty<typeof Platform.OS> | undefined;

  afterEach(() => {
    platform?.restore();
    platform = undefined;
  });

  type Element = ReturnType<typeof screen.getByRole>;

  /** Views under `root` drawn `inset` points past the top of their parent. */
  function slopAreas(root: Element, inset: number): Element[] {
    const found: Element[] = [];
    const visit = (node: Element) => {
      for (const child of node.children) {
        if (typeof child === 'string') continue;
        const style = StyleSheet.flatten(child.props.style as never) as ViewStyle | undefined;
        if (style?.position === 'absolute' && style.top === -inset) found.push(child);
        visit(child);
      }
    };
    visit(root);
    return found;
  }

  it('reads hitSlop as four edges, and nothing to extend as null', () => {
    expect(hitSlopInsets(8)).toEqual({ top: 8, left: 8, bottom: 8, right: 8 });
    expect(hitSlopInsets({ top: 6, bottom: 6 })).toEqual({ top: 6, left: 0, bottom: 6, right: 0 });
    expect(hitSlopInsets(0)).toBeNull();
    expect(hitSlopInsets(null)).toBeNull();
    expect(hitSlopInsets(undefined)).toBeNull();
  });

  it('draws the slop past each edge, and a press on it presses the control', async () => {
    platform = jest.replaceProperty(Platform, 'OS', 'web');
    const onPress = jest.fn();
    await renderWithProviders(
      <Pressable hitSlop={8} onPress={onPress} accessibilityRole="button" accessibilityLabel="Add">
        <Text>+</Text>
      </Pressable>,
    );

    const button = await screen.findByRole('button', { name: 'Add' });
    const areas = slopAreas(button, 8);
    expect(areas).toHaveLength(1);
    expect(StyleSheet.flatten(areas[0]!.props.style as never)).toMatchObject({
      position: 'absolute',
      top: -8,
      left: -8,
      bottom: -8,
      right: -8,
    });

    await fireEvent.press(areas[0]!);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('keeps a render-function child working', async () => {
    platform = jest.replaceProperty(Platform, 'OS', 'web');
    await renderWithProviders(
      <Pressable hitSlop={4} accessibilityRole="button" accessibilityLabel="Edit">
        {({ pressed }) => <Text>{pressed ? 'Pressing' : 'Edit'}</Text>}
      </Pressable>,
    );

    const button = await screen.findByRole('button', { name: 'Edit' });
    expect(screen.getByText('Edit')).toBeTruthy();
    expect(slopAreas(button, 4)).toHaveLength(1);
  });

  it('leaves iOS to the native hitSlop and draws nothing', async () => {
    await renderWithProviders(
      <Pressable hitSlop={8} accessibilityRole="button" accessibilityLabel="Add">
        <Text>+</Text>
      </Pressable>,
    );

    const button = await screen.findByRole('button', { name: 'Add' });
    expect(slopAreas(button, 8)).toHaveLength(0);
    expect(button.props.hitSlop).toBe(8);
  });
});

describe('Pressable', () => {
  it('presses through, with or without a ripple', async () => {
    const onPress = jest.fn();
    const onBackdrop = jest.fn();
    await renderWithProviders(
      <>
        <Pressable accessibilityRole="button" accessibilityLabel="Open" onPress={onPress}>
          <Text>Open</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          ripple="none"
          onPress={onBackdrop}
        />
      </>,
    );

    await fireEvent.press(await screen.findByRole('button', { name: 'Open' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Close' }));

    expect(onPress).toHaveBeenCalledTimes(1);
    expect(onBackdrop).toHaveBeenCalledTimes(1);
  });
});

describe('Chip', () => {
  it('announces a selected filter as selected', async () => {
    await renderWithProviders(
      <>
        <Chip label="Shop" selected onPress={jest.fn()} />
        <Chip label="Godown" selected={false} icon="business-outline" onPress={jest.fn()} />
      </>,
    );

    expect(await screen.findByRole('button', { name: 'Shop' })).toBeSelected();
    expect(screen.getByRole('button', { name: 'Godown' })).not.toBeSelected();
  });

  it('announces a radio chip as checked, for one-of-a-set choices', async () => {
    await renderWithProviders(
      <>
        <Chip label="Pair" role="radio" selected onPress={jest.fn()} />
        <Chip label="Piece" role="radio" selected={false} onPress={jest.fn()} />
      </>,
    );

    expect(await screen.findByRole('radio', { name: 'Pair' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Piece' })).not.toBeChecked();
  });

  it('does not fire when disabled', async () => {
    const onPress = jest.fn();
    await renderWithProviders(<Chip label="Shop" selected={false} disabled onPress={onPress} />);

    await fireEvent.press(await screen.findByRole('button', { name: 'Shop' }));

    expect(onPress).not.toHaveBeenCalled();
  });
});

describe('SegmentedButtons', () => {
  const OPTIONS = [
    { value: 'active', label: 'Active' },
    { value: 'inactive', label: 'Inactive' },
    { value: 'all', label: 'All', accessibilityLabel: 'All customers' },
  ] as const;

  it('announces which segment is selected, by its accessible name', async () => {
    await renderWithProviders(
      <SegmentedButtons options={OPTIONS} value="active" onChange={jest.fn()} />,
    );

    expect(await screen.findByRole('button', { name: 'Active' })).toBeSelected();
    expect(screen.getByRole('button', { name: 'Inactive' })).not.toBeSelected();
    expect(screen.getByRole('button', { name: 'All customers' })).not.toBeSelected();
  });

  it('reports a new choice, and not a press on the current one', async () => {
    const onChange = jest.fn();
    await renderWithProviders(
      <SegmentedButtons options={OPTIONS} value="active" onChange={onChange} />,
    );

    await fireEvent.press(await screen.findByRole('button', { name: 'Active' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Inactive' }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('inactive');
  });

  it('works as a radio group for a form value', async () => {
    await renderWithProviders(
      <SegmentedButtons
        role="radio"
        options={[
          { value: 0, label: 'Shop → Godown' },
          { value: 1, label: 'Godown → Shop' },
        ]}
        value={0}
        onChange={jest.fn()}
      />,
    );

    // Each segment is its own radio. (The container's `radiogroup` role is a
    // hint for TalkBack; it is deliberately not an accessible element itself,
    // which on iOS would swallow the radios inside it.)
    expect(await screen.findByRole('radio', { name: 'Shop → Godown' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Godown → Shop' })).not.toBeChecked();
  });

  it('refuses every press while disabled', async () => {
    const onChange = jest.fn();
    await renderWithProviders(
      <SegmentedButtons options={OPTIONS} value="active" onChange={onChange} disabled />,
    );

    await fireEvent.press(await screen.findByRole('button', { name: 'Inactive' }));

    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('Fab', () => {
  it('is a labelled button that runs its action', async () => {
    const onPress = jest.fn();
    await renderWithProviders(<Fab label="New product" icon="add" onPress={onPress} />);

    await fireEvent.press(await screen.findByRole('button', { name: 'New product' }));

    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('steps aside while the keyboard is up, and comes back after', async () => {
    const listeners = new Map<string, () => void>();
    const addListener = jest.spyOn(Keyboard, 'addListener').mockImplementation(((
      event: string,
      listener: () => void,
    ) => {
      listeners.set(event, listener);
      return { remove: jest.fn() };
    }) as unknown as typeof Keyboard.addListener);

    try {
      await renderWithProviders(<Fab label="New sale" icon="add" onPress={jest.fn()} />);
      expect(await screen.findByRole('button', { name: 'New sale' })).toBeOnTheScreen();

      await act(async () => listeners.get('keyboardDidShow')?.());
      expect(screen.queryByRole('button', { name: 'New sale' })).toBeNull();

      await act(async () => listeners.get('keyboardDidHide')?.());
      expect(screen.getByRole('button', { name: 'New sale' })).toBeOnTheScreen();
    } finally {
      addListener.mockRestore();
    }
  });
});
