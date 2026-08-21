import { StatusBar } from 'expo-status-bar';
import { colorScheme as nativewindColorScheme } from 'nativewind';
import { createContext, useEffect, type ReactElement, type ReactNode } from 'react';
import { Platform, useColorScheme as useSystemColorScheme } from 'react-native';

import { useSetThemeMode, useThemeMode } from '@/store/preferences-store';

/** What the user chose. 'system' follows the OS. */
export type ThemeMode = 'light' | 'dark' | 'system';

/** What is actually rendering — 'system' is always resolved away. */
export type ColorScheme = 'light' | 'dark';

export interface ThemeContextValue {
  mode: ThemeMode;
  scheme: ColorScheme;
  setMode: (mode: ThemeMode) => void;
}

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export interface ThemeProviderProps {
  children: ReactNode;
}

export function ThemeProvider({ children }: ThemeProviderProps): ReactElement {
  const mode = useThemeMode();
  const setMode = useSetThemeMode();
  const systemScheme = useSystemColorScheme();

  // `useColorScheme()` can return null before Appearance has a value; treat
  // anything that is not explicitly 'dark' as light.
  const scheme: ColorScheme =
    mode === 'system' ? (systemScheme === 'dark' ? 'dark' : 'light') : mode;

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

  const value: ThemeContextValue = { mode, scheme, setMode };

  return (
    <ThemeContext.Provider value={value}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      {children}
    </ThemeContext.Provider>
  );
}
