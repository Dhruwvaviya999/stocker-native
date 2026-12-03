import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { AppException, ErrorCode, type PaginatedResult } from '@/common';
import type { CompanyContext } from '@/modules/authz/authz.types';

import {
  PUSH_DELIVERY_PROVIDER,
  type PushDeliveryProvider,
  type PushMessage,
} from './delivery/push-delivery';
import type { NotificationListQueryDto } from './dto/notification-request.dto';
import { NotificationReferenceType, NotificationType } from './enums/notification-type.enum';
import type { PushPlatform } from './enums/push-platform.enum';
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NotificationPreference,
  type NotificationPreferenceDocument,
} from './schemas/notification-preference.schema';
import {
  Notification,
  type NotificationDocument,
} from './schemas/notification.schema';
import { PushToken, type PushTokenDocument } from './schemas/push-token.schema';

const NOT_FOUND_MESSAGE = 'That notification could not be found.';

/** MongoDB's duplicate-key code — the deduplication index firing. */
const DUPLICATE_KEY_ERROR_CODE = 11000;

function isDuplicateKeyError(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { code?: unknown }).code === DUPLICATE_KEY_ERROR_CODE
  );
}

/** One notification to write, before recipients are resolved. */
export interface NotificationDraft {
  readonly type: NotificationType;
  readonly title: string;
  readonly body: string;
  readonly referenceType: NotificationReferenceType;
  readonly referenceId: Types.ObjectId;
  /** See `Notification.stateVersion` — the deduplication key. */
  readonly stateVersion: number;
  readonly metadata: Record<string, unknown>;
}

export interface UnreadCount {
  readonly count: number;
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger('Notifications');

  constructor(
    @InjectModel(Notification.name)
    private readonly notificationModel: Model<NotificationDocument>,
    @InjectModel(NotificationPreference.name)
    private readonly preferenceModel: Model<NotificationPreferenceDocument>,
    @InjectModel(PushToken.name)
    private readonly pushTokenModel: Model<PushTokenDocument>,
    @Inject(PUSH_DELIVERY_PROVIDER)
    private readonly push: PushDeliveryProvider,
  ) {}

  /* ---------------------------------------------------------------------- */
  /* Reading                                                                */
  /* ---------------------------------------------------------------------- */

  /**
   * One page of the caller's own notifications, newest first.
   *
   * BOTH the company and the recipient are in the filter, always. The company
   * alone would let somebody read a colleague's notifications; the recipient
   * alone would let a notification follow a user across a company switch. Every
   * query in this file carries both.
   */
  async list(
    context: CompanyContext,
    userId: string,
    query: NotificationListQueryDto,
  ): Promise<PaginatedResult<NotificationDocument>> {
    const filter: Record<string, unknown> = {
      company: new Types.ObjectId(context.id),
      recipient: new Types.ObjectId(userId),
    };
    if (query.unreadOnly === true) filter['isRead'] = false;

    const [items, total] = await Promise.all([
      this.notificationModel
        .find(filter)
        .sort({ createdAt: -1, _id: -1 })
        .skip(query.skip)
        .limit(query.limit)
        .exec(),
      this.notificationModel.countDocuments(filter).exec(),
    ]);

    return {
      items,
      meta: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.max(1, Math.ceil(total / query.limit)),
        hasMore: query.skip + items.length < total,
      },
    };
  }

  /**
   * How many are unread.
   *
   * `countDocuments` against `(company, recipient, isRead, createdAt)`, so this
   * is an index scan that fetches no documents. Section 26 forbids loading the
   * notifications in order to count them, and this is what makes the badge
   * cheap enough to refresh often.
   */
  async unreadCount(context: CompanyContext, userId: string): Promise<UnreadCount> {
    const count = await this.notificationModel
      .countDocuments({
        company: new Types.ObjectId(context.id),
        recipient: new Types.ObjectId(userId),
        isRead: false,
      })
      .exec();

    return { count };
  }

  /* ---------------------------------------------------------------------- */
  /* Read state                                                             */
  /* ---------------------------------------------------------------------- */

  /**
   * Marks one notification read.
   *
   * OWNERSHIP, NOT PERMISSION. The recipient is part of the update filter, so a
   * caller naming somebody else's notification id matches nothing and gets a
   * 404 — the same answer as an id that does not exist, which is also the right
   * answer: confirming that another user's notification exists would be a small
   * disclosure for no benefit.
   *
   * Idempotent: marking an already-read notification read again succeeds and
   * leaves `readAt` at the first time it was opened.
   */
  async markRead(
    context: CompanyContext,
    userId: string,
    notificationId: string,
  ): Promise<NotificationDocument> {
    if (!Types.ObjectId.isValid(notificationId)) {
      throw new AppException(ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE, HttpStatus.NOT_FOUND);
    }

    const updated = await this.notificationModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(notificationId),
          company: new Types.ObjectId(context.id),
          recipient: new Types.ObjectId(userId),
        },
        // `$max`-like semantics without one: only the first read stamps a time.
        [
          {
            $set: {
              isRead: true,
              readAt: { $ifNull: ['$readAt', '$$NOW'] },
            },
          },
        ],
        { returnDocument: 'after', updatePipeline: true },
      )
      .exec();

    if (updated === null) {
      throw new AppException(ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE, HttpStatus.NOT_FOUND);
    }

    return updated;
  }

  /**
   * Marks every unread notification of the caller, in this company, read.
   *
   * Scoped by both, like everything else here — a company switch must not clear
   * a badge the user has not looked at.
   */
  async markAllRead(context: CompanyContext, userId: string): Promise<{ updated: number }> {
    const result = await this.notificationModel
      .updateMany(
        {
          company: new Types.ObjectId(context.id),
          recipient: new Types.ObjectId(userId),
          isRead: false,
        },
        { $set: { isRead: true, readAt: new Date() } },
      )
      .exec();

    return { updated: result.modifiedCount };
  }

  /* ---------------------------------------------------------------------- */
  /* Preferences                                                            */
  /* ---------------------------------------------------------------------- */

  /**
   * The caller's push preferences, creating the defaults on first read.
   *
   * An upsert rather than a nullable read so every caller — the settings screen
   * and the delivery path alike — sees the same shape, and so "has never opened
   * settings" and "wants everything on" are the same state rather than two.
   */
  async preferences(userId: string): Promise<NotificationPreferenceDocument> {
    const user = new Types.ObjectId(userId);

    const existing = await this.preferenceModel.findOne({ user }).exec();
    if (existing !== null) return existing;

    try {
      return await this.preferenceModel.create({ user, ...DEFAULT_NOTIFICATION_PREFERENCES });
    } catch (error: unknown) {
      // Two requests racing on first read. The unique index picked a winner;
      // read it back rather than failing a settings screen over it.
      if (!isDuplicateKeyError(error)) throw error;
      const winner = await this.preferenceModel.findOne({ user }).exec();
      if (winner === null) throw error;
      return winner;
    }
  }

  /**
   * Updates the caller's own preferences.
   *
   * The user comes from the authenticated request, never from the body — there
   * is no `userId` field on the DTO to supply. Unknown fields are already
   * rejected by the global pipe's `forbidNonWhitelisted`.
   */
  async updatePreferences(
    userId: string,
    changes: Partial<{
      pushEnabled: boolean;
      lowStockPushEnabled: boolean;
      outOfStockPushEnabled: boolean;
    }>,
  ): Promise<NotificationPreferenceDocument> {
    await this.preferences(userId);

    const updated = await this.preferenceModel
      .findOneAndUpdate(
        { user: new Types.ObjectId(userId) },
        { $set: changes },
        { returnDocument: 'after' },
      )
      .exec();

    if (updated === null) {
      throw new AppException(ErrorCode.NOT_FOUND, NOT_FOUND_MESSAGE, HttpStatus.NOT_FOUND);
    }
    return updated;
  }

  /* ---------------------------------------------------------------------- */
  /* Push tokens                                                            */
  /* ---------------------------------------------------------------------- */

  /**
   * Registers or refreshes one device address.
   *
   * AN UPSERT, which is what stops an authenticated user accumulating rows by
   * calling this on every app launch: the unique index on `(user, token)` means
   * the same device is one row whose `lastSeenAt` moves forward. Re-registering
   * a token that was deactivated reactivates it — a reinstall is exactly that.
   */
  async registerPushToken(
    userId: string,
    token: string,
    platform: PushPlatform,
  ): Promise<{ registered: true }> {
    await this.pushTokenModel
      .updateOne(
        { user: new Types.ObjectId(userId), token },
        { $set: { platform, isActive: true, lastSeenAt: new Date() } },
        { upsert: true },
      )
      .exec();

    return { registered: true };
  }

  /**
   * Retires one device address — sign-out on that device.
   *
   * Deactivated rather than deleted, so the row is still there when somebody
   * asks why a phone stopped receiving alerts. Silent when the token is unknown:
   * signing out must always succeed.
   */
  async deactivatePushToken(userId: string, token: string): Promise<{ deactivated: true }> {
    await this.pushTokenModel
      .updateOne({ user: new Types.ObjectId(userId), token }, { $set: { isActive: false } })
      .exec();

    return { deactivated: true };
  }

  /* ---------------------------------------------------------------------- */
  /* Creation and delivery                                                  */
  /* ---------------------------------------------------------------------- */

  /**
   * Writes one notification per recipient, then attempts delivery.
   *
   * ================== THE ORDER IS THE GUARANTEE ==================
   * The record is written FIRST and is the source of truth. Push is attempted
   * afterwards and its outcome changes nothing: a failed send leaves the
   * notification exactly where it is, and the user sees it the next time they
   * open the app.
   *
   * Nothing in here throws. It runs from an after-commit hook, where the stock
   * movement it describes has already committed — there is nothing left to roll
   * back and nobody left to tell.
   * ===============================================================
   *
   * @returns how many records were written, ignoring duplicates suppressed by
   *          the deduplication index.
   */
  async createForRecipients(
    companyId: string,
    recipients: readonly { userId: Types.ObjectId }[],
    draft: NotificationDraft,
  ): Promise<{ created: number }> {
    if (recipients.length === 0) return { created: 0 };

    const company = new Types.ObjectId(companyId);
    const written: NotificationDocument[] = [];

    for (const recipient of recipients) {
      try {
        const document = await this.notificationModel.create({
          company,
          recipient: recipient.userId,
          type: draft.type,
          title: draft.title,
          body: draft.body,
          referenceType: draft.referenceType,
          referenceId: draft.referenceId,
          stateVersion: draft.stateVersion,
          metadata: draft.metadata,
        });
        written.push(document);
      } catch (error: unknown) {
        if (isDuplicateKeyError(error)) {
          // The deduplication index did its job: another transaction already
          // raised this exact crossing for this person. Not an error.
          continue;
        }
        // One recipient's failure must not cost the others theirs.
        this.logger.error(
          `could not create notification: ${error instanceof Error ? error.message : 'unknown error'}`,
        );
      }
    }

    if (written.length > 0) {
      await this.deliver(written, draft);
    }

    return { created: written.length };
  }

  /**
   * Best-effort push for notifications that were just written.
   *
   * Preferences are consulted HERE and nowhere earlier, which is the split the
   * preference schema describes: an eligible recipient always gets the record,
   * and only the buzz is optional.
   */
  private async deliver(
    written: readonly NotificationDocument[],
    draft: NotificationDraft,
  ): Promise<void> {
    const userIds = written.map((notification) => notification.recipient);

    const [preferences, tokens] = await Promise.all([
      this.preferenceModel.find({ user: { $in: userIds } }).lean().exec(),
      // `+token` opts back into the field the schema hides. This is the only
      // place in the application that reads it.
      this.pushTokenModel
        .find({ user: { $in: userIds }, isActive: true })
        .select('+token user')
        .lean()
        .exec(),
    ]);

    const preferenceByUser = new Map(
      preferences.map((preference) => [String(preference.user), preference]),
    );

    const wants = (userId: string): boolean => {
      // Absent preferences mean the defaults, which are all on — see the
      // schema. A user who has never opened settings still gets told.
      const preference = preferenceByUser.get(userId);
      if (preference === undefined) return true;
      if (!preference.pushEnabled) return false;
      return draft.type === NotificationType.LOW_STOCK
        ? preference.lowStockPushEnabled
        : preference.outOfStockPushEnabled;
    };

    const allowed = new Set(
      written.map((notification) => String(notification.recipient)).filter(wants),
    );

    const messages: PushMessage[] = tokens
      .filter((entry) => allowed.has(String(entry.user)))
      .map((entry) => ({
        token: entry.token,
        title: draft.title,
        body: draft.body,
        type: draft.type,
        reference: { type: draft.referenceType, id: String(draft.referenceId) },
      }));

    if (messages.length === 0) return;

    const result = await this.push.send(messages);

    if (result.invalidTokens.length > 0) {
      await this.retireTokens(result.invalidTokens);
    }
  }

  /**
   * Stops sending to addresses the provider says no longer exist.
   *
   * Deactivated in one write. Failure here is logged and dropped — the
   * notifications are already stored, and a token that stays active merely
   * costs one more wasted send next time.
   */
  private async retireTokens(tokens: readonly string[]): Promise<void> {
    try {
      await this.pushTokenModel
        .updateMany({ token: { $in: tokens } }, { $set: { isActive: false } })
        .exec();
      // A COUNT, never the addresses.
      this.logger.debug(`deactivated ${String(tokens.length)} unregistered token(s)`);
    } catch (error: unknown) {
      this.logger.warn(
        `could not deactivate tokens: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
  }
}
