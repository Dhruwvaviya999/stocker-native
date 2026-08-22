import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { HydratedDocument } from 'mongoose';

import { DEFAULT_PUBLIC_ROLE, UserRole } from '../enums/user-role.enum';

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
  @Prop({ type: String, required: true, trim: true, lowercase: true })
  email: string;

  /**
   * SECURITY: `select: false` means every ordinary query returns a user WITHOUT
   * the hash. Reading it requires an explicit `.select('+passwordHash')`, so a
   * leak has to be opted into rather than merely forgotten — which is why the
   * only caller that opts in is `findByEmailWithPassword`.
   */
  @Prop({ type: String, required: true, select: false })
  passwordHash: string;

  @Prop({ type: String, enum: Object.values(UserRole), default: DEFAULT_PUBLIC_ROLE })
  role: UserRole;

  /**
   * Checked on every authenticated request (the JWT strategy reloads the user
   * from MongoDB), so disabling an account takes effect immediately rather than
   * at access-token expiry.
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
UserSchema.index({ email: 1 }, { unique: true });
