import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';

export const COMPANY_NAME_MAX_LENGTH = 120;
export const COMPANY_SLUG_MAX_LENGTH = 60;
export const COMPANY_SLUG_MIN_LENGTH = 2;

/**
 * Lowercase letters, digits and single inner hyphens. Anchored, so the whole
 * value must match — this is also what the DTO validates against, keeping one
 * definition of a legal slug.
 */
export const COMPANY_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * A tenant. Every company-owned record in every future module carries this
 * document's `_id` in its own `company` field — see `docs/tenancy.md`.
 *
 * ONE human-readable identifier, not two. Phase 3's brief floated both a `slug`
 * and a `code`; they would have been the same thing under two names, and two
 * unique identifiers for one row is two chances for them to disagree. The slug
 * is it: unique, URL-safe, and stable.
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
   * Stable, unique, human-readable identifier.
   *
   * `lowercase: true` normalises on write, which is what makes the unique index
   * below behave case-insensitively without a collation. `CompaniesService`
   * applies the same normalisation to reads so lookups line up with what was
   * stored.
   */
  @Prop({
    type: String,
    required: true,
    trim: true,
    lowercase: true,
    minlength: COMPANY_SLUG_MIN_LENGTH,
    maxlength: COMPANY_SLUG_MAX_LENGTH,
  })
  slug: string;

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
CompanySchema.index({ slug: 1 }, { unique: true });
