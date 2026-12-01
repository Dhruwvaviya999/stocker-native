/**
 * Every tap in the app goes through the design system's Pressable, which adds
 * the Material 3 ripple on Android.
 *
 * ESLint flags a raw `Pressable` import from react-native, but `expo lint` only
 * lints app/ and components/. This guard reads every source folder, so a raw
 * import in features/ or lib/ fails the test suite instead.
 */

/*
 * Node's fs and path, typed locally: the app's tsconfig deliberately leaves
 * @types/node out (it would change timer types across the app), and this is
 * the only spec that touches the file system.
 */
declare const __dirname: string;
const { readdirSync, readFileSync, statSync } = jest.requireActual<{
  readdirSync(path: string): string[];
  readFileSync(path: string, encoding: 'utf8'): string;
  statSync(path: string): { isDirectory(): boolean };
}>('fs');
const { join, relative, sep } = jest.requireActual<{
  join(...parts: string[]): string;
  relative(from: string, to: string): string;
  sep: string;
}>('path');

const ROOT = join(__dirname, '..');
const SOURCE_DIRS = ['app', 'components', 'features', 'lib', 'store', 'constants', 'types'];
const ALLOWED = new Set(['components/ui/pressable.tsx']);
const RAW_IMPORT = /import\s*\{[^}]*\bPressable\b[^}]*\}\s*from\s*['"]react-native['"]/;

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(name) && !/\.spec\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

describe('Pressable', () => {
  it('is imported from the design system everywhere, never raw from react-native', () => {
    const offenders = SOURCE_DIRS.flatMap((dir) => sourceFiles(join(ROOT, dir)))
      .map((file) => relative(ROOT, file).split(sep).join('/'))
      .filter((file) => !ALLOWED.has(file))
      .filter((file) => RAW_IMPORT.test(readFileSync(join(ROOT, file), 'utf8')));

    expect(offenders).toEqual([]);
  });
});
