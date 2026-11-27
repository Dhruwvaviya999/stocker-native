/**
 * Form validation for the catalog screens.
 *
 * These rules exist to give immediate, readable feedback — the server remains
 * the authority on every one of them and re-validates each request. Nothing
 * here is a security control; it is UX only.
 *
 * PRICES ARE TYPED IN RUPEES and converted to paise on submit. The form fields
 * are strings so a half-typed "19." is a valid intermediate state rather than
 * NaN; `inputToPaise` is the single conversion point.
 */

import { requiredString, z } from '@/lib/validation';

import { inputToPaise } from '@/lib/format';
import { MAX_PRODUCT_PHOTOS } from './photo-upload';
import { productImageSchema, productUnitSchema } from './types';
import {
  DEFAULT_SIZE_TYPE,
  normalizeVariantColor,
  normalizeVariantSize,
  sizeTypeSchema,
} from './variant-label';

const NAME_MAX_LENGTH = 80;
const ARTICLE_NO_MAX_LENGTH = 40;
const ARTICLE_NAME_MAX_LENGTH = 160;
const DESCRIPTION_MAX_LENGTH = 2000;
const SKU_MAX_LENGTH = 60;
const ATTRIBUTE_MAX_LENGTH = 40;

/** Mirrors the server: letters, digits, and . _ / - after the first character. */
const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;

/**
 * What this application accepts as a barcode: digits only, 6 to 64 of them.
 *
 * EXPORTED, because Phase 9's scanner validates against it too. There is one
 * definition of a valid barcode on the client and this is it — a scanner with
 * its own regex would either refuse codes the catalog holds or send codes the
 * server rejects, and the two would drift the first time either changed.
 *
 * Mirrors the server's `BARCODE_PATTERN` in
 * `apps/api/src/modules/catalog/schemas/product-variant.schema.ts`, which
 * remains authoritative. Wide enough for EAN-8/13, UPC-A/E and ITF-14, and
 * deliberately no check-digit verification — plenty of shops print their own
 * in-house codes, which have none.
 */
export const BARCODE_PATTERN = /^\d{6,64}$/;

/** The single sentence shown wherever a barcode fails that rule. */
export const BARCODE_MESSAGE = 'Barcode must be 6 to 64 digits.';

const IDENTIFIER_MESSAGE = 'Use letters, numbers and . _ / - only, starting with a letter or number.';

/**
 * A rupee amount typed into a text field.
 *
 * Validated by attempting the real conversion rather than by a regex, so the
 * field accepts exactly what `inputToPaise` accepts and there is no second
 * definition of "a valid price" to drift.
 */
function priceField(label: string) {
  return z
    .string({ error: `${label} is required.` })
    .trim()
    .min(1, { error: `${label} is required.` })
    .refine((value) => inputToPaise(value) !== null, {
      error: `Enter ${label.toLowerCase()} as a number, up to two decimal places.`,
    });
}

/** Optional rupee amount — blank means "inherit the product's price". */
const optionalPriceField = z
  .string()
  .trim()
  .refine((value) => value === '' || inputToPaise(value) !== null, {
    error: 'Enter a number, up to two decimal places.',
  });

export const taxonomySchema = z.object({
  name: requiredString('Name', NAME_MAX_LENGTH),
  description: z
    .string()
    .trim()
    .max(DESCRIPTION_MAX_LENGTH, {
      error: `Description must be ${DESCRIPTION_MAX_LENGTH} characters or fewer.`,
    }),
});

export const variantFormSchema = z.object({
  sku: z
    .string()
    .trim()
    .max(SKU_MAX_LENGTH, { error: `SKU must be ${SKU_MAX_LENGTH} characters or fewer.` })
    .refine((value) => value === '' || IDENTIFIER_PATTERN.test(value), {
      error: IDENTIFIER_MESSAGE,
    }),
  barcode: z
    .string()
    .trim()
    .refine((value) => value === '' || BARCODE_PATTERN.test(value), {
      error: BARCODE_MESSAGE,
    }),
  /**
   * Size and colour are REQUIRED: together with the size type they identify a
   * footwear variant, unique per product on the server. Normalised exactly as
   * the server stores them, so "black " and "Black" are visibly the same thing
   * before the request is even sent.
   */
  size: z
    .string({ error: 'Size is required.' })
    .trim()
    .min(1, { error: 'Size is required.' })
    .max(ATTRIBUTE_MAX_LENGTH, { error: 'Size is too long.' })
    .transform(normalizeVariantSize),
  color: z
    .string({ error: 'Colour is required.' })
    .trim()
    .min(1, { error: 'Colour is required.' })
    .max(ATTRIBUTE_MAX_LENGTH, { error: 'Colour is too long.' })
    .transform(normalizeVariantColor),
  sizeType: sizeTypeSchema,
  sellingPrice: optionalPriceField,
  purchasePrice: optionalPriceField,
});

export const productFormSchema = z
  .object({
    articleNo: requiredString('Article number', ARTICLE_NO_MAX_LENGTH).refine(
      (value) => IDENTIFIER_PATTERN.test(value),
      { error: IDENTIFIER_MESSAGE },
    ),
    articleName: requiredString('Product name', ARTICLE_NAME_MAX_LENGTH),
    description: z
      .string()
      .trim()
      .max(DESCRIPTION_MAX_LENGTH, { error: 'Description is too long.' }),
    categoryId: z.string({ error: 'Choose a category.' }).min(1, { error: 'Choose a category.' }),
    brandId: z.string({ error: 'Choose a brand.' }).min(1, { error: 'Choose a brand.' }),
    unit: productUnitSchema,
    /** Already uploaded; only their URLs (and new photos' storage keys) are saved. */
    images: z
      .array(productImageSchema.extend({ storageKey: z.string().optional() }))
      .max(MAX_PRODUCT_PHOTOS),
    purchasePrice: priceField('Purchase price'),
    sellingPrice: priceField('Selling price'),
  })
  /**
   * A warning worth blocking on: selling below cost is nearly always a typo,
   * and the alternative is discovering it in a margin report weeks later. The
   * server does NOT enforce this — a genuine loss-leader is a legitimate thing
   * to sell, so it is a client-side guard rather than a rule.
   */
  .refine(
    (values) => {
      const purchase = inputToPaise(values.purchasePrice);
      const selling = inputToPaise(values.sellingPrice);
      return purchase === null || selling === null || selling >= purchase;
    },
    {
      error: 'Selling price is below the purchase price. Check both figures.',
      path: ['sellingPrice'],
    },
  );

export type TaxonomyFormValues = z.infer<typeof taxonomySchema>;
export type VariantFormValues = z.infer<typeof variantFormSchema>;
export type ProductFormValues = z.infer<typeof productFormSchema>;

export const EMPTY_VARIANT_FORM: VariantFormValues = {
  sku: '',
  barcode: '',
  size: '',
  color: '',
  sizeType: DEFAULT_SIZE_TYPE,
  sellingPrice: '',
  purchasePrice: '',
};
