import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';

import { DEFAULT_GLOBAL_ROLE, GlobalRole } from '../enums/global-role.enum';

/** Generous but bounded, so a name can never be used as unbounded storage. */
export const USER_NAME_MAX_LENGTH = 120;

/**
 * Last-resort scrubber for anything that serialises a hydrated document
 * directly (an accidental `res.json(userDoc)`, a logger that stringifies its
 * argument) instead of going through `toAuthUser`. `select: false` on
 * `passwordHash` is the primary defence; this is belt-and-braces for the paths
 * that bypass the query layer. It also renames `_id` to the `id` the wire
 * contract uses, and drops the Mongoose version key.
 */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  // Rest-destructuring rather than `delete`: the discarded siblings never end up
  // on the returned object, so a later edit cannot accidentally re-add them.
  const { _id, __v: _version, passwordHash: _passwordHash, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

@Schema({
  timestamps: true,
  collection: 'users',
  toJSON: { transform: toClientJson },
})
export class User {
  @Prop({ type: String, required: true, trim: true, maxlength: USER_NAME_MAX_LENGTH })
  name: string;

  /**
   * `lowercase: true` normalises on every write, which is what makes the unique
   * index below behave case-insensitively. The alternative — a case-insensitive
   * collation on the index — interacts badly with index selection (a query
   * without a matching collation silently stops using the index), so the value
   * is normalised on the way in instead. `UsersService.normalizeEmail` applies
   * the same rule to reads so lookups line up with what was stored.
   */
  @Prop({ type: String, required: false, trim: true, lowercase: true })
  email?: string;

  /**
   * Login name for the PLATFORM login (`POST /auth/platform/login`) only.
   *
   * Company users never use this: their username lives on the membership,
   * because it is unique per company rather than globally. Only SUPER_ADMIN
   * accounts are expected to carry one, and the platform login accepts it or
   * the email interchangeably.
   */
  @Prop({ type: String, required: false, trim: true, lowercase: true })
  platformUsername?: string;

  /**
   * SECURITY: `select: false` means every ordinary query returns a user WITHOUT
   * the hash. Reading it requires an explicit `.select('+passwordHash')`, so a
   * leak has to be opted into rather than merely forgotten — which is why the
   * only callers that opt in are the `*WithPassword` reads in UsersService.
   */
  @Prop({ type: String, required: true, select: false })
  passwordHash: string;

  /**
   * PLATFORM authority only — see {@link GlobalRole}.
   *
   * Phase 2 stored a single `role` here carrying ADMIN/MANAGER/STAFF as well.
   * Phase 3 moved those to `CompanyMembership.role`, because a user who belongs
   * to two companies has no single role. This field now answers one narrower
   * question: is this account a platform operator?
   *
   * MIGRATION: existing Phase 2 documents have `role`, not `globalRole`. The
   * default below means they read back as MEMBER, which is the correct and safe
   * outcome — nobody is silently promoted. `pnpm migrate:phase3` removes the
   * dead `role` field; see `scripts/migrate-phase3.ts`.
   */
  @Prop({ type: String, enum: Object.values(GlobalRole), default: DEFAULT_GLOBAL_ROLE })
  globalRole: GlobalRole;

  /**
   * Checked on every authenticated request (the JWT strategy reloads the user
   * from MongoDB), so disabling an account takes effect immediately rather than
   * at access-token expiry.
   *
   * Distinct from `CompanyMembership.isActive`: this disables the account
   * everywhere, that one revokes access to a single company.
   */
  @Prop({ type: Boolean, default: true })
  isActive: boolean;

  @Prop({ type: Date, required: false })
  lastLoginAt?: Date;

  // Populated by `timestamps: true`. Declared without @Prop so they are visible
  // on UserDocument without SchemaFactory redefining paths Mongoose owns.
  createdAt: Date;
  updatedAt: Date;
}

export type UserDocument = HydratedDocument<User>;

export const UserSchema = SchemaFactory.createForClass(User);

/**
 * Declared here rather than as `unique: true` on the @Prop so there is exactly
 * one index definition (Mongoose warns about duplicates when both are used).
 *
 * NOTE: `DatabaseModule` sets `autoIndex: false` in production, so this index is
 * built automatically in development only; a production database needs it
 * created out of band.
 */
UserSchema.index(
  { email: 1 },
  // Partial: email is optional for company users, and a plain unique index
  // would let only ONE user exist without an email.
  { unique: true, partialFilterExpression: { email: { $type: 'string' } } },
);

UserSchema.index(
  { platformUsername: 1 },
  { unique: true, partialFilterExpression: { platformUsername: { $type: 'string' } } },
);
