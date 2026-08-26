import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import {
  NotificationReferenceType,
  NotificationType,
} from '../enums/notification-type.enum';

export const NOTIFICATION_TITLE_MAX_LENGTH = 120;
export const NOTIFICATION_BODY_MAX_LENGTH = 500;

function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * The operational facts a stock alert carries.
 *
 * A NARROW, TYPED shape rather than a free `Mixed` bag, and that is the point:
 * `metadata` is the field where raw database documents end up when nobody
 * decides what belongs there. Every property below is something the
 * notification list actually renders or the client needs to navigate.
 */
@Schema({ _id: false })
export class NotificationMetadata {
  @Prop({ type: Number, required: false })
  quantity?: number;

  @Prop({ type: Number, required: false })
  reorderPoint?: number;

  @Prop({ type: Number, required: false })
  reorderTarget?: number;

  /** `max(reorderTarget - quantity, 0)`. A recommendation; nothing acts on it. */
  @Prop({ type: Number, required: false })
  suggestedReplenishment?: number;

  @Prop({ type: String, required: false })
  location?: string;

  /** The variant, so the client can prefill a purchase without a second lookup. */
  @Prop({ type: SchemaTypes.ObjectId, required: false })
  variant?: Types.ObjectId;
}

export const NotificationMetadataSchema = SchemaFactory.createForClass(NotificationMetadata);

/**
 * One notification, for one person, in one company.
 *
 * PER RECIPIENT, not per event. A low-stock crossing that concerns three
 * managers writes three documents. That costs a little space and buys
 * everything else: read state is per person without a join table, the unread
 * count is one indexed count, and marking one read cannot affect anybody else.
 * A shared event document with a `readBy` array would make the unread count a
 * scan and the read operation a race.
 *
 * @see docs/notifications.md
 */
@Schema({
  timestamps: true,
  collection: 'notifications',
  toJSON: { transform: toClientJson },
})
export class Notification {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  /** The user this copy belongs to. Server-decided; never client-supplied. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true })
  recipient: Types.ObjectId;

  @Prop({ type: String, enum: Object.values(NotificationType), required: true })
  type: NotificationType;

  @Prop({ type: String, required: true, maxlength: NOTIFICATION_TITLE_MAX_LENGTH })
  title: string;

  @Prop({ type: String, required: true, maxlength: NOTIFICATION_BODY_MAX_LENGTH })
  body: string;

  @Prop({ type: Boolean, required: true, default: false })
  isRead: boolean;

  @Prop({ type: Date, required: false })
  readAt?: Date;

  @Prop({ type: String, enum: Object.values(NotificationReferenceType), required: false })
  referenceType?: NotificationReferenceType;

  @Prop({ type: SchemaTypes.ObjectId, required: false })
  referenceId?: Types.ObjectId;

  @Prop({ type: NotificationMetadataSchema, required: false })
  metadata?: NotificationMetadata;

  /**
   * The stock-state version this notification was raised for.
   *
   * ================= THE DEDUPLICATION KEY =================
   * Not a timestamp, and the difference matters. `stateVersion` is incremented
   * by the same atomic database operation that changes the stock state, so it
   * identifies a CROSSING rather than a moment: twenty mutations that never
   * leave LOW share one version, and `NORMAL -> LOW -> NORMAL -> LOW` produces
   * two different ones.
   *
   * Combined with the unique index below, two concurrent transactions that both
   * believe they crossed the threshold produce one insert and one harmless
   * duplicate-key error — rather than two identical alerts.
   * =========================================================
   */
  @Prop({ type: Number, required: false })
  stateVersion?: number;

  createdAt: Date;
  updatedAt: Date;
}

export type NotificationDocument = HydratedDocument<Notification>;

export const NotificationSchema = SchemaFactory.createForClass(Notification);

/* -------------------------------------------------------------------------- */
/* Indexes — one per query this module actually makes.                        */
/* -------------------------------------------------------------------------- */

/**
 * The notification list: "my notifications in this company, newest first".
 *
 * The only unfiltered read the centre performs, and the sort is served by the
 * index rather than by an in-memory sort of everything the match returned.
 */
NotificationSchema.index({ company: 1, recipient: 1, createdAt: -1 });

/**
 * The unread count and the "Unread" filter.
 *
 * `isRead` before `createdAt` so the count is a pure index scan with no
 * documents fetched — section 26 requires the count not to load the
 * notifications in order to count them, and this is what makes that true.
 */
NotificationSchema.index({ company: 1, recipient: 1, isRead: 1, createdAt: -1 });

/**
 * THE DEDUPLICATION GUARANTEE, and the reason it is a UNIQUE index rather than
 * a check in application code.
 *
 * A check-then-insert has a window. Two transactions crossing the same
 * threshold concurrently would both find no existing notification and both
 * write one. The index makes the second insert fail, which is the only version
 * of this rule that holds under concurrency.
 *
 * `partialFilterExpression` keeps it out of the way of any future notification
 * type that has no reference or no state version — a partial index only
 * constrains the documents it covers.
 */
NotificationSchema.index(
  { company: 1, recipient: 1, referenceId: 1, stateVersion: 1, type: 1 },
  {
    unique: true,
    partialFilterExpression: {
      referenceId: { $exists: true },
      stateVersion: { $exists: true },
    },
  },
);
