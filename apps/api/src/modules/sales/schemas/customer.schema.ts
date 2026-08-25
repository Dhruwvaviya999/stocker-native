import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

export const CUSTOMER_NAME_MAX_LENGTH = 120;
export const CUSTOMER_PHONE_MAX_LENGTH = 30;
export const CUSTOMER_EMAIL_MAX_LENGTH = 160;
export const CUSTOMER_ADDRESS_MAX_LENGTH = 400;
export const CUSTOMER_NOTES_MAX_LENGTH = 1000;

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * Somebody this company sells to.
 *
 * TENANT-OWNED, per `docs/tenancy.md`: `company` is on every document and every
 * read and write filters on it.
 *
 * NAMES ARE NOT UNIQUE, and that is a deliberate difference from Supplier. Two
 * real customers are called Rajesh Kumar; refusing the second would be wrong,
 * and merging them would be worse. A supplier list is a short, curated set of
 * businesses where a duplicate is almost always a mistake; a customer list is
 * an open-ended record of people, where duplicates are simply life. Phone and
 * email are not unique either, for the same reason — a family shares a number.
 *
 * NEVER HARD-DELETED. A customer named on a sale from last year has to keep
 * resolving, or that sale becomes unreadable. `DELETE /customers/:id`
 * deactivates, exactly as it does for suppliers and the catalog.
 *
 * DELIBERATELY NOT A CRM. No loyalty points, no segments, no marketing
 * preferences, no pipeline. This is the minimum needed to say who bought
 * something and how to reach them.
 *
 * @see docs/sales.md
 */
@Schema({
  timestamps: true,
  collection: 'customers',
  toJSON: { transform: toClientJson },
})
export class Customer {
  /**
   * `SchemaTypes.ObjectId`, NOT `Types.ObjectId` — the latter is the BSON value
   * constructor, which Mongoose silently downgrades to `Mixed`, disabling
   * casting on every query against this path.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  /** Stored with the casing the user typed; matched case-insensitively below. */
  @Prop({ type: String, required: true, trim: true, maxlength: CUSTOMER_NAME_MAX_LENGTH })
  name: string;

  /**
   * The lowercase form of `name`, maintained by the service.
   *
   * Used for SORTING and case-insensitive search, NOT for uniqueness — there is
   * no unique index on it. It exists so "rajesh" finds "Rajesh" without a
   * collation that a query could forget to apply.
   */
  @Prop({ type: String, required: true, trim: true, lowercase: true })
  nameLower: string;

  @Prop({ type: String, trim: true, maxlength: CUSTOMER_PHONE_MAX_LENGTH })
  phone?: string;

  @Prop({ type: String, trim: true, lowercase: true, maxlength: CUSTOMER_EMAIL_MAX_LENGTH })
  email?: string;

  @Prop({ type: String, trim: true, maxlength: CUSTOMER_ADDRESS_MAX_LENGTH })
  address?: string;

  @Prop({ type: String, trim: true, maxlength: CUSTOMER_NOTES_MAX_LENGTH })
  notes?: string;

  /**
   * Deactivation, not deletion.
   *
   * An inactive customer cannot be put on a NEW sale — that is the point of
   * deactivating one — but every existing sale still resolves through them, so
   * the history stays readable.
   */
  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export type CustomerDocument = HydratedDocument<Customer>;

export const CustomerSchema = SchemaFactory.createForClass(Customer);

/* -------------------------------------------------------------------------- */
/* Indexes                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The default list and the name search, in name order.
 *
 * NOT UNIQUE — see the class comment. Leading field is `company`, so this also
 * serves the plain "customers of this company" listing.
 *
 * NOTE: `DatabaseModule` sets `autoIndex: false` in production. Run
 * `pnpm --filter @stocker/api sync:indexes` after deploying.
 */
CustomerSchema.index({ company: 1, nameLower: 1 });

/**
 * "Who is this number?" — the lookup somebody does with a phone ringing, and
 * the reason phone is searchable at all. Sparse: plenty of walk-in records
 * never capture one, and indexing their absence would cost writes for nothing.
 */
CustomerSchema.index({ company: 1, phone: 1 }, { sparse: true });

/** Same reasoning for email. */
CustomerSchema.index({ company: 1, email: 1 }, { sparse: true });

/** The customer picker on the sale form, which offers only active customers. */
CustomerSchema.index({ company: 1, isActive: 1, nameLower: 1 });

/**
 * WHEN A CUSTOMER WAS FIRST RECORDED. Added by Phase 8 for "new customers".
 *
 * The only collection in the reporting set that had no date index at all — every
 * other one already carried `{company, createdAt}` — so counting the customers
 * added this month was a full scan of the tenant's customer list.
 *
 * Descending to match the convention everywhere else, which also lets a future
 * "newest customers" list read straight off the index with no sort stage.
 *
 * Serves: the new-customers KPI on the dashboard and the customer report.
 */
CustomerSchema.index({ company: 1, createdAt: -1 });
