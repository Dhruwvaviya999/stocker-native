import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { CompanyRole, DEFAULT_COMPANY_ROLE } from '../enums/company-role.enum';

export const USERNAME_MAX_LENGTH = 32;

/** The single definition of "the same username". */
export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * The join between a user and a company, and the sole carrier of company-level
 * authority.
 *
 * Modelling this as its own collection rather than a `companyId` on the user is
 * the decision the rest of Phase 3 rests on. A field on the user answers "which
 * company?" — a question that stops having one answer as soon as somebody works
 * for two. A membership row answers "what is this person, in this company?",
 * which is the question authorisation actually asks, and it keeps answering it
 * when there are five rows.
 *
 * Every company-scoped request resolves exactly one of these documents (see
 * CompanyContextGuard) and derives its permissions from `role`.
 */
@Schema({
  timestamps: true,
  collection: 'company_memberships',
  toJSON: { transform: toClientJson },
})
export class CompanyMembership {
  /**
   * `SchemaTypes.ObjectId`, NOT `Types.ObjectId`.
   *
   * The two look interchangeable and are not. `Types.ObjectId` is the BSON
   * value constructor; Mongoose does not recognise it as a schema type
   * declaration and silently falls back to `Mixed`. A Mixed path does no
   * casting, so `find({ user: '65f...' })` with a string id would match
   * NOTHING while looking perfectly correct — and no error is ever raised.
   *
   * The TypeScript annotation stays `Types.ObjectId`, which is the runtime
   * value's type. Only the schema declaration differs.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true })
  user: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  @Prop({
    type: String,
    enum: Object.values(CompanyRole),
    required: true,
    default: DEFAULT_COMPANY_ROLE,
  })
  role: CompanyRole;

  /**
   * The login name INSIDE this company, e.g. `admin01`, `staff03`.
   *
   * On the membership rather than the user because it is a company-scoped
   * identity: unique per company, generated from the role the member was
   * created with (see `UsernameAllocator`), and meaningless outside the company
   * code it is typed next to. A person in two companies has two usernames.
   *
   * Never rewritten on a role change — `staff01` promoted to MANAGER keeps
   * signing in as `staff01`. Renaming a login under somebody is worse than a
   * name that no longer matches the role.
   */
  @Prop({
    type: String,
    required: true,
    trim: true,
    lowercase: true,
    maxlength: USERNAME_MAX_LENGTH,
  })
  username: string;

  /**
   * Revokes access without destroying the record.
   *
   * Checked on every company-scoped request, so deactivating a member takes
   * effect on their next call rather than when their access token expires.
   * Preferred over deletion for anyone who has ever acted in the company —
   * their history keeps pointing at a membership that still exists.
   */
  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  // Populated by `timestamps: true`.
  createdAt: Date;
  updatedAt: Date;
}

export type CompanyMembershipDocument = HydratedDocument<CompanyMembership>;

export const CompanyMembershipSchema = SchemaFactory.createForClass(CompanyMembership);

/**
 * One membership per user per company — the constraint that makes "the role of
 * this user in this company" a single, unambiguous value. Without it a second
 * row could contradict the first and the guard's answer would depend on which
 * one Mongo returned.
 *
 * This index also serves the guard's own lookup, which queries on exactly
 * `{ user, company }` for every company-scoped request.
 */
CompanyMembershipSchema.index({ user: 1, company: 1 }, { unique: true });

/** Serves the member list of one company (`GET /companies/:id/members`). */
CompanyMembershipSchema.index({ company: 1 });

/**
 * Usernames are unique per company, and this index is what serves company login
 * (`{ company, username }`). Partial so that memberships written before
 * usernames existed (no field at all) neither collide with each other nor block
 * the index build; `migrate:company-identity` back-fills them.
 */
CompanyMembershipSchema.index(
  { company: 1, username: 1 },
  { unique: true, partialFilterExpression: { username: { $type: 'string' } } },
);

/**
 * Serves "which companies does this user belong to?", which runs on every
 * `/auth/me` and therefore on every app launch.
 *
 * The compound index above cannot answer it: its leading field is `user`, so it
 * would serve a user-only query — but this one also filters on `isActive`, and
 * a dedicated index keeps that a pure index scan.
 */
CompanyMembershipSchema.index({ user: 1, isActive: 1 });
