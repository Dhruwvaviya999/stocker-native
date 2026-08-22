/**
 * Money handling for the whole application.
 *
 * EVERY monetary value is stored and transported as an INTEGER NUMBER OF PAISE
 * (1/100 of a rupee). Never as a float, and never as a decimal string.
 *
 * The reason is the usual one, and it is not theoretical: `0.1 + 0.2` is
 * `0.30000000000000004` in IEEE-754, and `19.99 * 3` is `59.97000000000001`.
 * A catalog that adds prices in floats will eventually show a total that is one
 * paisa wrong, and no amount of rounding at the display layer fixes a value
 * that was already wrong when it was stored.
 *
 * So the rule is:
 *
 *   ₹199.50  is stored as  19950
 *   ₹4,999   is stored as  499900
 *
 * Field names carry the unit — `baseSellingPricePaise`, not `baseSellingPrice` —
 * so a reader cannot mistake the scale, and a value that arrives in the wrong
 * unit is visible at the call site rather than three layers down.
 *
 * The MOBILE CLIENT mirrors this: it receives paise, formats for display, and
 * converts back on input. It never sends rupees.
 *
 * Integers up to Number.MAX_SAFE_INTEGER (2^53-1) are exact in JavaScript, which
 * is ~₹90 trillion in paise — far beyond anything this application will hold.
 */

/** Paise in one rupee. */
export const PAISE_PER_RUPEE = 100;

/**
 * Upper bound on any single stored price: ₹10,000,000 (one crore).
 *
 * Not an arbitrary ceiling — it is a validation guard. A price field is a
 * common place for a fat-fingered extra zero, and rejecting an implausible
 * value at the boundary is cheaper than discovering it in a sales report.
 */
export const MAX_PRICE_PAISE = 1_000_000_000;

/** Money is never negative in this system; a refund is a separate concept. */
export const MIN_PRICE_PAISE = 0;

export function isValidPricePaise(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= MIN_PRICE_PAISE &&
    value <= MAX_PRICE_PAISE
  );
}

/**
 * Formats paise for display, e.g. `19950` -> `"₹199.50"`.
 *
 * Server-side use only — logs, seed output, error messages. The mobile client
 * has its own formatter so it can respect the device locale.
 */
export function formatPaise(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const absolute = Math.abs(paise);
  const rupees = Math.floor(absolute / PAISE_PER_RUPEE);
  const remainder = absolute % PAISE_PER_RUPEE;

  return `${sign}₹${rupees.toLocaleString('en-IN')}.${String(remainder).padStart(2, '0')}`;
}
