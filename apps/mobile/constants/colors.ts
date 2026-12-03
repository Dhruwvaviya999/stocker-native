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
  background: '#F6F6F6',
  surface: '#FFFFFF',
  surfaceSecondary: '#EEEEEE',

  foreground: '#1B1B1B',
  muted: '#474747',
  subtle: '#636363',

  border: '#E2E2E2',
  borderStrong: '#777777',

  // Overlay scrim — dark in both themes, always used with an opacity modifier.
  scrim: '#131313',

  // Inverse surface — the snackbar: dark here, light in the dark theme.
  inverseSurface: '#303030',
  inverseForeground: '#F1F1F1',

  primary: '#1B1B1B',
  primaryForeground: '#FFFFFF',
  primarySubtle: '#D4D4D4',
  primarySubtleForeground: '#1B1B1B',
  primaryPressed: '#323232',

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
  background: '#131313',
  surface: '#1F1F1F',
  surfaceSecondary: '#2A2A2A',

  foreground: '#E2E2E2',
  muted: '#C6C6C6',
  subtle: '#ABABAB',

  border: '#474747',
  borderStrong: '#919191',

  scrim: '#000000',

  inverseSurface: '#E2E2E2',
  inverseForeground: '#303030',

  primary: '#E2E2E2',
  primaryForeground: '#1B1B1B',
  primarySubtle: '#474747',
  primarySubtleForeground: '#E2E2E2',
  primaryPressed: '#CECECE',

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
