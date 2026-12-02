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
  | 'inverseSurface'
  | 'inverseForeground'
  | 'primary'
  | 'primaryForeground'
  | 'primarySubtle'
  | 'primarySubtleForeground'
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
  background: '#FAF5F8',
  surface: '#FFFFFF',
  surfaceSecondary: '#F1ECF0',

  foreground: '#1C1B1E',
  muted: '#48464C',
  subtle: '#656269',

  border: '#E6E0E9',
  borderStrong: '#79767D',

  // Overlay scrim — dark in both themes, always used with an opacity modifier.
  scrim: '#141315',

  // Inverse surface — the snackbar: dark here, light in the dark theme.
  inverseSurface: '#322F35',
  inverseForeground: '#F5EFF7',

  primary: '#6B47BB',
  primaryForeground: '#FFFFFF',
  primarySubtle: '#E9DDFF',
  primarySubtleForeground: '#23005B',
  primaryPressed: '#7A59C2',

  info: '#00639A',
  infoForeground: '#FFFFFF',
  infoSubtle: '#DDEDFF',

  success: '#1A6C31',
  successForeground: '#FFFFFF',
  successSubtle: '#D4F3D2',

  warning: '#865300',
  warningForeground: '#FFFFFF',
  warningSubtle: '#FFE7CF',

  destructive: '#BA1A1A',
  destructiveForeground: '#FFFFFF',
  destructiveSubtle: '#FFE5E2',
  destructivePressed: '#C13131',
};

export const darkColors: ColorPalette = {
  background: '#141315',
  surface: '#201F22',
  surfaceSecondary: '#2B292C',

  foreground: '#E6E1E4',
  muted: '#CAC5CC',
  subtle: '#AEA9B1',

  border: '#48464C',
  borderStrong: '#938F96',

  scrim: '#000000',

  inverseSurface: '#E6E1E4',
  inverseForeground: '#322F35',

  primary: '#D0BCFF',
  primaryForeground: '#3B098B',
  primarySubtle: '#4D3F6F',
  primarySubtleForeground: '#E9DDFF',
  primaryPressed: '#C1AAF3',

  info: '#96CCFF',
  infoForeground: '#003353',
  infoSubtle: '#243B50',

  success: '#88D990',
  successForeground: '#003913',
  successSubtle: '#263F28',

  warning: '#FFB960',
  warningForeground: '#472A00',
  warningSubtle: '#4D3413',

  destructive: '#FFB4AB',
  destructiveForeground: '#690005',
  destructiveSubtle: '#552F2B',
  destructivePressed: '#F0A29A',
};

export const palettes = {
  light: lightColors,
  dark: darkColors,
} as const;
