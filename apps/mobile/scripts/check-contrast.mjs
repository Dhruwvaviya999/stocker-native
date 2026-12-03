#!/usr/bin/env node
/**
 * WCAG 2.1 contrast guard for the design tokens.
 *
 * Token values are read out of `global.css` rather than duplicated here, so the
 * check can never drift from what the app actually renders. The two values that
 * are not tokens are read from their source for the same reason: the opacity of
 * the destructive button's pressed tint (iOS and web) from
 * `components/ui/button.tsx`, and the Android ripple's state-layer alpha from
 * `components/ui/pressable.tsx`. Run with:
 *   pnpm --filter @stocker/mobile check:contrast
 *
 * Exits 1 on any failing pair. It reports what it measures — if a pair is below
 * threshold the fix belongs in the palette, not in this file.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const CSS_PATH = join(SCRIPT_DIR, '..', 'global.css');
const BUTTON_PATH = join(SCRIPT_DIR, '..', 'components', 'ui', 'button.tsx');
const PRESSABLE_PATH = join(SCRIPT_DIR, '..', 'components', 'ui', 'pressable.tsx');

/** WCAG 2.1 AA, normal-size text (1.4.3). */
const AA_TEXT = 4.5;
/** WCAG 2.1 AA, non-text UI boundaries (1.4.11). */
const AA_NON_TEXT = 3.0;

// ---------------------------------------------------------------- CSS parsing

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Pulls the declarations of one top-level rule out of the stylesheet.
 *
 * The selector must start immediately after `{`, `}`, `;` or the start of the
 * file, which is what keeps the `:root` lookup from matching inside
 * `.dark:root`.
 */
function extractBlock(css, selector) {
  const pattern = new RegExp(`(?:^|[{};])\\s*${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`);
  const match = pattern.exec(css);

  if (match === null) {
    throw new Error(`No \`${selector}\` block found in ${CSS_PATH}`);
  }

  return match[1];
}

/** `--color-foo: 12 34 56;` -> `{ foo: [12, 34, 56] }` */
function parseTokens(block) {
  const tokens = {};
  const declaration = /--color-([a-z0-9-]+)\s*:\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})\s*;/g;

  let match = declaration.exec(block);
  while (match !== null) {
    tokens[match[1]] = [Number(match[2]), Number(match[3]), Number(match[4])];
    match = declaration.exec(block);
  }

  return tokens;
}

function readThemes() {
  // Strip comments first so a `{` or a token-shaped example inside prose cannot
  // confuse the block matcher.
  const css = readFileSync(CSS_PATH, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  const light = parseTokens(extractBlock(css, ':root'));
  const darkOverrides = parseTokens(extractBlock(css, '.dark:root'));

  if (Object.keys(light).length === 0) {
    throw new Error(`No \`--color-*\` tokens found in the \`:root\` block of ${CSS_PATH}`);
  }

  // `.dark:root` only overrides; anything it omits still cascades from `:root`.
  return { light, dark: { ...light, ...darkOverrides } };
}

/**
 * The opacity of a button's pressed tint, `active:bg-<token>/<opacity>`.
 *
 * Tailwind's modifier syntax: `/15` is 15% from the opacity scale; `/[0.12]`
 * and `/[12%]` are arbitrary values.
 */
function readPressedAlpha(token) {
  // Comments out first, so prose quoting an old value is never read as the class.
  const source = readFileSync(BUTTON_PATH, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const pattern = new RegExp(`active:bg-${escapeRegExp(token)}/(\\d+|\\[[^\\]\\s]+\\])`);
  const match = pattern.exec(source);

  if (match === null) {
    throw new Error(`No \`active:bg-${token}/<opacity>\` class found in ${BUTTON_PATH}`);
  }

  const modifier = match[1];
  const alpha = !modifier.startsWith('[')
    ? Number(modifier) / 100
    : modifier.endsWith('%]')
      ? Number(modifier.slice(1, -2)) / 100
      : Number(modifier.slice(1, -1));

  if (!Number.isFinite(alpha) || alpha < 0 || alpha > 1) {
    throw new Error(`Unreadable opacity \`/${modifier}\` on \`active:bg-${token}\` in button.tsx`);
  }

  return alpha;
}

/**
 * The Android ripple's state layer, `STATE_LAYER_ALPHA = '<hex byte>'` in
 * pressable.tsx: `'1A'` is 26/255, about 10%.
 */
function readRippleAlpha() {
  const source = readFileSync(PRESSABLE_PATH, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  const match = /STATE_LAYER_ALPHA\s*=\s*'([0-9a-f]{2})'/i.exec(source);

  if (match === null) {
    throw new Error(`No \`STATE_LAYER_ALPHA = '<hex byte>'\` found in ${PRESSABLE_PATH}`);
  }

  return Number.parseInt(match[1], 16) / 255;
}

// ------------------------------------------------------------- contrast maths

/** WCAG 2.1 relative luminance, sRGB. */
function relativeLuminance([r, g, b]) {
  const linear = [r, g, b].map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });

  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(a, b) {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);

  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * `fg` painted at `alpha` over the opaque `bg`, as the screen composites it:
 * per sRGB channel, rounded to the 8 bits a pixel actually holds.
 */
function composite(fg, bg, alpha) {
  return fg.map((channel, index) => Math.round(alpha * channel + (1 - alpha) * bg[index]));
}

// ------------------------------------------------------------------- the plan

const BACKDROPS = ['background', 'surface', 'surface-secondary'];
const TEXT_TOKENS = ['foreground', 'muted', 'subtle'];
const ACCENTS = ['primary', 'info', 'success', 'warning', 'destructive'];

function buildChecks({ destructivePressedAlpha, rippleAlpha }) {
  const checks = [];

  for (const bg of BACKDROPS) {
    for (const fg of TEXT_TOKENS) {
      checks.push({ group: 'Body text on surfaces', fg, bg, min: AA_TEXT });
    }
  }

  for (const accent of ACCENTS) {
    checks.push({ group: 'Accent text on surface', fg: accent, bg: 'surface', min: AA_TEXT });
  }

  for (const accent of ACCENTS) {
    checks.push({
      group: 'Label on solid fill',
      fg: `${accent}-foreground`,
      bg: accent,
      min: AA_TEXT,
    });
  }

  for (const accent of ACCENTS) {
    checks.push({
      group: 'Accent text on subtle fill',
      fg: accent,
      bg: `${accent}-subtle`,
      min: AA_TEXT,
    });
  }

  // The label on the tonal primary fill a control presses (the FAB, selected
  // chips and segments): M3's on-primary-container ink, not `primary`.
  checks.push({
    group: 'Label on tonal fill',
    fg: 'primary-subtle-foreground',
    bg: 'primary-subtle',
    min: AA_TEXT,
  });

  // The destructive button, pressed: its red label over a translucent red that
  // is only as dark as whatever sits behind the button, so both backdrops a
  // button sits on are checked.
  for (const over of ['surface', 'background']) {
    checks.push({
      group: 'Label on pressed tint (alpha-blended)',
      fg: 'destructive',
      bg: 'destructive',
      alpha: destructivePressedAlpha,
      over,
      min: AA_TEXT,
    });
  }

  // Pressed on Android: the ripple is drawn in the label's own colour over the
  // control's fill, so it eats into the label's contrast. One pair per fill a
  // pressable control has: the destructive button's tint, the solid primary
  // button, and the tonal primary fill. That last one is why the tonal fill's
  // label is `primary-subtle-foreground`: `primary` there dipped to 4.38:1
  // (light) and 4.44:1 (dark) under the ripple.
  for (const [label, fill] of [
    ['destructive', 'destructive-subtle'],
    ['primary-foreground', 'primary'],
    ['primary-subtle-foreground', 'primary-subtle'],
  ]) {
    checks.push({
      group: 'Label under its Android ripple (alpha-blended)',
      fg: label,
      bg: label,
      alpha: rippleAlpha,
      over: fill,
      min: AA_TEXT,
    });
  }

  // The snackbar: its text on the inverse surface, at rest and under the
  // ripple a tap paints in that same ink.
  checks.push({
    group: 'Text on the inverse surface',
    fg: 'inverse-foreground',
    bg: 'inverse-surface',
    min: AA_TEXT,
  });
  checks.push({
    group: 'Label under its Android ripple (alpha-blended)',
    fg: 'inverse-foreground',
    bg: 'inverse-foreground',
    alpha: rippleAlpha,
    over: 'inverse-surface',
    min: AA_TEXT,
  });

  checks.push({
    group: 'Control boundary (WCAG 1.4.11)',
    fg: 'border-strong',
    bg: 'surface',
    min: AA_NON_TEXT,
  });

  return checks;
}

// -------------------------------------------------------------------- reports

const useColor = process.stdout.isTTY === true && process.env.NO_COLOR === undefined;
const paint = (code, text) => (useColor ? `\x1b[${code}m${text}\x1b[0m` : text);
const dim = (text) => paint('2', text);
const bold = (text) => paint('1', text);

/** Round down so the printed number never flatters a borderline pair. */
function formatRatio(ratio) {
  return (Math.floor(ratio * 100) / 100).toFixed(2);
}

/** "muted on surface", or "destructive on destructive/15 over surface" for a blend. */
function pairLabel(check) {
  if (check.over === undefined) return `${check.fg} on ${check.bg}`;
  return `${check.fg} on ${check.bg}/${Number((check.alpha * 100).toFixed(2))} over ${check.over}`;
}

function evaluate(theme, tokens, checks) {
  return checks.map((check) => {
    const fg = tokens[check.fg];
    const bg = tokens[check.bg];
    // Null when the pair is not blended; undefined when its backdrop token is missing.
    const over = check.over === undefined ? null : tokens[check.over];

    if (fg === undefined || bg === undefined || over === undefined) {
      const missing = fg === undefined ? check.fg : bg === undefined ? check.bg : check.over;
      return { ...check, theme, ratio: null, passed: false, error: `--color-${missing} is not defined` };
    }

    const ratio = contrastRatio(fg, over === null ? bg : composite(bg, over, check.alpha));
    return { ...check, theme, ratio, passed: ratio >= check.min, error: null };
  });
}

function printTheme(theme, results) {
  console.log(bold(`\n${theme.toUpperCase()}`));

  const pairWidth = Math.max(...results.map((r) => pairLabel(r).length));
  let currentGroup = null;

  for (const result of results) {
    if (result.group !== currentGroup) {
      currentGroup = result.group;
      console.log(dim(`  ${currentGroup}`));
    }

    const status = result.passed ? paint('32', 'PASS') : paint('31', 'FAIL');
    const pair = pairLabel(result).padEnd(pairWidth);
    const measured =
      result.ratio === null ? '  n/a' : `${formatRatio(result.ratio)}:1`.padStart(7);
    const detail = result.error === null ? dim(`min ${result.min.toFixed(1)}`) : paint('31', result.error);

    console.log(`    ${status}  ${pair}  ${measured}  ${detail}`);
  }
}

function main() {
  const themes = readThemes();
  const checks = buildChecks({
    destructivePressedAlpha: readPressedAlpha('destructive'),
    rippleAlpha: readRippleAlpha(),
  });

  console.log(bold(`Contrast audit — ${relative(process.cwd(), CSS_PATH) || CSS_PATH}`));

  const failures = [];

  for (const theme of ['light', 'dark']) {
    const results = evaluate(theme, themes[theme], checks);
    printTheme(theme, results);
    failures.push(...results.filter((result) => !result.passed));
  }

  const total = checks.length * 2;

  if (failures.length > 0) {
    // Codes are combined rather than nested: a nested reset would end the
    // colour early.
    console.log(paint('1;31', `\n${failures.length} of ${total} pairs fail WCAG 2.1 AA:`));
    for (const failure of failures) {
      const measured = failure.ratio === null ? failure.error : `${formatRatio(failure.ratio)}:1 < ${failure.min.toFixed(1)}`;
      console.log(`  ${failure.theme}: ${pairLabel(failure)} — ${measured}`);
    }
    console.log(
      dim(
        '\nFix the palette in global.css (and mirror it in constants/colors.ts), or for a ' +
          'pressed tint, its opacity in components/ui/button.tsx, or for a ripple, ' +
          'STATE_LAYER_ALPHA in components/ui/pressable.tsx.',
      ),
    );
    process.exit(1);
  }

  console.log(paint('1;32', `\nAll ${total} pairs meet WCAG 2.1 AA.`));
}

try {
  main();
} catch (error) {
  console.error(paint('31', `Contrast audit could not run: ${error.message}`));
  process.exit(1);
}
