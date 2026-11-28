#!/usr/bin/env node
/**
 * WCAG 2.1 contrast guard for the design tokens.
 *
 * Token values are read out of `global.css` rather than duplicated here, so the
 * check can never drift from what the app actually renders. Run with:
 *   npm run check:contrast
 *
 * Exits 1 on any failing pair. It reports what it measures — if a pair is below
 * threshold the fix belongs in the palette, not in this file.
 */

import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const CSS_PATH = join(SCRIPT_DIR, '..', 'global.css');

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

// ------------------------------------------------------------------- the plan

const BACKDROPS = ['background', 'surface', 'surface-secondary'];
const TEXT_TOKENS = ['foreground', 'muted', 'subtle'];
const ACCENTS = ['primary', 'info', 'success', 'warning', 'destructive'];

function buildChecks() {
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

function evaluate(theme, tokens, checks) {
  return checks.map((check) => {
    const fg = tokens[check.fg];
    const bg = tokens[check.bg];

    if (fg === undefined || bg === undefined) {
      const missing = fg === undefined ? check.fg : check.bg;
      return { ...check, theme, ratio: null, passed: false, error: `--color-${missing} is not defined` };
    }

    const ratio = contrastRatio(fg, bg);
    return { ...check, theme, ratio, passed: ratio >= check.min, error: null };
  });
}

function printTheme(theme, results) {
  console.log(bold(`\n${theme.toUpperCase()}`));

  const pairWidth = Math.max(...results.map((r) => `${r.fg} on ${r.bg}`.length));
  let currentGroup = null;

  for (const result of results) {
    if (result.group !== currentGroup) {
      currentGroup = result.group;
      console.log(dim(`  ${currentGroup}`));
    }

    const status = result.passed ? paint('32', 'PASS') : paint('31', 'FAIL');
    const pair = `${result.fg} on ${result.bg}`.padEnd(pairWidth);
    const measured =
      result.ratio === null ? '  n/a' : `${formatRatio(result.ratio)}:1`.padStart(7);
    const detail = result.error === null ? dim(`min ${result.min.toFixed(1)}`) : paint('31', result.error);

    console.log(`    ${status}  ${pair}  ${measured}  ${detail}`);
  }
}

function main() {
  const themes = readThemes();
  const checks = buildChecks();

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
      console.log(`  ${failure.theme}: ${failure.fg} on ${failure.bg} — ${measured}`);
    }
    console.log(dim('\nFix the palette in global.css (and mirror it in constants/colors.ts).'));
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
