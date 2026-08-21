import { create } from 'zustand';

// Type-only import: erased at compile time, so the store <-> provider pair
// never forms a runtime require cycle.
import type { ThemeMode } from '@/lib/theme/theme-provider';

export interface PreferencesState {
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
}

/**
 * The single Zustand store for Phase 1 — user-facing UI preferences only.
 *
 * No persistence middleware yet: `persist` needs a storage adapter and none is
 * installed. Rehydrating the saved theme arrives with the storage layer in a
 * later phase; until then the app opens in 'system'.
 */
export const usePreferencesStore = create<PreferencesState>()((set) => ({
  themeMode: 'system',
  setThemeMode: (mode) => set({ themeMode: mode }),
}));

/**
 * Narrow selectors. Subscribing to the smallest slice keeps a component out of
 * every unrelated preference update — and `setThemeMode` is a stable reference
 * for the store's lifetime, so reading it never causes a re-render at all.
 */
export function useThemeMode(): ThemeMode {
  return usePreferencesStore((state) => state.themeMode);
}

export function useSetThemeMode(): (mode: ThemeMode) => void {
  return usePreferencesStore((state) => state.setThemeMode);
}
