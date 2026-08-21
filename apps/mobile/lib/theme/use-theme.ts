import { useContext } from 'react';

import { palettes, type ColorPalette } from '@/constants/colors';

import { ThemeContext, type ThemeContextValue } from './theme-provider';

export function useTheme(): ThemeContextValue {
  const value = useContext(ThemeContext);

  if (value === null) {
    throw new Error(
      'useTheme() was called outside <ThemeProvider>. Wrap the app root (app/_layout.tsx) in <ThemeProvider>.',
    );
  }

  return value;
}

/**
 * Raw colour values for the active scheme.
 *
 * Only for native props that cannot take a className — ActivityIndicator
 * `color`, TextInput `selectionColor` / `placeholderTextColor`, StatusBar,
 * navigation themes. Everything else uses semantic NativeWind classes.
 */
export function useThemeColors(): ColorPalette {
  const { scheme } = useTheme();
  return palettes[scheme];
}
