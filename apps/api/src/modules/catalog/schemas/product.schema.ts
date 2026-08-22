import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { MAX_PRICE_PAISE, MIN_PRICE_PAISE } from '@/common/money';

import { ProductUnit } from '../enums/product-unit.enum';

export const ARTICLE_NO_MAX_LENGTH = 40;
export const ARTICLE_NAME_MAX_LENGTH = 160;
export const PRODUCT_DESCRIPTION_MAX_LENGTH = 2000;
export const MAX_PRODUCT_IMAGES = 8;
export const IMAGE_URL_MAX_LENGTH = 2048;
export const IMAGE_ALT_MAX_LENGTH = 200;

/** Letters, digits, hyphen, underscore, slash and dot. No whitespace. */
export const ARTICLE_NO_PATTERN = /^[A-Z0-9][A-Z0-9._/-]*$/;

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * A product image REFERENCE, not the image itself.
 *
 * Binary data never goes in MongoDB — a document store is the wrong place for
 * it, and a list query would drag megabytes it does not need. This holds the
 * URL and just enough metadata for a client to lay out a placeholder before the
 * bytes arrive, so a product row does not reflow when its image loads.
 *
 * `storageKey` is the provider's own handle (an S3 key, a Cloudinary public id).
 * It is nullable because a development URL may not have one, and it exists now
 * so that swapping in a real provider is a matter of populating a field rather
 * than migrating a schema.
 */
@Schema({ _id: false })
export class ProductImage {
  @Prop({ type: String, required: true, trim: true, maxlength: IMAGE_URL_MAX_LENGTH })
  url: string;

  @Prop({ type: String, trim: true, maxlength: IMAGE_ALT_MAX_LENGTH })
  alt?: string;

  /** Intrinsic pixel dimensions, for reserving layout space before load. */
  @Prop({ type: Number, min: 1 })
  width?: number;

  @Prop({ type: Number, min: 1 })
  height?: number;

  /** Opaque handle for the storage provider that owns the file. */
  @Prop({ type: String, trim: true, maxlength: IMAGE_URL_MAX_LENGTH })
  storageKey?: string;
}

export const ProductImageSchema = SchemaFactory.createForClass(ProductImage);

/**
 * A catalog article — the identity a sale, a purchase or a stock movement will
 * point at.
 *
 * WHAT IS NOT HERE, and must never be added: stock, quantity, currentStock,
 * availableQuantity, or anything else describing how many there are. This
 * document says what a thing IS. How many exist is a different question, it
 * changes on a different schedule, and it belongs to the inventory engine
 * (Phase 5), which will reference `{ company, product, variant }`.
 *
 * Putting a quantity here would make every stock movement a write to the
 * catalog, turn the product document into a contention point, and destroy the
 * audit trail that an inventory ledger exists to provide.
 *
 * @see docs/catalog.md
 */
@Schema({
  timestamps: true,
  collection: 'products',
  toJSON: { transform: toClientJson },
})
export class Product {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  /**
   * The human-facing article identifier, unique within the company.
   *
   * Normalised to UPPERCASE on write. An article number is an identifier rather
   * than prose, `air-1024` and `AIR-1024` are the same article to everyone who
   * works here, and storing one canonical form is what lets a plain unique
   * index enforce that.
   */
  @Prop({
    type: String,
    required: true,
    trim: true,
    uppercase: true,
    maxlength: ARTICLE_NO_MAX_LENGTH,
  })
  articleNo: string;

  @Prop({ type: String, required: true, trim: true, maxlength: ARTICLE_NAME_MAX_LENGTH })
  articleName: string;

  @Prop({ type: String, trim: true, maxlength: PRODUCT_DESCRIPTION_MAX_LENGTH })
  description?: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Brand', required: true })
  brand: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Category', required: true })
  category: Types.ObjectId;

  /**
   * INTEGER PAISE. See `common/money.ts` — never a float.
   *
   * These are the product's defaults; a variant may override either one (a
   * larger size costing more, say). A variant with no override inherits these.
   */
  @Prop({
    type: Number,
    required: true,
    min: MIN_PRICE_PAISE,
    max: MAX_PRICE_PAISE,
    validate: { validator: Number.isInteger, message: 'basePurchasePricePaise must be an integer' },
  })
  basePurchasePricePaise: number;

  @Prop({
    type: Number,
    required: true,
    min: MIN_PRICE_PAISE,
    max: MAX_PRICE_PAISE,
    validate: { validator: Number.isInteger, message: 'baseSellingPricePaise must be an integer' },
  })
  baseSellingPricePaise: number;

  /** How this article is counted. Phase 5's movements will be expressed in it. */
  @Prop({ type: String, enum: Object.values(ProductUnit), required: true })
  unit: ProductUnit;

  @Prop({ type: [ProductImageSchema], default: [] })
  images: ProductImage[];

  /**
   * Deactivation, never deletion — a product that has ever been sold must keep
   * resolving for the records that point at it. See `docs/catalog.md`.
   */
  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export type ProductDocument = HydratedDocument<Product>;

export const ProductSchema = SchemaFactory.createForClass(Product);

/* -------------------------------------------------------------------------- */
/* Indexes — every one exists for a query this phase actually makes.           */
/* `docs/catalog.md` lists the command a production deploy needs, because      */
/* DatabaseModule sets autoIndex: false there.                                 */
/* -------------------------------------------------------------------------- */

/** The integrity rule: one article number per company. */
ProductSchema.index({ company: 1, articleNo: 1 }, { unique: true });

/** Default listing order (newest first) and the `createdAt` sorts. */
ProductSchema.index({ company: 1, createdAt: -1 });

/** The status filter, and the common "active catalog, by name" listing. */
ProductSchema.index({ company: 1, isActive: 1, articleName: 1 });

/** The brand and category filters, and the reference check before a delete. */
ProductSchema.index({ company: 1, brand: 1 });
ProductSchema.index({ company: 1, category: 1 });

/**
 * Price sorting and the price-range filter.
 *
 * Only the selling price is indexed: it is what the list sorts and filters on,
 * while the purchase price is an internal figure nothing pages by. An index
 * that serves no query is pure write cost.
 */
ProductSchema.index({ company: 1, baseSellingPricePaise: 1 });
