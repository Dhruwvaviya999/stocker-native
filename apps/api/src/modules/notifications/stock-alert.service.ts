import { Injectable, Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import {
  NotificationReferenceType,
  NotificationType,
} from './enums/notification-type.enum';
import { NotificationRecipientsService } from './notification-recipients.service';
import { NotificationsService } from './notifications.service';

/**
 * One stock position crossing a boundary, described without importing anything
 * from the inventory module.
 *
 * A PLAIN INTERFACE on purpose. Inventory must not depend on notifications —
 * the dependency runs the other way, exactly as it does for purchasing and
 * sales — and a shared document type would couple them. The write service
 * fills this in from the document its atomic update returned.
 */
export interface StockTransition {
  readonly companyId: string;
  readonly inventoryId: string;
  readonly variantId: string;
  readonly location: string;
  readonly quantity: number;
  readonly reorderPoint: number | null;
  readonly reorderTarget: number | null;
  readonly suggestedReplenishment: number | null;
  /** See `Inventory.stateVersion`. Identifies the crossing, not the moment. */
  readonly stateVersion: number;
  /** Which alert this crossing warrants. Decided by the inventory module. */
  readonly type: NotificationType;
  /** For the notification title: "Nike Air Max · 9 / Black". */
  readonly label: string;
}

const LOCATION_LABEL: Readonly<Record<string, string>> = {
  SHOP: 'Shop',
  GODOWN: 'Godown',
};

@Injectable()
export class StockAlertService {
  private readonly logger = new Logger('StockAlert');

  constructor(
    private readonly notifications: NotificationsService,
    private readonly recipients: NotificationRecipientsService,
  ) {}

  /**
   * Turns one crossing into notifications.
   *
   * ================== WHERE THIS RUNS, AND WHY ==================
   * From an after-commit hook, never inside the transaction. The stock movement
   * has already committed by the time this is called, which is the entire
   * point: nothing here can fail a sale, a receipt or an adjustment. The worst
   * outcome available to this method is that a notification is not written.
   *
   * It therefore never throws. Every failure is logged and swallowed.
   * ==============================================================
   */
  async announce(transition: StockTransition): Promise<void> {
    try {
      const recipients = await this.recipients.forCompany(transition.companyId);
      if (recipients.length === 0) return;

      await this.notifications.createForRecipients(transition.companyId, recipients, {
        type: transition.type,
        title: this.title(transition),
        body: this.body(transition),
        referenceType: NotificationReferenceType.INVENTORY,
        referenceId: new Types.ObjectId(transition.inventoryId),
        stateVersion: transition.stateVersion,
        metadata: {
          quantity: transition.quantity,
          ...(transition.reorderPoint === null ? {} : { reorderPoint: transition.reorderPoint }),
          ...(transition.reorderTarget === null
            ? {}
            : { reorderTarget: transition.reorderTarget }),
          ...(transition.suggestedReplenishment === null
            ? {}
            : { suggestedReplenishment: transition.suggestedReplenishment }),
          location: transition.location,
          variant: new Types.ObjectId(transition.variantId),
        },
      });
    } catch (error: unknown) {
      this.logger.error(
        `could not announce a stock transition: ${
          error instanceof Error ? error.message : 'unknown error'
        }`,
      );
    }
  }

  /**
   * The one line a phone shows on a locked screen.
   *
   * The PRODUCT first, because that is what somebody recognises, and the state
   * as a short prefix rather than a sentence — there is no room for a sentence,
   * and "Out of stock" in front of a name reads at a glance.
   */
  private title(transition: StockTransition): string {
    const prefix =
      transition.type === NotificationType.OUT_OF_STOCK ? 'Out of stock' : 'Low stock';
    return `${prefix}: ${transition.label}`;
  }

  /**
   * The operational detail, in the order somebody needs it.
   *
   * Where it is, how many are left, and what to do about it. No ids, no
   * database fields, no raw documents — everything here is something a person
   * reads and acts on. The suggestion is omitted entirely when no reorder
   * target is configured, rather than shown as a zero that looks like advice.
   */
  private body(transition: StockTransition): string {
    const where = LOCATION_LABEL[transition.location] ?? transition.location;
    const parts = [`${where} · ${String(transition.quantity)} available`];

    if (transition.reorderPoint !== null) {
      parts.push(`reorder at ${String(transition.reorderPoint)}`);
    }
    if (transition.suggestedReplenishment !== null && transition.suggestedReplenishment > 0) {
      parts.push(`suggested +${String(transition.suggestedReplenishment)}`);
    }

    return parts.join(' · ');
  }
}
