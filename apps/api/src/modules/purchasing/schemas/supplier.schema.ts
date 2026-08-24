import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

export const SUPPLIER_NAME_MAX_LENGTH = 120;
export const SUPPLIER_PERSON_MAX_LENGTH = 80;
export const SUPPLIER_PHONE_MAX_LENGTH = 30;
export const SUPPLIER_EMAIL_MAX_LENGTH = 160;
export const SUPPLIER_ADDRESS_MAX_LENGTH = 400;
export const SUPPLIER_NOTES_MAX_LENGTH = 1000;
export const SUPPLIER_DESIGNATION_MAX_LENGTH = 60;

/**
 * A cap, not a target. Enough for "the sales rep, their manager, and the
 * accounts contact" and far short of anything that would make the document
 * unwieldy — this is a purchasing system, not a CRM.
 */
export const MAX_SUPPLIER_CONTACTS = 10;

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * One named person at a supplier.
 *
 * EMBEDDED, and deliberately thin. The alternative — contacts as their own
 * collection with their own lifecycle — buys nothing here: nothing else in the
 * application references a contact, nobody searches across suppliers by contact,
 * and a purchase order is placed with a COMPANY rather than with a person. It
 * would be a join and a second set of tenant checks bought for no query.
 *
 * `_id: false` because these are values, not entities. Giving them ids would
 * invite an "update contact by id" endpoint, and the whole list is small enough
 * to send back whole.
 */
@Schema({ _id: false })
export class SupplierContact {
  @Prop({ type: String, required: true, trim: true, maxlength: SUPPLIER_PERSON_MAX_LENGTH })
  name: string;

  @Prop({ type: String, trim: true, maxlength: SUPPLIER_PHONE_MAX_LENGTH })
  phone?: string;

  @Prop({ type: String, trim: true, lowercase: true, maxlength: SUPPLIER_EMAIL_MAX_LENGTH })
  email?: string;

  /** "Sales manager", "Accounts". Free text — job titles do not enumerate. */
  @Prop({ type: String, trim: true, maxlength: SUPPLIER_DESIGNATION_MAX_LENGTH })
  designation?: string;
}

export const SupplierContactSchema = SchemaFactory.createForClass(SupplierContact);

/**
 * A business this company buys stock from.
 *
 * TENANT-OWNED, per `docs/tenancy.md`: `company` is present on every document
 * and every read and write filters on it. Two companies may both buy from "ABC
 * Footwear" and each keeps its own record — supplier names are unique WITHIN a
 * company, never globally.
 *
 * NEVER HARD-DELETED. A supplier named on a purchase order from two years ago
 * has to keep resolving, or that order becomes unreadable. `DELETE /suppliers/:id`
 * deactivates, exactly as it does throughout the catalog.
 *
 * @see docs/purchasing.md
 */
@Schema({
  timestamps: true,
  collection: 'suppliers',
  toJSON: { transform: toClientJson },
})
export class Supplier {
  /**
   * `SchemaTypes.ObjectId`, NOT `Types.ObjectId` — the latter is the BSON value
   * constructor, which Mongoose silently downgrades to `Mixed`, disabling
   * casting on every query against this path.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  /** Stored with the casing the user typed; matched case-insensitively below. */
  @Prop({ type: String, required: true, trim: true, maxlength: SUPPLIER_NAME_MAX_LENGTH })
  name: string;

  /**
   * The lowercase form of `name`, maintained by the service and used by the
   * unique index.
   *
   * A collation-based case-insensitive index would be the obvious alternative,
   * but a query without a matching collation silently stops using it — so the
   * normalisation lives in a real stored field, as it does for `Category.name`
   * and `User.email`.
   */
  @Prop({ type: String, required: true, trim: true, lowercase: true })
  nameLower: string;

  /**
   * The default person to call. Kept ALONGSIDE `contacts` rather than replaced
   * by it: most suppliers have exactly one contact, and forcing every one of
   * them through an array would make the common case the awkward one.
   */
  @Prop({ type: String, trim: true, maxlength: SUPPLIER_PERSON_MAX_LENGTH })
  contactPerson?: string;

  @Prop({ type: String, trim: true, maxlength: SUPPLIER_PHONE_MAX_LENGTH })
  phone?: string;

  @Prop({ type: String, trim: true, lowercase: true, maxlength: SUPPLIER_EMAIL_MAX_LENGTH })
  email?: string;

  @Prop({ type: String, trim: true, maxlength: SUPPLIER_ADDRESS_MAX_LENGTH })
  address?: string;

  @Prop({ type: String, trim: true, maxlength: SUPPLIER_NOTES_MAX_LENGTH })
  notes?: string;

  /** Additional named people. Optional, and usually empty. */
  @Prop({ type: [SupplierContactSchema], default: [] })
  contacts: SupplierContact[];

  /**
   * Deactivation, not deletion.
   *
   * An inactive supplier cannot take a NEW purchase order — that is the whole
   * point of deactivating one — but every existing order still resolves through
   * it, so the history stays readable.
   */
  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export type SupplierDocument = HydratedDocument<Supplier>;

export const SupplierSchema = SchemaFactory.createForClass(Supplier);

/* -------------------------------------------------------------------------- */
/* Indexes                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Unique PER COMPANY, not globally — two tenants may both buy from "ABC
 * Footwear", and refusing the second would be wrong.
 *
 * Leading field is `company`, so this index also serves the plain "suppliers of
 * this company" listing and the exact-name lookup the create path performs.
 *
 * NOTE: `DatabaseModule` sets `autoIndex: false` in production. Run
 * `pnpm --filter @stocker/api sync:indexes` after deploying.
 */
SupplierSchema.index({ company: 1, nameLower: 1 }, { unique: true });

/**
 * The supplier picker on the purchase-order form, which lists only suppliers an
 * order may actually be placed with, in name order.
 */
SupplierSchema.index({ company: 1, isActive: 1, name: 1 });
