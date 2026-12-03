import { Hct, TonalPalette, argbFromHex, hexFromArgb } from '@material/material-color-utilities';

import { darkColors, lightColors, type ColorPalette, type ColorToken } from '@/constants/colors';

import type { ColorScheme } from './theme-provider';

/**
 * The "Phone theme" palette: the app's own token recipe, re-run on the colour
 * Android derived from the wallpaper.
 *
 * Only the accent and the neutrals move. The status colours (`info`, `success`,
 * `warning`, `destructive`) are copied from the static palette untouched: they
 * carry meaning, and a wallpaper must never be able to turn "out of stock" blue.
 *
 * Every value is a Material 3 tone, exactly as in `global.css`, so the WCAG
 * pairs that `scripts/check-contrast.mjs` audits hold here by construction: a
 * tone is a CIE L*, and contrast between two tones does not depend on the hue.
 * The one pair that can drift with chroma — `primary` on its tonal fill — is
 * checked at the end and the fill stepped away until it passes.
 */

/** Below this the wallpaper gave us no colour to speak of; the accent would read as grey. */
const MIN_CHROMA = 16;
/** Android's own tonal-spot scheme stops around here; above it dark-mode accents go neon. */
const MAX_CHROMA = 40;
/** The `-subtle` fills are calmer than the accent, as in the static palette. */
const SUBTLE_CHROMA = 24;
const NEUTRAL_CHROMA = 4;
/** WCAG 2.1 AA for normal text. */
const AA_TEXT = 4.5;

export interface DynamicPalette {
  colors: ColorPalette;
  /** The same values as NativeWind variables: `{ '--color-primary': '27 27 27', ... }`. */
  cssVars: Record<string, string>;
}

function channels(hex: string): [number, number, number] {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff];
}

function toHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('')}`.toUpperCase();
}

/** `ink` painted at `amount` over `fill`: the M3 pressed state layer. */
function mix(fill: string, ink: string, amount: number): string {
  const f = channels(fill);
  const i = channels(ink);
  return toHex([0, 1, 2].map((n) => Math.round(f[n]! * (1 - amount) + i[n]! * amount)) as [number, number, number]);
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG 2.1 contrast ratio, same maths as `scripts/check-contrast.mjs`. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const CSS_VAR_NAME: Record<ColorToken, string> = {
  background: 'background',
  surface: 'surface',
  surfaceSecondary: 'surface-secondary',
  foreground: 'foreground',
  muted: 'muted',
  subtle: 'subtle',
  border: 'border',
  borderStrong: 'border-strong',
  scrim: 'scrim',
  inverseSurface: 'inverse-surface',
  inverseForeground: 'inverse-foreground',
  primary: 'primary',
  primaryForeground: 'primary-foreground',
  primarySubtle: 'primary-subtle',
  primarySubtleForeground: 'primary-subtle-foreground',
  primaryPressed: 'primary-pressed',
  info: 'info',
  infoForeground: 'info-foreground',
  infoSubtle: 'info-subtle',
  success: 'success',
  successForeground: 'success-foreground',
  successSubtle: 'success-subtle',
  warning: 'warning',
  warningForeground: 'warning-foreground',
  warningSubtle: 'warning-subtle',
  destructive: 'destructive',
  destructiveForeground: 'destructive-foreground',
  destructiveSubtle: 'destructive-subtle',
  destructivePressed: 'destructive-pressed',
};

/** `global.css` stores channels, not hex (`--color-primary: 27 27 27`), so Tailwind can apply `/opacity`. */
export function toCssVars(colors: ColorPalette): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const token of Object.keys(CSS_VAR_NAME) as ColorToken[]) {
    vars[`--color-${CSS_VAR_NAME[token]}`] = channels(colors[token]).join(' ');
  }
  return vars;
}

export function buildDynamicPalette(seed: string, scheme: ColorScheme): DynamicPalette {
  const hct = Hct.fromInt(argbFromHex(seed));
  const chroma = Math.min(Math.max(hct.chroma, MIN_CHROMA), MAX_CHROMA);
  const accent = TonalPalette.fromHueAndChroma(hct.hue, chroma);
  const soft = TonalPalette.fromHueAndChroma(hct.hue, Math.min(chroma, SUBTLE_CHROMA));
  const neutral = TonalPalette.fromHueAndChroma(hct.hue, NEUTRAL_CHROMA);
  const tone = (palette: TonalPalette, value: number): string =>
    hexFromArgb(palette.tone(value)).toUpperCase();

  let colors: ColorPalette;
  let subtleTone: number;

  if (scheme === 'light') {
    subtleTone = 90;
    colors = {
      ...lightColors,
      background: tone(neutral, 97),
      surface: '#FFFFFF',
      surfaceSecondary: tone(neutral, 94),
      foreground: tone(neutral, 10),
      muted: tone(neutral, 30),
      subtle: tone(neutral, 42),
      border: tone(neutral, 90),
      borderStrong: tone(neutral, 50),
      scrim: tone(neutral, 6),
      inverseSurface: tone(neutral, 20),
      inverseForeground: tone(neutral, 95),
      primary: tone(accent, 40),
      primaryForeground: '#FFFFFF',
      primarySubtle: tone(soft, subtleTone),
      primarySubtleForeground: tone(accent, 10),
      primaryPressed: mix(tone(accent, 40), '#FFFFFF', 0.1),
    };
    // A lighter fill is the only way up; tone 100 is white.
    while (contrastRatio(colors.primary, colors.primarySubtle) < AA_TEXT && subtleTone < 98) {
      subtleTone += 2;
      colors.primarySubtle = tone(soft, subtleTone);
    }
  } else {
    subtleTone = 30;
    colors = {
      ...darkColors,
      background: tone(neutral, 6),
      surface: tone(neutral, 12),
      surfaceSecondary: tone(neutral, 17),
      foreground: tone(neutral, 90),
      muted: tone(neutral, 80),
      subtle: tone(neutral, 70),
      border: tone(neutral, 30),
      borderStrong: tone(neutral, 60),
      scrim: '#000000',
      inverseSurface: tone(neutral, 90),
      inverseForeground: tone(neutral, 20),
      primary: tone(accent, 80),
      primaryForeground: tone(accent, 20),
      primarySubtle: tone(soft, subtleTone),
      primarySubtleForeground: tone(soft, 90),
      primaryPressed: mix(tone(accent, 80), tone(accent, 20), 0.1),
    };
    while (contrastRatio(colors.primary, colors.primarySubtle) < AA_TEXT && subtleTone > 10) {
      subtleTone -= 2;
      colors.primarySubtle = tone(soft, subtleTone);
    }
  }

  return { colors, cssVars: toCssVars(colors) };
}
