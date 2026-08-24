/**
 * Form validation for the purchasing screens.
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

const SUPPLIER_NAME_MAX = 120;
const PERSON_MAX = 80;
const PHONE_MAX = 30;
const EMAIL_MAX = 160;
const ADDRESS_MAX = 400;
const NOTES_MAX = 1000;
const DESIGNATION_MAX = 60;
const REFERENCE_MAX = 80;
const RECEIPT_NOTES_MAX = 300;

/** Mirrors the server: digits and phone punctuation, nothing alphabetic. */
const PHONE_PATTERN = /^[0-9+\-().\s]+$/;

/** An optional text field. Empty is normalised away rather than sent as "". */
function optionalText(max: number, label: string) {
  return z
    .string()
    .trim()
    .max(max, { error: `${label} must be ${String(max)} characters or fewer.` })
    .optional()
    .or(z.literal('').transform(() => undefined));
}

const phoneField = z
  .string()
  .trim()
  .max(PHONE_MAX, { error: `Phone must be ${String(PHONE_MAX)} characters or fewer.` })
  .refine((value) => value === '' || PHONE_PATTERN.test(value), {
    error: 'Enter a valid phone number.',
  })
  .optional()
  .or(z.literal('').transform(() => undefined));

const emailField = z
  .string()
  .trim()
  .max(EMAIL_MAX)
  .refine((value) => value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), {
    error: 'Enter a valid email address.',
  })
  .optional()
  .or(z.literal('').transform(() => undefined));

export const supplierContactFormSchema = z.object({
  name: requiredString('Contact name').max(PERSON_MAX),
  phone: phoneField,
  email: emailField,
  designation: optionalText(DESIGNATION_MAX, 'Designation'),
});

export const supplierFormSchema = z.object({
  name: requiredString('Supplier name')
    .min(2, { error: 'Supplier name must be at least 2 characters.' })
    .max(SUPPLIER_NAME_MAX),
  contactPerson: optionalText(PERSON_MAX, 'Contact person'),
  phone: phoneField,
  email: emailField,
  address: optionalText(ADDRESS_MAX, 'Address'),
  notes: optionalText(NOTES_MAX, 'Notes'),
});

export type SupplierFormValues = z.infer<typeof supplierFormSchema>;

/**
 * One line of a purchase order, as typed.
 *
 * Quantity and price are STRINGS, for the same reason prices are elsewhere: a
 * partially typed value must be a valid intermediate state, not a validation
 * error that flashes on every keystroke.
 */
export const purchaseLineFormSchema = z.object({
  variantId: requiredString('Variant'),
  quantity: z
    .string({ error: 'Quantity is required.' })
    .trim()
    .refine((value) => /^\d+$/.test(value), { error: 'Enter a whole number.' })
    .refine((value) => Number.parseInt(value, 10) >= 1, { error: 'Enter at least 1.' }),
  unitPrice: z
    .string({ error: 'Purchase price is required.' })
    .trim()
    .refine((value) => inputToPaise(value) !== null, { error: 'Enter a valid amount.' }),
});

export type PurchaseLineFormValues = z.infer<typeof purchaseLineFormSchema>;

export const purchaseOrderFormSchema = z.object({
  supplierId: requiredString('Supplier'),
  supplierReference: optionalText(REFERENCE_MAX, 'Supplier reference'),
  notes: optionalText(NOTES_MAX, 'Notes'),
});

export type PurchaseOrderFormValues = z.infer<typeof purchaseOrderFormSchema>;

/**
 * A receiving quantity, bounded by what is still outstanding.
 *
 * The bound is passed in rather than hard-coded because it differs per line and
 * changes as deliveries arrive. THE SERVER RE-CHECKS IT — this only keeps
 * somebody from submitting a number that was never going to be accepted.
 */
export function receiveQuantitySchema(remaining: number) {
  return z
    .string()
    .trim()
    .refine((value) => value === '' || /^\d+$/.test(value), { error: 'Enter a whole number.' })
    .refine((value) => value === '' || Number.parseInt(value, 10) <= remaining, {
      error: `Only ${String(remaining)} remain to be received.`,
    });
}

export const receiveNotesSchema = optionalText(RECEIPT_NOTES_MAX, 'Notes');
