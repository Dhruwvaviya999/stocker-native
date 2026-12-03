import { darkColors, lightColors, type ColorPalette } from '@/constants/colors';

import { buildDynamicPalette, contrastRatio, toCssVars } from './dynamic-palette';

/**
 * The same pairs `scripts/check-contrast.mjs` audits for the static palette,
 * run over the whole hue wheel: a wallpaper can be any colour, and none of them
 * may produce a palette the static one would have failed on.
 */
const AA_TEXT = 4.5;
const AA_NON_TEXT = 3;

const SEEDS: string[] = [];
for (let hue = 0; hue < 360; hue += 15) {
  for (const [s, l] of [
    [1, 0.5],
    [0.6, 0.4],
    [0.25, 0.6],
    [0.05, 0.5],
  ] as const) {
    SEEDS.push(hslToHex(hue, s, l));
  }
}
// Real Android accents: Pixel default blue, a grey wallpaper, a hot pink one.
SEEDS.push('#0B57D0', '#5F6368', '#D81B60');

function hslToHex(h: number, s: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return `#${[f(0), f(8), f(4)]
    .map((v) => Math.round(v * 255).toString(16).padStart(2, '0'))
    .join('')}`.toUpperCase();
}

function expectAudited(colors: ColorPalette): void {
  for (const bg of [colors.background, colors.surface, colors.surfaceSecondary]) {
    for (const fg of [colors.foreground, colors.muted, colors.subtle]) {
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(AA_TEXT);
    }
  }
  expect(contrastRatio(colors.primary, colors.surface)).toBeGreaterThanOrEqual(AA_TEXT);
  expect(contrastRatio(colors.primaryForeground, colors.primary)).toBeGreaterThanOrEqual(AA_TEXT);
  expect(contrastRatio(colors.primary, colors.primarySubtle)).toBeGreaterThanOrEqual(AA_TEXT);
  expect(contrastRatio(colors.primarySubtleForeground, colors.primarySubtle)).toBeGreaterThanOrEqual(
    AA_TEXT,
  );
  expect(contrastRatio(colors.inverseForeground, colors.inverseSurface)).toBeGreaterThanOrEqual(
    AA_TEXT,
  );
  expect(contrastRatio(colors.borderStrong, colors.surface)).toBeGreaterThanOrEqual(AA_NON_TEXT);
}

describe('buildDynamicPalette', () => {
  it.each(['light', 'dark'] as const)('meets WCAG AA on every seed in %s', (scheme) => {
    for (const seed of SEEDS) {
      expectAudited(buildDynamicPalette(seed, scheme).colors);
    }
  });

  it('keeps the status colours exactly as the static palette has them', () => {
    const light = buildDynamicPalette('#D81B60', 'light').colors;
    const dark = buildDynamicPalette('#D81B60', 'dark').colors;
    for (const token of [
      'info',
      'infoForeground',
      'infoSubtle',
      'success',
      'successForeground',
      'successSubtle',
      'warning',
      'warningForeground',
      'warningSubtle',
      'destructive',
      'destructiveForeground',
      'destructiveSubtle',
      'destructivePressed',
    ] as const) {
      expect(light[token]).toBe(lightColors[token]);
      expect(dark[token]).toBe(darkColors[token]);
    }
  });

  it('takes its hue from the seed', () => {
    // A blue seed gives a primary whose blue channel leads; a red one, red.
    const blue = buildDynamicPalette('#0B57D0', 'light').colors.primary;
    const red = buildDynamicPalette('#C62828', 'light').colors.primary;
    const lead = (hex: string) =>
      [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).indexOf(
        Math.max(...[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16))),
      );
    expect(lead(blue)).toBe(2);
    expect(lead(red)).toBe(0);
  });

  it('never returns a grey accent, even from a grey wallpaper', () => {
    const { primary } = buildDynamicPalette('#5F6368', 'light').colors;
    const channels = [1, 3, 5].map((i) => Number.parseInt(primary.slice(i, i + 2), 16));
    expect(Math.max(...channels) - Math.min(...channels)).toBeGreaterThan(20);
  });
});

describe('toCssVars', () => {
  it('writes every token as the channel triplet global.css uses', () => {
    const vars = toCssVars(lightColors);
    expect(vars['--color-primary']).toBe('27 27 27');
    expect(vars['--color-surface-secondary']).toBe('238 238 238');
    expect(vars['--color-primary-subtle-foreground']).toBe('27 27 27');
    expect(Object.keys(vars)).toHaveLength(Object.keys(lightColors).length);
  });
});
