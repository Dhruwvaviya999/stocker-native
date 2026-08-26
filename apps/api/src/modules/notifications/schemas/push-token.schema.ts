import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { PushPlatform } from '../enums/push-platform.enum';

/** `ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]` or `ExpoPushToken[...]`. */
export const EXPO_PUSH_TOKEN_PATTERN = /^Expo(nent)?PushToken\[[A-Za-z0-9._-]{1,128}\]$/;

export const PUSH_TOKEN_MAX_LENGTH = 200;

/**
 * A token is a delivery ADDRESS, not a credential — anybody holding it can send
 * that device a notification through Expo. So it is never returned by an
 * endpoint and never written to a log; see `describeToken`.
 */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, token: _token, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * Where one user's device can be reached.
 *
 * SCOPED TO THE USER, NOT THE COMPANY, and that is a deliberate decision worth
 * stating. A device belongs to a person, and a person may work in several
 * companies from the same phone. Keying tokens by company would mean the same
 * device registered several times, receiving duplicate pushes for whichever
 * company happened to be active, and going stale in every company but the one
 * the user last opened.
 *
 * The COMPANY still decides what gets sent: recipients are resolved from
 * memberships, and only then are that user's tokens looked up. Tenant isolation
 * lives in the recipient query, not in the address book.
 *
 * @see docs/notifications.md
 */
@Schema({
  timestamps: true,
  collection: 'push_tokens',
  toJSON: { transform: toClientJson },
})
export class PushToken {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true })
  user: Types.ObjectId;

  /**
   * The Expo push token.
   *
   * `select: false` for the same reason `User.passwordHash` has it: reading it
   * must be an explicit act. The only caller that opts in is the delivery
   * service, immediately before sending.
   */
  @Prop({
    type: String,
    required: true,
    maxlength: PUSH_TOKEN_MAX_LENGTH,
    select: false,
  })
  token: string;

  @Prop({ type: String, enum: Object.values(PushPlatform), required: true })
  platform: PushPlatform;

  /**
   * Set to false when Expo reports the token as unregistered.
   *
   * Deactivated rather than deleted: a device that reinstalls gets a new token
   * and re-registers, and keeping the old row means the history of what was
   * tried is still there when somebody asks why a phone stopped getting alerts.
   */
  @Prop({ type: Boolean, required: true, default: true })
  isActive: boolean;

  /** Refreshed on every registration, so a stale device is identifiable. */
  @Prop({ type: Date, required: true, default: () => new Date() })
  lastSeenAt: Date;

  createdAt: Date;
  updatedAt: Date;
}

export type PushTokenDocument = HydratedDocument<PushToken>;

export const PushTokenSchema = SchemaFactory.createForClass(PushToken);

/**
 * One row per user per token.
 *
 * The deduplication section of the brief asks that an authenticated user not be
 * able to create unlimited duplicate tokens; this is what makes registration an
 * upsert rather than an insert. Re-registering the same device updates
 * `lastSeenAt` and leaves one row.
 *
 * Scoped by user rather than global because the same physical device shared by
 * two people legitimately produces the same Expo token for both accounts.
 */
PushTokenSchema.index({ user: 1, token: 1 }, { unique: true });

/** The delivery query: "every live address for these users". */
PushTokenSchema.index({ user: 1, isActive: 1 });

/**
 * Describes a token for a log line WITHOUT reproducing it.
 *
 * Section 48 forbids logging a raw token. A length and a short suffix are
 * enough to tell two tokens apart while debugging and are useless for sending
 * anything.
 */
export function describeToken(token: string): string {
  return `…${token.slice(-6)} (${String(token.length)} chars)`;
}
