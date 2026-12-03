/**
 * The purchase price as a margin on the selling price (the MRP): footwear is
 * bought at "30% off MRP", not at a typed cost.
 *
 * Integer paise and basis points (1% = 100) throughout, so going from margin
 * to price and back never drifts by a paisa the way floating-point percent
 * arithmetic would.
 */

const BASIS_POINTS = 10_000;

/** Quick picks under the margin field, in basis points. */
export const MARGIN_PRESETS_BPS: readonly number[] = [2000, 2500, 3000, 3500, 4000];

/**
 * Typed margin to basis points: `"30.5"` -> `3050`.
 *
 * Null when blank or outside 0 to 99.99 with at most two decimals. A margin of
 * 100% or more would make the purchase price zero or negative.
 */
export function parseMargin(input: string): number | null {
  const trimmed = input.trim();
  if (trimmed === '' || trimmed === '.' || !/^\d{0,2}(\.\d{0,2})?$/.test(trimmed)) return null;

  const [whole = '', fraction = ''] = trimmed.split('.');
  return Number(whole === '' ? '0' : whole) * 100 + Number(fraction.padEnd(2, '0'));
}

/** Basis points to the text the field shows: `3050` -> `"30.5"`, `3000` -> `"30"`. */
export function formatMargin(bps: number): string {
  const sign = bps < 0 ? '-' : '';
  const absolute = Math.abs(Math.round(bps));
  const whole = Math.floor(absolute / 100);
  const fraction = absolute % 100;
  if (fraction === 0) return `${sign}${String(whole)}`;
  return `${sign}${String(whole)}.${String(fraction).padStart(2, '0').replace(/0$/, '')}`;
}

/** The purchase price a margin on the selling price leaves, rounded to the paisa. */
export function purchaseFromMargin(sellingPaise: number, marginBps: number): number {
  return Math.round((sellingPaise * (BASIS_POINTS - marginBps)) / BASIS_POINTS);
}

/** The margin two prices imply, in basis points. Null without a positive selling price. */
export function marginFromPrices(sellingPaise: number, purchasePaise: number): number | null {
  if (sellingPaise <= 0) return null;
  return Math.round(((sellingPaise - purchasePaise) * BASIS_POINTS) / sellingPaise);
}
