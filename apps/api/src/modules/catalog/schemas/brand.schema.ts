import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

export const BRAND_NAME_MAX_LENGTH = 80;
export const BRAND_DESCRIPTION_MAX_LENGTH = 500;

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * A company-scoped manufacturer or label — "Nike", "Bata", "House Brand".
 *
 * Structurally a twin of {@link Category}, and deliberately a separate
 * collection rather than one "catalog attribute" table with a `kind` column:
 * they are filtered independently, indexed independently, and will diverge as
 * brands acquire supplier links and categories acquire hierarchy.
 *
 * @see docs/catalog.md
 */
@Schema({
  timestamps: true,
  collection: 'brands',
  toJSON: { transform: toClientJson },
})
export class Brand {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  @Prop({ type: String, required: true, trim: true, maxlength: BRAND_NAME_MAX_LENGTH })
  name: string;

  /** Lowercase form of `name`, maintained by the service. See Category.nameLower. */
  @Prop({ type: String, required: true, trim: true, lowercase: true })
  nameLower: string;

  @Prop({ type: String, trim: true, maxlength: BRAND_DESCRIPTION_MAX_LENGTH })
  description?: string;

  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export type BrandDocument = HydratedDocument<Brand>;

export const BrandSchema = SchemaFactory.createForClass(Brand);

/**
 * Unique PER COMPANY. Two unrelated retailers both stocking Nike must both be
 * able to have a "Nike" brand.
 */
BrandSchema.index({ company: 1, nameLower: 1 }, { unique: true });

/** Serves the picker, which lists only brands a product may actually carry. */
BrandSchema.index({ company: 1, isActive: 1, name: 1 });
