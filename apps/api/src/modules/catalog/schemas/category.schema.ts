import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

export const CATEGORY_NAME_MAX_LENGTH = 80;
export const CATEGORY_DESCRIPTION_MAX_LENGTH = 500;

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * A company-scoped way of grouping products — "Shoes", "Sandals", "Accessories".
 *
 * TENANT-OWNED, per `docs/tenancy.md`: `company` is present on every document
 * and every read and write filters on it.
 *
 * @see docs/catalog.md
 */
@Schema({
  timestamps: true,
  collection: 'categories',
  toJSON: { transform: toClientJson },
})
export class Category {
  /**
   * `SchemaTypes.ObjectId`, NOT `Types.ObjectId` — the latter is the BSON value
   * constructor, which Mongoose silently downgrades to `Mixed`, disabling
   * casting on every query against this path. See CompanyMembership.user.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  /**
   * Stored with its original casing so it reads the way the user typed it, and
   * matched case-insensitively for uniqueness via `nameLower` below.
   */
  @Prop({ type: String, required: true, trim: true, maxlength: CATEGORY_NAME_MAX_LENGTH })
  name: string;

  /**
   * The lowercase form of `name`, maintained by the service and used by the
   * unique index.
   *
   * A collation-based case-insensitive index would be the obvious alternative,
   * but a query without a matching collation silently stops using it — so the
   * normalisation is done in a real stored field instead, the same approach
   * `User.email` takes.
   */
  @Prop({ type: String, required: true, trim: true, lowercase: true })
  nameLower: string;

  @Prop({ type: String, trim: true, maxlength: CATEGORY_DESCRIPTION_MAX_LENGTH })
  description?: string;

  /**
   * Deactivation, not deletion — see the delete policy in `docs/catalog.md`.
   * An inactive category cannot be attached to a product, but products already
   * filed under it keep resolving, so historical records stay readable.
   */
  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export type CategoryDocument = HydratedDocument<Category>;

export const CategorySchema = SchemaFactory.createForClass(Category);

/**
 * Unique PER COMPANY, not globally — company A and company B may both have a
 * category called "Shoes", and refusing the second would be wrong.
 *
 * Leading field is `company`, so this index also serves the plain
 * "categories of this company" listing.
 *
 * NOTE: `DatabaseModule` sets `autoIndex: false` in production. See
 * `docs/catalog.md` for the index-creation command a deployment needs.
 */
CategorySchema.index({ company: 1, nameLower: 1 }, { unique: true });

/** Serves the picker, which lists only what a product may actually be filed under. */
CategorySchema.index({ company: 1, isActive: 1, name: 1 });
