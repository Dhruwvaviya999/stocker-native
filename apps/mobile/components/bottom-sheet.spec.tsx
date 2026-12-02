/**
 * The bottom sheet's contract: what is in it is reachable while it is open and
 * gone when it is not, and the fields inside it know they sit on `surface`.
 * The sheet's gestures and springs are native and mocked away.
 */

import { screen } from '@testing-library/react-native';
import { StyleSheet, type ViewStyle } from 'react-native';

import { TextInput } from '@/components/form';
import { BottomSheet } from '@/components/overlay';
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
