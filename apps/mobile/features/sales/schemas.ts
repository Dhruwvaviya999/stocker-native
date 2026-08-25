/**
 * Form validation for the sales screens.
 *
 * These rules exist to give immediate, readable feedback — the server remains
 * the authority on every one of them and re-validates each request. Nothing here
 * is a security control; it is UX only.
 *
 * PRICES ARE TYPED IN RUPEES and converted to paise on submit. Fields are
 * strings so a half-typed "19." is a valid intermediate state rather than NaN;
 * `inputToPaise` is the single conversion point.
 */

import { inputToPaise } from '@/features/catalog/money';
import { requiredString, z } from '@/lib/validation';

const CUSTOMER_NAME_MAX = 120;
const PHONE_MAX = 30;
const EMAIL_MAX = 160;
const ADDRESS_MAX = 400;
const NOTES_MAX = 1000;
const EVENT_NOTES_MAX = 300;

/** Mirrors the server: digits and phone punctuation, nothing alphabetic. */
const PHONE_PATTERN = /^[0-9+\-().\s]+$/;

/**
 * Collapses an empty field to absent.
 *
 * The transform comes AFTER validation and BEFORE `.optional()` on purpose. A
 * union with `z.literal('')` reads as if it did the same thing but does not: the
 * left branch already accepts `''`, so it wins and the empty string survives all
 * the way to the request body. The forms then test `!== undefined` and send a
 * field the user deliberately left blank.
 */
function blankToUndefined(value: string): string | undefined {
  return value === '' ? undefined : value;
}

/** An optional text field. Empty is normalised away rather than sent as "". */
function optionalText(max: number, label: string) {
  return z
    .string()
    .trim()
    .max(max, { error: `${label} must be ${String(max)} characters or fewer.` })
    .transform(blankToUndefined)
    .optional();
}

const phoneField = z
  .string()
  .trim()
  .max(PHONE_MAX, { error: `Phone must be ${String(PHONE_MAX)} characters or fewer.` })
  .refine((value) => value === '' || PHONE_PATTERN.test(value), {
    error: 'Enter a valid phone number.',
  })
  .transform(blankToUndefined)
  .optional();

const emailField = z
  .string()
  .trim()
  .max(EMAIL_MAX)
  .refine((value) => value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), {
    error: 'Enter a valid email address.',
  })
  .transform(blankToUndefined)
  .optional();

export const customerFormSchema = z.object({
  name: requiredString('Customer name')
    .min(2, { error: 'Customer name must be at least 2 characters.' })
    .max(CUSTOMER_NAME_MAX),
  phone: phoneField,
  email: emailField,
  address: optionalText(ADDRESS_MAX, 'Address'),
  notes: optionalText(NOTES_MAX, 'Notes'),
});

export type CustomerFormValues = z.infer<typeof customerFormSchema>;

/**
 * One line of a sale, as typed.
 *
 * Quantity and price are STRINGS, for the same reason prices are elsewhere: a
 * partially typed value must be a valid intermediate state, not a validation
 * error that flashes on every keystroke.
 */
export const saleLineFormSchema = z.object({
  variantId: requiredString('Variant'),
  quantity: z
    .string({ error: 'Quantity is required.' })
    .trim()
    .refine((value) => /^\d+$/.test(value), { error: 'Enter a whole number.' })
    .refine((value) => Number.parseInt(value, 10) >= 1, { error: 'Enter at least 1.' }),
  unitPrice: z
    .string({ error: 'Selling price is required.' })
    .trim()
    .refine((value) => inputToPaise(value) !== null, { error: 'Enter a valid amount.' }),
});

export type SaleLineFormValues = z.infer<typeof saleLineFormSchema>;

export const saleNotesSchema = optionalText(NOTES_MAX, 'Notes');

export const saleEventNotesSchema = optionalText(EVENT_NOTES_MAX, 'Notes');
