/**
 * Zod foundation.
 *
 * One import site for form validation: `zodResolver` plus a handful of
 * primitives whose error messages read like a sentence a user would accept.
 * Business schemas live with their feature, never here.
 */

import { z } from 'zod';

export { zodResolver } from '@hookform/resolvers/zod';
export { z };

/** Guards against a paste bomb reaching the API; matches a typical varchar(255). */
export const DEFAULT_MAX_LENGTH = 255;

/**
 * A trimmed, non-empty string. `label` is the field's human name and is used
 * verbatim in the message, so pass it capitalised: `requiredString('Supplier')`.
 */
export function requiredString(label: string, maxLength: number = DEFAULT_MAX_LENGTH) {
  return z
    .string({ error: `${label} is required.` })
    .trim()
    .min(1, { error: `${label} is required.` })
    .max(maxLength, { error: `${label} must be ${maxLength} characters or fewer.` });
}

/**
 * Trimmed and optional. A text input yields `''` when cleared, so empty
 * collapses to `undefined` and the field is simply omitted from the payload.
 */
export const optionalString = z
  .string()
  .trim()
  .max(DEFAULT_MAX_LENGTH, {
    error: `This must be ${DEFAULT_MAX_LENGTH} characters or fewer.`,
  })
  .optional()
  .transform((value) => (value === undefined || value.length === 0 ? undefined : value));

/**
 * A cleared text input yields `''`, and `Number('') === 0` — so a bare
 * `z.coerce.number()` would let an empty required quantity submit as zero.
 * Mapping blank to `undefined` first makes it fail as missing instead.
 */
function blankToUndefined(value: unknown): unknown {
  return typeof value === 'string' && value.trim() === '' ? undefined : value;
}

/** Coerces the string a numeric input produces. Rejects blank, `NaN` and zero. */
export function positiveNumber(label: string) {
  return z.preprocess(
    blankToUndefined,
    z.coerce
      .number({ error: `${label} must be a number.` })
      .positive({ error: `${label} must be greater than zero.` }),
  );
}

/** Quantities and counts: whole, zero allowed, never negative, never blank. */
export function nonNegativeInt(label: string) {
  return z.preprocess(
    blankToUndefined,
    z.coerce
      .number({ error: `${label} must be a number.` })
      .int({ error: `${label} must be a whole number.` })
      .min(0, { error: `${label} cannot be negative.` }),
  );
}

/** Trims and lowercases before validating, so ` Me@Example.COM ` is accepted. */
export const emailSchema = z
  .string({ error: 'Email is required.' })
  .trim()
  .toLowerCase()
  .pipe(z.email({ error: 'Enter a valid email address.' }));
