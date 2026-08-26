import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, user: _user, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * What one person wants PUSHED to their phone.
 *
 * ================= WHAT A PREFERENCE CAN AND CANNOT DO =================
 * It controls DELIVERY, never the record. An eligible recipient always gets the
 * in-app notification; the preference decides whether their phone also buzzes.
 *
 * That split is the whole design. If a preference suppressed the record, a
 * manager who turned pushes off during a holiday would come back to a
 * notification centre that had quietly lost a fortnight of stock alerts, with
 * no way to tell that anything had been missed. Turning off a buzz should not
 * delete history.
 * =======================================================================
 *
 * PER USER, not per user-and-company. The brief asks for the simple version and
 * it is also the right one: the company decides WHO is eligible, through roles;
 * the person decides whether they want their phone to ring. Splitting the
 * preference by company would ask somebody to configure the same answer once
 * per tenant they work in.
 */
@Schema({
  timestamps: true,
  collection: 'notification_preferences',
  toJSON: { transform: toClientJson },
})
export class NotificationPreference {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true, unique: true })
  user: Types.ObjectId;

  /**
   * The master switch. Off means no push of any kind, whatever the two below
   * say — kept separate so turning everything off and back on does not lose
   * which individual alerts somebody had chosen.
   */
  @Prop({ type: Boolean, required: true, default: true })
  pushEnabled: boolean;

  @Prop({ type: Boolean, required: true, default: true })
  lowStockPushEnabled: boolean;

  @Prop({ type: Boolean, required: true, default: true })
  outOfStockPushEnabled: boolean;

  createdAt: Date;
  updatedAt: Date;
}

export type NotificationPreferenceDocument = HydratedDocument<NotificationPreference>;

export const NotificationPreferenceSchema =
  SchemaFactory.createForClass(NotificationPreference);

/**
 * The defaults a user who has never opened the settings screen gets.
 *
 * ON, all of them. Somebody eligible to be told a shelf is empty wants to be
 * told the first time it happens, not after they discover a settings page they
 * had no reason to look for. The cost of being wrong in this direction is one
 * notification and a toggle; the cost of the other direction is a stockout
 * nobody heard about.
 */
export const DEFAULT_NOTIFICATION_PREFERENCES = {
  pushEnabled: true,
  lowStockPushEnabled: true,
  outOfStockPushEnabled: true,
} as const;
