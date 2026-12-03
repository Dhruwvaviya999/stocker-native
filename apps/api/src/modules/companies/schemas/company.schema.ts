import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';

export const COMPANY_NAME_MAX_LENGTH = 120;
export const COMPANY_CODE_MIN_LENGTH = 2;
export const COMPANY_CODE_MAX_LENGTH = 12;

/**
 * Uppercase letters and digits only, starting with a letter. Short on purpose:
 * people type it on a phone at the start of every shift. Anchored, so the whole
 * value must match — this is also what the DTO validates against, keeping one
 * definition of a legal code.
 */
export const COMPANY_CODE_PATTERN = /^[A-Z][A-Z0-9]*$/;

/** The single definition of "the same company code". */
export function normalizeCompanyCode(code: string): string {
  return code.trim().toUpperCase();
}

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * A tenant. Every company-owned record in every future module carries this
 * document's `_id` in its own `company` field — see `docs/tenancy.md`.
 *
 * `code` is the ONE human-readable identifier (e.g. "STEP"): shown in the UI
 * and typed at login. It is never a foreign key — every reference to a company
 * is its `_id`, so a code could in principle change without breaking data.
 *
 * `name` is deliberately NOT unique. Two unrelated businesses may legitimately
 * both be called "Acme Trading", and rejecting the second one would be wrong.
 */
@Schema({
  timestamps: true,
  collection: 'companies',
  toJSON: { transform: toClientJson },
})
export class Company {
  @Prop({ type: String, required: true, trim: true, maxlength: COMPANY_NAME_MAX_LENGTH })
  name: string;

  /**
   * `uppercase: true` normalises on write, which is what makes the unique index
   * below behave case-insensitively without a collation. Reads go through
   * `normalizeCompanyCode` so lookups line up with what was stored.
   */
  @Prop({
    type: String,
    required: true,
    trim: true,
    uppercase: true,
    minlength: COMPANY_CODE_MIN_LENGTH,
    maxlength: COMPANY_CODE_MAX_LENGTH,
  })
  code: string;

  /**
   * A deactivated company is refused at the company-context guard, so every
   * company-scoped route stops working at once for every member. Suspending a
   * tenant is therefore one field, not a sweep through its memberships.
   */
  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  // Populated by `timestamps: true`. Declared without @Prop so they are visible
  // on CompanyDocument without SchemaFactory redefining paths Mongoose owns.
  createdAt: Date;
  updatedAt: Date;
}

export type CompanyDocument = HydratedDocument<Company>;

export const CompanySchema = SchemaFactory.createForClass(Company);

/**
 * Declared here rather than as `unique: true` on the @Prop so there is exactly
 * one index definition (Mongoose warns about duplicates when both are used).
 *
 * NOTE: `DatabaseModule` sets `autoIndex: false` in production, so this index is
 * built automatically in development only; a production database needs it
 * created out of band.
 */
CompanySchema.index({ code: 1 }, { unique: true });
