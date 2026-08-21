type ClassValue = string | false | null | undefined;

/**
 * Joins conditional class names.
 *
 * Intentionally dependency-free: `clsx`/`tailwind-merge` are not worth the
 * bundle cost here, and `tailwind-merge` is unreliable with NativeWind's
 * compiler.
 *
 * IMPORTANT — appending the caller's `className` last does NOT make it win.
 * NativeWind resolves two utilities that set the same property by their order
 * in the compiled stylesheet (roughly alphabetical), not by their order in the
 * string, so `cn('rounded-md', 'rounded-full')` can still render `rounded-md`.
 *
 * Components must therefore avoid emitting a utility a caller is likely to
 * override, and expose a prop (a `variant`, a `size`) for anything genuinely
 * meant to be configurable. Use `className` for properties the base does not
 * already set — spacing, width, alignment.
 */
export function cn(...classes: ClassValue[]): string {
  let result = '';

  for (const value of classes) {
    if (!value) continue;
    result = result.length > 0 ? `${result} ${value}` : value;
  }

  return result;
}
