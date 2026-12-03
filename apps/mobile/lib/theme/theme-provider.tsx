import { StatusBar } from 'expo-status-bar';
import { colorScheme as nativewindColorScheme, vars } from 'nativewind';
import {
  createContext,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { Platform, StyleSheet, View, useColorScheme as useSystemColorScheme } from 'react-native';

import { palettes, type ColorPalette } from '@/constants/colors';
import { subscribeToAppState } from '@/lib/app-state';
import { getSystemAccent } from '@/modules/material-you';
import {
  usePalette,
  useSetPalette,
  useSetThemeMode,
  useThemeMode,
} from '@/store/preferences-store';

import { buildDynamicPalette, toCssVars } from './dynamic-palette';

/** What the user chose. 'system' follows the OS. */
export type ThemeMode = 'light' | 'dark' | 'system';

/** What is actually rendering — 'system' is always resolved away. */
export type ColorScheme = 'light' | 'dark';

/**
 * Where the accent and neutrals come from. 'monochrome' is the app's own ink
 * palette; 'system' is the phone's Material You colours (Android 12 and newer),
 * falling back to monochrome wherever the device has none. Independent of the
 * light/dark choice: either palette renders in either scheme.
 */
export type Palette = 'monochrome' | 'system';

export interface ThemeContextValue {
  mode: ThemeMode;
  scheme: ColorScheme;
  setMode: (mode: ThemeMode) => void;
  palette: Palette;
  setPalette: (palette: Palette) => void;
  /** False on iOS, on Android 11 and older, and in a build without the native module. */
  systemPaletteAvailable: boolean;
  /** Raw values for the active scheme and palette, for props that cannot take a className. */
  colors: ColorPalette;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export interface ThemeProviderProps {
  children: ReactNode;
}

export function ThemeProvider({ children }: ThemeProviderProps): ReactElement {
  const mode = useThemeMode();
  const setMode = useSetThemeMode();
  const palette = usePalette();
  const setPalette = useSetPalette();
  const systemScheme = useSystemColorScheme();

  // `useColorScheme()` can return null before Appearance has a value; treat
  // anything that is not explicitly 'dark' as light.
  const scheme: ColorScheme =
    mode === 'system' ? (systemScheme === 'dark' ? 'dark' : 'light') : mode;

  // The wallpaper accent, re-read whenever the app returns to the foreground: a
  // wallpaper change happens in another app, and Android does not restart us
  // for it. Same string, same state — no render when nothing changed.
  const [systemAccent, setSystemAccent] = useState<string | null>(getSystemAccent);
  useEffect(
    () =>
      subscribeToAppState((status) => {
        if (status === 'active') setSystemAccent(getSystemAccent());
      }),
    [],
  );

  // Tailwind runs in `darkMode: 'class'`, so NativeWind has to be told the
  // scheme. *What* to tell it differs by platform, and getting this wrong
  // silently breaks "System" mode:
  //  - native: hand it `mode`. `set('light' | 'dark')` calls
  //    `Appearance.setColorScheme(...)`, an app-wide override that makes
  //    `useColorScheme()` report our own value forever — so 'system' would
  //    never follow the device again. Only `set('system')` releases it.
  //  - web: hand it `scheme`. There `set()` toggles the `dark` class on the
  //    root element, and anything that is not exactly 'dark' removes it, so
  //    passing 'system' would pin the web build to the light palette.
  useEffect(() => {
    nativewindColorScheme.set(Platform.OS === 'web' ? scheme : mode);
  }, [mode, scheme]);

  const dynamic = useMemo(
    () =>
      palette === 'system' && systemAccent !== null
        ? buildDynamicPalette(systemAccent, scheme)
        : null,
    [palette, systemAccent, scheme],
  );

  // Set on every render, monochrome included: see the comment on the View below.
  const rootStyle = useMemo(
    () => [styles.root, vars(dynamic?.cssVars ?? toCssVars(palettes[scheme]))],
    [dynamic, scheme],
  );

  const value = useMemo<ThemeContextValue>(
    () => ({
      mode,
      scheme,
      setMode,
      palette,
      setPalette,
      systemPaletteAvailable: systemAccent !== null,
      colors: dynamic?.colors ?? palettes[scheme],
    }),
    [mode, scheme, setMode, palette, setPalette, systemAccent, dynamic],
  );

  return (
    <ThemeContext.Provider value={value}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      {/*
        The semantic classes (`bg-primary`, `text-muted`, ...) read CSS variables.
        They are set here at runtime for whichever palette is on, so no component
        needs to know which one it is.

        They are set from the very first render, even for monochrome, whose
        values are global.css's own (constants/colors.ts mirrors it, and a test
        holds them equal). NativeWind wraps a component in a variable provider
        the first time its style carries variables, and one that gains them
        later is remounted with everything under it. Here that is the whole
        app: picking Phone theme rebuilt the navigator mid-render and crashed
        with "Couldn't find a navigation context". Present from the start, the
        variables only ever change value, and nothing remounts.
      */}
      <View style={rootStyle}>
        {children}
      </View>
    </ThemeContext.Provider>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
});
