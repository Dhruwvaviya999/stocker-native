/**
 * Counts and the nouns that follow them.
 *
 * ==================== WHY THIS MODULE EXISTS ====================
 * "1 units" was reachable in four places — the all-locations stock card, the
 * dashboard's purchase KPI, the purchase detail's received line and the
 * customer report — because those built the string as `${n} units` with no
 * regard for n. Three OTHER places got it right by hand, each with its own
 * inline `n === 1 ? '' : 's'`.
 *
 * That is the shape of a defect that never gets fixed: it is too small to file
 * and too scattered to remember. One function makes it impossible instead.
 * ===============================================================
 */

/**
 * The right form of a noun for a count. `plural(1, 'unit')` -> `"unit"`.
 *
 * Takes the irregular plural explicitly rather than guessing — English has no
 * rule an "add an s" heuristic can follow, and a library that pretends
 * otherwise gets "boxs" and "categorys". The two-argument form covers the
 * regular case; anything else says so.
 */
export function plural(count: number, singular: string, pluralForm?: string): string {
  if (count === 1) return singular;
  return pluralForm ?? `${singular}s`;
}

/**
 * "1 unit", "12 units", "1,240 units".
 *
 * Grouped on the Indian scale, matching every other number in this app: a shop
 * owner reads 1,24,000 at a glance and has to stop and count 124,000.
 */
export function formatQuantity(count: number, singular = 'unit', pluralForm?: string): string {
  return `${formatCount(count)} ${plural(count, singular, pluralForm)}`;
}

/**
 * A bare count with grouping. `1240` -> `"1,240"`.
 *
 * Separate from `formatQuantity` because plenty of places want the number
 * beside a label rather than in a sentence — a KPI card's value, a badge, a
 * table cell.
 */
export function formatCount(count: number): string {
  return Math.round(count).toLocaleString('en-IN');
}

/**
 * "3 of 10 units" — progress against a target.
 *
 * The noun agrees with the TOTAL, not the current value: "1 of 10 units" is
 * right and "1 of 10 unit" is not, because the noun belongs to the ten.
 */
export function formatProgress(
  current: number,
  total: number,
  singular = 'unit',
  pluralForm?: string,
): string {
  return `${formatCount(current)} of ${formatCount(total)} ${plural(total, singular, pluralForm)}`;
}
