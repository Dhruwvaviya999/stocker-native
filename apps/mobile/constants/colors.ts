/**
 * Raw colour values for the two themes.
 *
 * Styling is done with NativeWind semantic classes (`bg-surface`, `text-muted`,
 * ...) which read the CSS variables declared in `global.css`. This file is the
 * TypeScript mirror of those variables, and exists only for the APIs that
 * cannot accept a className — native props such as `ActivityIndicator.color`,
 * `StatusBar`, React Navigation themes and `selectionColor`.
 *
 * Keep this file and `global.css` in sync. `scripts/check-contrast.mjs`
 * verifies every meaningful pair against WCAG 2.1 AA.
 */

export type ColorToken =
  | 'background'
  | 'surface'
  | 'surfaceSecondary'
  | 'foreground'
  | 'muted'
  | 'subtle'
  | 'border'
  | 'borderStrong'
  | 'scrim'
  | 'primary'
  | 'primaryForeground'
  | 'primarySubtle'
  | 'primaryPressed'
  | 'info'
  | 'infoForeground'
  | 'infoSubtle'
  | 'success'
  | 'successForeground'
  | 'successSubtle'
  | 'warning'
  | 'warningForeground'
  | 'warningSubtle'
  | 'destructive'
  | 'destructiveForeground'
  | 'destructiveSubtle'
  | 'destructivePressed';

export type ColorPalette = Record<ColorToken, string>;

export const lightColors: ColorPalette = {
  background: '#F7F8FA',
  surface: '#FFFFFF',
  surfaceSecondary: '#F1F3F6',

  foreground: '#14181F',
  muted: '#5C6672',
  subtle: '#646D7B',

  border: '#E4E7EC',
  borderStrong: '#8A93A1',

  // Overlay scrim — dark in both themes, always used with an opacity modifier.
  scrim: '#0C0F14',

  primary: '#C81E3A',
  primaryForeground: '#FFFFFF',
  primarySubtle: '#FDECEE',
  primaryPressed: '#A3172F',

  info: '#3A4FCB',
  infoForeground: '#FFFFFF',
  infoSubtle: '#EEF1FE',

  success: '#127A45',
  successForeground: '#FFFFFF',
  successSubtle: '#E8F6EE',

  warning: '#9A5B06',
  warningForeground: '#FFFFFF',
  warningSubtle: '#FDF3E4',

  destructive: '#C2321F',
  destructiveForeground: '#FFFFFF',
  destructiveSubtle: '#FDEDEA',
  destructivePressed: '#9E2819',
};

export const darkColors: ColorPalette = {
  background: '#0C0F14',
  surface: '#14181F',
  surfaceSecondary: '#1C222B',

  foreground: '#F2F4F7',
  muted: '#9BA5B4',
  subtle: '#838D9B',

  border: '#262D38',
  borderStrong: '#5A6575',

  scrim: '#000000',

  primary: '#FF5A6B',
  primaryForeground: '#0C0F14',
  primarySubtle: '#301218',
  primaryPressed: '#FF8290',

  info: '#7B8AF0',
  infoForeground: '#0C0F14',
  infoSubtle: '#1A2036',

  success: '#3DBB74',
  successForeground: '#08130D',
  successSubtle: '#12251A',

  warning: '#E0A03A',
  warningForeground: '#180F02',
  warningSubtle: '#2A1F0C',

  destructive: '#F07360',
  destructiveForeground: '#1A0906',
  destructiveSubtle: '#2C1512',
  destructivePressed: '#F59182',
};

export const palettes = {
  light: lightColors,
  dark: darkColors,
} as const;
