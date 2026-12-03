import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

// Type-only import: erased at compile time, so the store <-> provider pair
// never forms a runtime require cycle.
import type { Palette, ThemeMode } from '@/lib/theme/theme-provider';

export interface PreferencesState {
  themeMode: ThemeMode;
  palette: Palette;
  setThemeMode: (mode: ThemeMode) => void;
  setPalette: (palette: Palette) => void;
}

/** AsyncStorage key, beside the query cache's `stocker.query-cache.*`. */
export const PREFERENCES_STORAGE_KEY = 'stocker.preferences';

/**
 * The single Zustand store for user-facing UI preferences.
 *
 * Persisted to AsyncStorage so a theme choice survives a relaunch. Hydration is
 * explicit (`skipHydration`): the root layout calls
 * `usePreferencesStore.persist.rehydrate()` once on mount, so a test that
 * renders the providers never starts a storage read it did not ask for. Until
 * that read lands the app renders the defaults — system scheme, monochrome.
 */
export const usePreferencesStore = create<PreferencesState>()(
  persist(
    (set) => ({
      themeMode: 'system',
      palette: 'monochrome',
      setThemeMode: (mode) => set({ themeMode: mode }),
      setPalette: (palette) => set({ palette }),
    }),
    {
      name: PREFERENCES_STORAGE_KEY,
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({ themeMode: state.themeMode, palette: state.palette }),
      skipHydration: true,
    },
  ),
);

/**
 * Narrow selectors. Subscribing to the smallest slice keeps a component out of
 * every unrelated preference update — and the setters are stable references
 * for the store's lifetime, so reading one never causes a re-render at all.
 */
export function useThemeMode(): ThemeMode {
  return usePreferencesStore((state) => state.themeMode);
}

export function useSetThemeMode(): (mode: ThemeMode) => void {
  return usePreferencesStore((state) => state.setThemeMode);
}

export function usePalette(): Palette {
  return usePreferencesStore((state) => state.palette);
}

export function useSetPalette(): (palette: Palette) => void {
  return usePreferencesStore((state) => state.setPalette);
}
