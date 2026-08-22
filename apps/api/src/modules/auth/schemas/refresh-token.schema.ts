import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

/** Mongo removes a document the moment `expiresAt` is in the past. */
const TTL_EXPIRE_AFTER_SECONDS = 0;

/**
 * One row per issued refresh token.
 *
 * The raw token is never persisted — only its SHA-256 digest — so a dump of this
 * collection cannot be replayed against the API. Rotation writes a new row and
 * marks the old one revoked, which is what makes replay detectable at all: a
 * second presentation of an already-rotated token can only come from a copy.
 */
@Schema({ timestamps: true, collection: 'refresh_tokens' })
export class RefreshToken {
  /**
   * `SchemaTypes.ObjectId`, NOT `Types.ObjectId` — see the note on
   * CompanyMembership.user. The latter is the BSON value constructor, which
   * Mongoose does not accept as a schema type and silently downgrades to
   * `Mixed`, disabling casting on every query against this path.
   *
   * Phase 2 shipped with the wrong one. It never misbehaved because every
   * caller here passes an already-constructed ObjectId, so nothing needed
   * casting — but the path was unvalidated, and a string id would have matched
   * nothing.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, index: true })
  user: Types.ObjectId;

  /**
   * SHA-256 hex digest of the signed token — never the token itself.
   * `unique` already builds the index, so no separate `index: true` (Mongoose
   * warns about the duplicate declaration).
   */
  @Prop({ type: String, required: true, unique: true })
  tokenHash: string;

  /** JWT id claim, unique per issued token. */
  @Prop({ type: String, required: true })
  jti: string;

  /**
   * Every token descended from a single login shares one family, so detecting a
   * replay lets us revoke the whole lineage rather than a single row.
   */
  @Prop({ type: String, required: true, index: true })
  family: string;

  @Prop({ type: Date, required: true })
  expiresAt: Date;

  /** Set on rotation, logout or replay handling. Absent means "still usable". */
  @Prop({ type: Date })
  revokedAt?: Date;

  /** `tokenHash` of the successor issued when this token was rotated. */
  @Prop({ type: String })
  replacedBy?: string;
}

export type RefreshTokenDocument = HydratedDocument<RefreshToken>;

export const RefreshTokenSchema = SchemaFactory.createForClass(RefreshToken);

/**
 * TTL index. Every login adds a row and rotation adds one per refresh, so
 * without this the collection would grow without bound. `expireAfterSeconds: 0`
 * tells MongoDB to delete each document once its own `expiresAt` passes, which
 * bounds the collection to roughly the live tokens plus one reaper interval.
 */
RefreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: TTL_EXPIRE_AFTER_SECONDS });
