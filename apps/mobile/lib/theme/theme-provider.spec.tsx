/**
 * The provider must be able to switch palettes without remounting the app.
 *
 * NativeWind wraps a component in a variable provider the first time its style
 * carries CSS variables, and a component that gains them after its first render
 * is remounted, with everything under it. Under the provider that is the whole
 * app, navigator included, and on a phone it surfaced as "Couldn't find a
 * navigation context" the moment someone picked Phone theme.
 */
// NativeWind skips wiring React Native's components through its interop when
// NODE_ENV is 'test'. The app runs with it, and the bug lives in it, so wire it.
import 'react-native-css-interop/dist/runtime/components';
import { act, render, screen } from '@testing-library/react-native';
import { useEffect } from 'react';
import { Text } from 'react-native';

import { lightColors } from '@/constants/colors';
import { usePreferencesStore } from '@/store/preferences-store';

import { ThemeProvider } from './theme-provider';
import { useThemeColors } from './use-theme';

jest.mock('@/modules/material-you', () => ({
  getSystemAccent: () => '#0B57D0',
}));

let mounts = 0;

function Probe() {
  const colors = useThemeColors();
  useEffect(() => {
    mounts += 1;
  }, []);
  return <Text>{colors.primary}</Text>;
}

beforeEach(() => {
  mounts = 0;
  usePreferencesStore.setState({ themeMode: 'light', palette: 'monochrome' });
});

describe('ThemeProvider', () => {
  it('switches to the phone palette without remounting what it wraps', async () => {
    await render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>,
    );
    expect(screen.getByText(lightColors.primary)).toBeOnTheScreen();
    expect(mounts).toBe(1);

    await act(async () => {
      usePreferencesStore.getState().setPalette('system');
    });

    // The colours changed, and nothing below the provider was rebuilt.
    expect(screen.queryByText(lightColors.primary)).toBeNull();
    expect(mounts).toBe(1);

    await act(async () => {
      usePreferencesStore.getState().setPalette('monochrome');
    });

    expect(screen.getByText(lightColors.primary)).toBeOnTheScreen();
    expect(mounts).toBe(1);
  });
});
