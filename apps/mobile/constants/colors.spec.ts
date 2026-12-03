/**
 * constants/colors.ts must equal global.css, token for token.
 *
 * The theme provider sets the monochrome palette's CSS variables at runtime
 * from colors.ts, so that is what the app paints. scripts/check-contrast.mjs
 * audits global.css. If the two drifted, the audit would pass on colours the
 * app no longer shows.
 */
import { toCssVars } from '@/lib/theme/dynamic-palette';

import { darkColors, lightColors } from './colors';

// Node's fs and path, typed locally as in pressable-guard.spec.ts: the app's
// tsconfig leaves @types/node out on purpose.
declare const __dirname: string;
const { readFileSync } = jest.requireActual<{
  readFileSync(path: string, encoding: 'utf8'): string;
}>('fs');
const { join } = jest.requireActual<{ join(...parts: string[]): string }>('path');

const css = readFileSync(join(__dirname, '..', 'global.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

/** `:root` must start a rule on its own, or it would match inside `.dark:root`. */
const LIGHT_BLOCK = /(?:^|[{};])\s*:root\s*\{([^}]*)\}/;
const DARK_BLOCK = /\.dark:root\s*\{([^}]*)\}/;

/** The declarations of the rule `pattern` finds. */
function block(pattern: RegExp): string {
  const declarations = pattern.exec(css)?.[1];
  if (declarations === undefined) throw new Error(`No ${pattern.source} block in global.css`);
  return declarations;
}

function tokens(declarations: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, name, value] of declarations.matchAll(
    /(--color-[a-z0-9-]+)\s*:\s*(\d{1,3} \d{1,3} \d{1,3})\s*;/g,
  )) {
    if (name !== undefined && value !== undefined) out[name] = value;
  }
  return out;
}

const light = tokens(block(LIGHT_BLOCK));
// `.dark:root` only overrides; anything it omits cascades from `:root`.
const dark = { ...light, ...tokens(block(DARK_BLOCK)) };

describe('colors.ts mirrors global.css', () => {
  it('in the light theme', () => {
    expect(toCssVars(lightColors)).toEqual(light);
  });

  it('in the dark theme', () => {
    expect(toCssVars(darkColors)).toEqual(dark);
  });
});
