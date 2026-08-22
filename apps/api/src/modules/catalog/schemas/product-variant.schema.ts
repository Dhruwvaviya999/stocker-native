import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { MAX_PRICE_PAISE, MIN_PRICE_PAISE } from '@/common/money';

export const SKU_MAX_LENGTH = 60;
export const BARCODE_MAX_LENGTH = 64;
export const VARIANT_ATTRIBUTE_MAX_LENGTH = 40;

/** Letters, digits, hyphen, underscore, slash and dot. No whitespace. */
export const SKU_PATTERN = /^[A-Z0-9][A-Z0-9._/-]*$/;

/**
 * Digits only, 6-64 characters — covers EAN-8/13, UPC-A/E, ITF-14 and the
 * longer GS1 forms without committing to one symbology or verifying a check
 * digit. Validating the check digit would reject the perfectly ordinary
 * in-house codes a shop prints for itself.
 */
export const BARCODE_PATTERN = /^\d{6,64}$/;

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * One sellable variation of a product — "size 9, black".
 *
 * ITS OWN COLLECTION, not a subdocument array on Product. The deciding factor
 * is uniqueness: SKU and barcode must be unique per company and enforced by the
 * database, not just by an application check that a concurrent request can slip
 * past. A unique index over an array path is multikey, so every product whose
 * variants have no barcode would generate the same null key and collide with
 * every other one. A partial index on a real collection has none of that
 * trouble.
 *
 * The second reason is Phase 5. An inventory movement will reference
 * `{ company, product, variant }`, and `variant` needs to be a stable
 * `_id` — never a derived string like `size + color`, which changes the moment
 * somebody corrects a typo in a colour name and silently orphans the history.
 *
 * WHAT IS NOT HERE: quantity, in any form. See the note on Product.
 *
 * @see docs/catalog.md
 */
@Schema({
  timestamps: true,
  collection: 'product_variants',
  toJSON: { transform: toClientJson },
})
export class ProductVariant {
  /**
   * Denormalised from the parent product so that every variant query is
   * tenant-scoped on its own, without a join. The uniqueness indexes below need
   * it too — they are company-wide, not per-product.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Product', required: true })
  product: Types.ObjectId;

  /**
   * The variant's own identifier, unique within the company and REQUIRED.
   *
   * Required because a variant that cannot be named cannot be picked, counted
   * or reconciled. The service generates one from the article number and
   * attributes when the caller does not supply it, so the requirement never
   * blocks a quick catalog entry.
   *
   * Normalised to uppercase, for the same reason as `Product.articleNo`.
   */
  @Prop({
    type: String,
    required: true,
    trim: true,
    uppercase: true,
    maxlength: SKU_MAX_LENGTH,
  })
  sku: string;

  /**
   * The machine-readable code a scanner reads. OPTIONAL — plenty of stock
   * arrives unlabelled, and forcing a made-up barcode would put junk in the one
   * field a scanner trusts.
   *
   * Stored ABSENT rather than null when unset. That distinction is what makes
   * the partial unique index below work: `null` would be a value that every
   * barcode-less variant shared, and they would collide.
   *
   * Distinct from `sku`: a SKU is what this business calls the variant, a
   * barcode is what the manufacturer printed on the box. They are usually
   * different, and one product's barcode may be another's SKU.
   */
  @Prop({ type: String, trim: true, maxlength: BARCODE_MAX_LENGTH })
  barcode?: string;

  /**
   * Free-form on purpose. "9", "XL" and "38 EU" are all legitimate, and a
   * closed enum would make the catalog unusable for the next kind of business
   * that adopts it. A canonical sizing system, if it is ever justified, is a
   * later phase's problem.
   */
  @Prop({ type: String, trim: true, maxlength: VARIANT_ATTRIBUTE_MAX_LENGTH })
  size?: string;

  @Prop({ type: String, trim: true, maxlength: VARIANT_ATTRIBUTE_MAX_LENGTH })
  color?: string;

  /**
   * INTEGER PAISE, and OPTIONAL. Absent means "inherit the product's base
   * price", which is the common case — overriding is for the size that costs
   * more, not for every row.
   *
   * Absent rather than a copy of the base price, so a price change on the
   * product reaches every variant that never asked to differ.
   */
  @Prop({
    type: Number,
    min: MIN_PRICE_PAISE,
    max: MAX_PRICE_PAISE,
    validate: {
      validator: Number.isInteger,
      message: 'sellingPriceOverridePaise must be an integer',
    },
  })
  sellingPriceOverridePaise?: number;

  @Prop({
    type: Number,
    min: MIN_PRICE_PAISE,
    max: MAX_PRICE_PAISE,
    validate: {
      validator: Number.isInteger,
      message: 'purchasePriceOverridePaise must be an integer',
    },
  })
  purchasePriceOverridePaise?: number;

  /** Retires one variation without touching the rest of the product. */
  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export type ProductVariantDocument = HydratedDocument<ProductVariant>;

export const ProductVariantSchema = SchemaFactory.createForClass(ProductVariant);

/* -------------------------------------------------------------------------- */
/* Indexes                                                                    */
/* -------------------------------------------------------------------------- */

/** One SKU per company. Always present, so a plain unique index is enough. */
ProductVariantSchema.index({ company: 1, sku: 1 }, { unique: true });

/**
 * One barcode per company, among the variants that HAVE one.
 *
 * `partialFilterExpression` rather than `sparse`: sparse skips documents where
 * the field is missing, but would still index an explicit `null` and let two of
 * those collide. Requiring the type to be a string indexes exactly the
 * variants that carry a real barcode and ignores the rest.
 */
ProductVariantSchema.index(
  { company: 1, barcode: 1 },
  { unique: true, partialFilterExpression: { barcode: { $type: 'string' } } },
);

/** Loading a product's variants — the query the detail screen makes. */
ProductVariantSchema.index({ product: 1, createdAt: 1 });

/** Searching the catalog by SKU or barcode across a company. */
ProductVariantSchema.index({ company: 1, isActive: 1 });
