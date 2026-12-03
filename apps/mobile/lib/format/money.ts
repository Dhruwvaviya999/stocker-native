/**
 * Money on the client.
 *
 * The API speaks INTEGER PAISE and nothing else. This module is the only place
 * that converts between paise and the rupee text a person reads and types, so
 * a screen never does the arithmetic itself and can never be one forgotten
 * `* 100` away from charging a hundredth of the right price.
 *
 * See `apps/api/docs/catalog.md` for why the server stores integers.
 */

const PAISE_PER_RUPEE = 100;

/** Mirrors the server's cap: ₹1,00,00,000. Rejected there too. */
export const MAX_PRICE_PAISE = 1_000_000_000;

/**
 * Formats paise for display: `499900` -> `"₹4,999"`, `19950` -> `"₹199.50"`.
 *
 * Whole rupees drop the decimals — a catalog of round prices reads better as
 * "₹4,999" than "₹4,999.00" — while anything with paise keeps both digits,
 * because "₹199.5" would look like a typo.
 *
 * `en-IN` grouping on purpose: ₹10,00,000 rather than ₹1,000,000.
 */
export function formatPaise(paise: number): string {
  const sign = paise < 0 ? '-' : '';
  const absolute = Math.abs(Math.round(paise));
  const rupees = Math.floor(absolute / PAISE_PER_RUPEE);
  const remainder = absolute % PAISE_PER_RUPEE;

  const grouped = rupees.toLocaleString('en-IN');
  return remainder === 0
    ? `${sign}₹${grouped}`
    : `${sign}₹${grouped}.${String(remainder).padStart(2, '0')}`;
}

/**
 * Formats paise for a text INPUT: `19950` -> `"199.50"`, `499900` -> `"4999"`.
 *
 * No symbol and no grouping — a field the user is about to edit must contain
 * something they can type back, and a comma would fail the parser below.
 */
export function paiseToInput(paise: number): string {
  const absolute = Math.abs(Math.round(paise));
  const rupees = Math.floor(absolute / PAISE_PER_RUPEE);
  const remainder = absolute % PAISE_PER_RUPEE;

  return remainder === 0
    ? String(rupees)
    : `${String(rupees)}.${String(remainder).padStart(2, '0')}`;
}

/**
 * Parses typed rupees into integer paise. `"199.5"` -> `19950`.
 *
 * Returns `null` for anything unparseable, so a caller distinguishes "empty or
 * invalid" from "zero" — `Number('')` is `0`, which would silently make a blank
 * price field mean free.
 *
 * The arithmetic deliberately avoids `Math.round(value * 100)`: `19.99 * 100`
 * is `1998.9999999999998` in IEEE-754, and rounding that is one more place for
 * a float error to creep back in. Splitting the string keeps it exact.
 */
export function inputToPaise(input: string): number | null {
  const trimmed = input.trim().replace(/,/g, '');
  if (trimmed === '') {
    return null;
  }

  if (!/^\d*(\.\d{0,2})?$/.test(trimmed)) {
    return null;
  }

  const [wholePart = '', fractionPart = ''] = trimmed.split('.');
  if (wholePart === '' && fractionPart === '') {
    return null;
  }

  const rupees = wholePart === '' ? 0 : Number(wholePart);
  // Pad so "5" after the point means 50 paise, not 5.
  const paise = fractionPart === '' ? 0 : Number(fractionPart.padEnd(2, '0'));

  const total = rupees * PAISE_PER_RUPEE + paise;
  return Number.isSafeInteger(total) && total <= MAX_PRICE_PAISE ? total : null;
}
