/**
 * Guards for building MongoDB filters out of user-controlled input.
 *
 * THE RULE: never hand a request object to Mongoose. A value that arrives as
 * `{ "$ne": null }` and is spread into a filter stops meaning "match this" and
 * starts meaning "match everything" — which, on a tenant-scoped collection, is
 * how one company's query returns another company's rows.
 *
 * Every filter in this application is therefore assembled field by field from
 * validated DTO properties, and every user-supplied string that reaches a
 * regex goes through {@link escapeRegex} first.
 */

/**
 * Escapes the characters that mean something to a regular expression.
 *
 * Without this, a search for `.*` matches the entire catalog, and one for
 * `(a+)+$` is a catastrophic-backtracking denial of service against the
 * database. Escaping turns any input into a literal.
 */
export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Builds a case-insensitive "contains" matcher from user input.
 *
 * Returns `null` for input that is empty once trimmed, so callers can omit the
 * clause entirely rather than filtering on an empty pattern — which would match
 * every document and quietly disable the search.
 */
export function containsIgnoreCase(value: string | undefined): RegExp | null {
  const trimmed = value?.trim() ?? '';
  if (trimmed.length === 0) {
    return null;
  }
  return new RegExp(escapeRegex(trimmed), 'i');
}

/**
 * Resolves a requested sort field against an ALLOWLIST.
 *
 * An allowlist rather than a rejection list, and a lookup rather than a pass-
 * through: the returned value is a key this code owns, so a caller cannot sort
 * by a field that was never meant to be exposed, and cannot smuggle an operator
 * into the sort specification.
 */
export function resolveSortField<TAllowed extends string>(
  requested: string | undefined,
  allowed: Readonly<Record<TAllowed, string>>,
  fallback: TAllowed,
): string {
  const key = requested?.trim();
  if (key !== undefined && key in allowed) {
    return allowed[key as TAllowed];
  }
  return allowed[fallback];
}
