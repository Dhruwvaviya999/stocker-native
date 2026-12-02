import { createContext, useContext, type ReactNode } from 'react';

import type { ColorToken } from '@/constants/colors';

/** The fill a subtree sits on. What an outlined field paints its label notch in. */
export type SurfaceToken = Extract<ColorToken, 'background' | 'surface' | 'surfaceSecondary'>;

const SurfaceContext = createContext<SurfaceToken>('background');

export interface SurfaceProviderProps {
  value: SurfaceToken;
  children: ReactNode;
}

/**
 * Tells the controls inside what they are sitting on.
 *
 * A screen sits on `background`. `Card`, `Modal` and `BottomSheet` provide
 * `surface` (a flat card `surfaceSecondary`), so an outlined text field's
 * floating label can cut its notch in the colour behind the field without every
 * form having to say where it lives.
 */
export function SurfaceProvider({ value, children }: SurfaceProviderProps) {
  return <SurfaceContext.Provider value={value}>{children}</SurfaceContext.Provider>;
}

/** The fill behind the current subtree; `background` outside any provider. */
export function useSurface(): SurfaceToken {
  return useContext(SurfaceContext);
}
