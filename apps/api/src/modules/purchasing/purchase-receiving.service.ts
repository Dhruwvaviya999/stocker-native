import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { Model, Types, type ClientSession } from 'mongoose';

import { AppException, ErrorCode, paginate, type PaginatedResult } from '@/common';
import { AuditService, auditText } from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { MovementReferenceType } from '@/modules/inventory/enums/movement-type.enum';
import { InventoryWriteService } from '@/modules/inventory/inventory-write.service';
import type { InventoryMovementDocument } from '@/modules/inventory/schemas/inventory-movement.schema';
import type { InventoryDocument } from '@/modules/inventory/schemas/inventory.schema';
import { TransactionService } from '@/modules/inventory/transaction.service';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import type { ReceiptQueryDto, ReceivePurchaseOrderDto } from './dto/purchasing-request.dto';
import {
  deriveStatus,
  PURCHASE_ORDER_STATUS_LABEL,
  RECEIVABLE_STATUSES,
} from './enums/purchase-order-status.enum';
import {
  PurchaseOrder,
  type PurchaseOrderDocument,
  type PurchaseOrderItem,
} from './schemas/purchase-order.schema';
import {
  PurchaseReceipt,
  receiptMovementKey,
  type PurchaseReceiptDocument,
  type PurchaseReceiptLine,
} from './schemas/purchase-receipt.schema';

const DUPLICATE_KEY_ERROR_CODE = 11000;

const KEY_REUSED_MESSAGE =
  'This idempotency key was already used for a different receipt. Use a new key.';

/** What a receive produced, as documents. The controller projects. */
export interface ReceivingOutcome {
  receipt: PurchaseReceiptDocument;
  order: PurchaseOrderDocument;
  inventory: InventoryDocument[];
  movements: InventoryMovementDocument[];
  /** True when the key had been seen and NOTHING was applied. */
  replayed: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Whether a duplicate-key error came from THIS specific index.
 *
 * A blanket `code === 11000` is not good enough inside the receiving
 * transaction, which can raise a duplicate from at least three unique indexes:
 * the receipt's idempotency key, the ledger's `(company, idempotencyKey, type)`,
 * and inventory's `(company, variant, location)` during an upsert race. Only the
 * first means "somebody already did this, replay it"; treating the other two the
 * same way would report a genuine failure as a successful replay.
 */
function isDuplicateKeyOn(value: unknown, fields: readonly string[]): boolean {
  if (!isRecord(value) || value['code'] !== DUPLICATE_KEY_ERROR_CODE) return false;

  const keyPattern = value['keyPattern'];
  if (!isRecord(keyPattern)) {
    // Older drivers and some error shapes omit keyPattern. Falling back to the
    // index NAME keeps the discrimination rather than silently widening to
    // "any duplicate", which is the failure this function exists to prevent.
    const message = typeof value['errmsg'] === 'string' ? value['errmsg'] : '';
    return fields.every((field) => message.includes(field));
  }

  const actual = Object.keys(keyPattern).sort().join(',');
  return actual === [...fields].sort().join(',');
}

/**
 * Receiving goods against a purchase order.
 *
 * THE MOST IMPORTANT INVARIANT IN PHASE 6, and the reason this is its own
 * service: one receive changes FOUR things —
 *
 *   the receipt document        what physically arrived
 *   the order's received counts and therefore its status
 *   the inventory positions     the stock itself
 *   the ledger                  the movements that explain the stock
 *
 * — and they must all commit or none of them. An order marked received whose
 * stock never moved, or stock that moved with no order recording it, is exactly
 * the kind of silent divergence that only surfaces when somebody counts a shelf.
 *
 * So THIS service opens the transaction and hands its session to the inventory
 * engine, rather than the engine opening one of its own. Stock is still moved
 * ONLY by `InventoryWriteService` — see `receiveStockInSession`. Nothing here
 * touches an inventory collection, and it must stay that way.
 *
 * @see docs/purchasing.md — "Receiving and inventory atomicity"
 */
@Injectable()
export class PurchaseReceivingService {
  constructor(
    @InjectModel(PurchaseOrder.name)
    private readonly orderModel: Model<PurchaseOrderDocument>,
    @InjectModel(PurchaseReceipt.name)
    private readonly receiptModel: Model<PurchaseReceiptDocument>,
    private readonly inventory: InventoryWriteService,
    private readonly transactions: TransactionService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Records a delivery and moves the stock it brought.
   *
   * @see the class comment for why this owns the transaction.
   */
  async receive(
    context: CompanyContext,
    actor: AuthUser,
    orderId: string,
    dto: ReceivePurchaseOrderDto,
  ): Promise<ReceivingOutcome> {
    // Refused up front when the deployment cannot make this atomic. 503, and
    // nothing is written — see TransactionService for why there is no
    // compensating fallback.
    this.transactions.assertAvailable();

    const digest = this.fingerprint(orderId, dto);

    // A pure read, so it runs BEFORE the transaction: there is no reason to open
    // one to discover that nothing needs doing. The race this cannot settle —
    // two identical requests neither of which can see the other — is settled by
    // the unique index below.
    const replay = await this.findReplay(context, dto.idempotencyKey, digest);
    if (replay !== null) return replay;

    const company = new Types.ObjectId(context.id);

    /**
     * Ids minted UP FRONT, before the transaction opens.
     *
     * Two reasons, both load-bearing. They let the receipt be inserted FIRST,
     * complete with the movement ids its lines must reference — so a duplicate
     * key aborts the delivery before any stock moves. And because they live in
     * this closure rather than being generated inside it, a write-conflict retry
     * regenerates exactly the same ids and the same derived movement keys
     * instead of a fresh set.
     */
    const receiptId = new Types.ObjectId();
    const lineIds = dto.lines.map(() => new Types.ObjectId());
    const movementIds = dto.lines.map(() => new Types.ObjectId());

    try {
      return await this.transactions.run(async (session) => {
        const order = await this.loadReceivableOrder(session, company, orderId);

        // Resolved against the STORED order line. The request names a line and a
        // quantity and nothing else; what that line is for, and what it costs,
        // are already settled by the order. Taking either from the body would
        // let a caller receive one product against another's line, or rewrite an
        // agreed cost at the moment it enters the ledger.
        const plan = dto.lines.map((line, index) => {
          const item = this.findOrderItem(order, line.purchaseOrderItem);
          this.assertReceivable(order, item, line.quantity);

          return {
            item,
            quantity: line.quantity,
            lineId: lineIds[index]!,
            movementId: movementIds[index]!,
          };
        });

        // One line may not appear twice in a single receipt: the per-line
        // conditional update below would apply the second increment against a
        // bound computed for the first, and the two together could exceed the
        // ordered quantity.
        this.assertNoDuplicateLines(plan.map((entry) => entry.item._id));

        const receivedAt = new Date();

        /**
         * THE RECEIPT GOES IN FIRST, and that ordering is deliberate.
         *
         * Its unique `(company, idempotencyKey)` index is what makes a retry
         * safe, so writing it before any stock work means a duplicate delivery
         * aborts having moved nothing. The error is NOT caught here — a write
         * error dooms a MongoDB transaction, so the session cannot be used to
         * read afterwards. It propagates out of `run` and is handled below.
         */
        const receipt = await this.insertReceipt(session, {
          receiptId,
          company,
          order,
          location: dto.location,
          lines: plan.map((entry) => ({
            _id: entry.lineId,
            purchaseOrderItem: entry.item._id,
            variant: entry.item.variant,
            quantity: entry.quantity,
            unitPurchasePricePaise: entry.item.unitPurchasePricePaise,
            movement: entry.movementId,
          })),
          receivedBy: new Types.ObjectId(actor.id),
          receivedAt,
          notes: dto.notes,
          idempotencyKey: dto.idempotencyKey,
          requestFingerprint: digest,
        });

        const inventory: InventoryDocument[] = [];
        const movements: InventoryMovementDocument[] = [];

        for (const entry of plan) {
          // Per line, and CONDITIONALLY: the guard is in the update's own filter,
          // so the database decides whether there is room left to receive into.
          await this.applyReceivedQuantity(session, company, order._id, entry.item, entry.quantity);

          // The ONLY way stock moves in this module. Runs on THIS session, so it
          // commits with the receipt and the order or not at all.
          const outcome = await this.inventory.receiveStockInSession(session, context, actor, {
            variantId: entry.item.variant.toString(),
            location: dto.location,
            quantity: entry.quantity,
            // Derived per LINE. Every line writes a movement of type PURCHASE, so
            // one key for the whole receipt would violate the ledger's unique
            // index on the second line of any multi-line delivery.
            idempotencyKey: receiptMovementKey(receiptId, entry.lineId),
            requestFingerprint: digest,
            reason: dto.notes,
            // Points at the ORDER, which is what a person asks about. The
            // individual delivery is recoverable through the receipt's own
            // stored movement ids.
            referenceType: MovementReferenceType.PURCHASE_ORDER,
            referenceId: order._id,
            unitCostPaise: entry.item.unitPurchasePricePaise,
            movementId: entry.movementId,
          });

          inventory.push(...outcome.inventory);
          movements.push(...outcome.movements);
        }

        // Re-read in-session so the status is derived from the quantities as
        // this transaction has just left them, not from the copy loaded before
        // the increments.
        const updated = await this.applyStatus(session, company, order._id);

        /*
         * ============ ONE RECORD FOR THE DELIVERY ============
         * Not one per line, and not one per stock movement. A four-line
         * delivery moved stock four times and the ledger holds four entries,
         * but one person received one delivery — that is the business event,
         * and section 53 asks for one audit record per business event.
         *
         * This is also why `receiveStockInSession` does not audit: the stock
         * work here runs through the inventory engine on this session, and if
         * that path recorded INVENTORY_STOCK_IN as well, every receipt would
         * appear in the trail five times.
         *
         * Registered as an after-commit hook, so a receipt that aborts — a
         * duplicate idempotency key, a line that would exceed what was ordered
         * — records nothing at all. Section 16.
         */
        const totalQuantity = plan.reduce((sum, entry) => sum + entry.quantity, 0);
        this.transactions.onCommitted(session, async () => {
          await this.audit.record(context, actor, {
            action: AuditAction.PURCHASE_RECEIVED,
            targetType: AuditTargetType.PURCHASE_ORDER,
            targetId: order._id,
            summary:
              `Received ${String(totalQuantity)} units against purchase order ` +
              `${auditText(order.purchaseOrderNumber, 40)} at ${dto.location}`,
            metadata: {
              purchaseOrderNumber: order.purchaseOrderNumber,
              receiptId: receiptId.toString(),
              location: dto.location,
              lineCount: plan.length,
              totalQuantity,
              // The order's status AFTER this delivery — the difference between
              // a part delivery and a completed one is the thing somebody
              // reading the trail actually wants to see.
              orderStatus: updated.status,
            },
          });
        });

        return { receipt, order: updated, inventory, movements, replayed: false };
      });
    } catch (error: unknown) {
      // ONLY the receipt's own idempotency index means "somebody already did
      // this". A duplicate from the ledger or from an inventory upsert is a real
      // failure and must not be reported as a successful replay.
      if (!isDuplicateKeyOn(error, ['company', 'idempotencyKey'])) {
        throw error;
      }

      // The winner committed while this request was in flight. Read its result
      // and hand back the same logical answer, so every caller of a concurrent
      // burst succeeds rather than all but one getting a conflict.
      const raced = await this.findReplay(context, dto.idempotencyKey, digest);
      if (raced === null) {
        // The duplicate was not ours after all.
        throw error;
      }
      return raced;
    }
  }

  /** The delivery history for one order, newest first. */
  async listReceipts(
    context: CompanyContext,
    orderId: string,
    query: ReceiptQueryDto,
  ): Promise<PaginatedResult<PurchaseReceiptDocument>> {
    if (!Types.ObjectId.isValid(orderId)) {
      return paginate([], 0, { page: query.page, limit: query.limit });
    }

    const filter = {
      company: new Types.ObjectId(context.id),
      purchaseOrder: new Types.ObjectId(orderId),
    };

    const [items, total] = await Promise.all([
      this.receiptModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(query.skip)
        .limit(query.limit)
        .exec(),
      this.receiptModel.countDocuments(filter).exec(),
    ]);

    return paginate(items, total, { page: query.page, limit: query.limit });
  }

  /* ---------------------------------------------------------------------- */
  /* Internals                                                              */
  /* ---------------------------------------------------------------------- */

  /**
   * A stable digest of what the caller asked for.
   *
   * Fields are listed explicitly and the lines are SORTED, so two requests that
   * differ only in the order their JSON arrived fingerprint identically — a
   * retry that reordered its array is still the same delivery.
   *
   * `notes` is excluded, exactly as `reason` is in Phase 5: it is a human remark,
   * not part of what the delivery did, so a retry with tidied wording still
   * replays. Everything that lands on the immutable ledger IS included.
   */
  private fingerprint(orderId: string, dto: ReceivePurchaseOrderDto): string {
    const lines = dto.lines
      .map((line) => `${line.purchaseOrderItem}:${String(line.quantity)}`)
      .sort()
      .join(',');

    return createHash('sha256')
      .update(['receive', orderId, dto.location, lines].join('|'))
      .digest('hex');
  }

  /**
   * Looks for a delivery already recorded under this key.
   *
   * Returns null when the key is unused, the original result when it matches,
   * and throws when the key was used for a DIFFERENT delivery — the key
   * identifies one operation, and reusing it for another is a client bug worth
   * surfacing rather than quietly obeying.
   */
  private async findReplay(
    context: CompanyContext,
    idempotencyKey: string,
    digest: string,
  ): Promise<ReceivingOutcome | null> {
    const company = new Types.ObjectId(context.id);

    const existing = await this.receiptModel.findOne({ company, idempotencyKey }).exec();
    if (existing === null) return null;

    if (existing.requestFingerprint !== digest) {
      throw new AppException(
        ErrorCode.IDEMPOTENCY_KEY_REUSED,
        KEY_REUSED_MESSAGE,
        HttpStatus.CONFLICT,
      );
    }

    /**
     * The receipt as recorded, but the ORDER and the STOCK as they are NOW.
     *
     * A client that has just retried needs to know what is true at this moment;
     * handing back the quantities captured at receipt time, labelled as current,
     * would be worse than saying plainly that this was a replay. Same rule as
     * Phase 5's `findReplay`.
     */
    const [order, movements] = await Promise.all([
      this.orderModel.findOne({ _id: existing.purchaseOrder, company }).exec(),
      this.movementsFor(company, existing),
    ]);

    if (order === null) {
      throw new AppException(
        ErrorCode.PURCHASE_ORDER_NOT_FOUND,
        'The purchase order for this receipt no longer exists.',
        HttpStatus.NOT_FOUND,
      );
    }

    const inventory = await this.currentPositions(company, existing);

    return { receipt: existing, order, inventory, movements, replayed: true };
  }

  /** The ledger entries this receipt produced, by the ids it stored. */
  private async movementsFor(
    company: Types.ObjectId,
    receipt: PurchaseReceiptDocument,
  ): Promise<InventoryMovementDocument[]> {
    const ids = receipt.lines.map((line) => line.movement);
    const model = this.receiptModel.db.model<InventoryMovementDocument>('InventoryMovement');
    return model.find({ _id: { $in: ids }, company }).sort({ createdAt: 1, _id: 1 }).exec();
  }

  /** CURRENT stock at the receipt's location for the variants it touched. */
  private async currentPositions(
    company: Types.ObjectId,
    receipt: PurchaseReceiptDocument,
  ): Promise<InventoryDocument[]> {
    const variants = [...new Set(receipt.lines.map((line) => line.variant.toString()))].map(
      (id) => new Types.ObjectId(id),
    );

    const model = this.receiptModel.db.model<InventoryDocument>('Inventory');
    return model.find({ company, variant: { $in: variants }, location: receipt.location }).exec();
  }

  /**
   * Loads the order inside the transaction, scoped to the company.
   *
   * The company is part of the FILTER rather than compared after loading: a
   * load-then-check is one forgotten `if` away from a cross-tenant write, and
   * this is the write that moves stock.
   */
  private async loadReceivableOrder(
    session: ClientSession,
    company: Types.ObjectId,
    orderId: string,
  ): Promise<PurchaseOrderDocument> {
    if (!Types.ObjectId.isValid(orderId)) {
      throw new AppException(
        ErrorCode.PURCHASE_ORDER_NOT_FOUND,
        'Purchase order not found.',
        HttpStatus.NOT_FOUND,
      );
    }

    const order = await this.orderModel
      .findOne({ _id: new Types.ObjectId(orderId), company })
      .session(session)
      .exec();

    if (order === null) {
      throw new AppException(
        ErrorCode.PURCHASE_ORDER_NOT_FOUND,
        'Purchase order not found.',
        HttpStatus.NOT_FOUND,
      );
    }

    if (!RECEIVABLE_STATUSES.has(order.status)) {
      throw new AppException(
        ErrorCode.RECEIVING_NOT_ALLOWED,
        `Goods cannot be received against a purchase order that is ${PURCHASE_ORDER_STATUS_LABEL[order.status].toLowerCase()}.`,
        HttpStatus.CONFLICT,
      );
    }

    return order;
  }

  private findOrderItem(
    order: PurchaseOrderDocument,
    purchaseOrderItemId: string,
  ): PurchaseOrderItem {
    const item = order.items.find((candidate) => candidate._id.toString() === purchaseOrderItemId);

    if (item === undefined) {
      // The order was already resolved inside the caller's company, so a line id
      // that does not match belongs to a different order — possibly another
      // tenant's. Reported as "not on this order" either way, which says nothing
      // about whether it exists elsewhere.
      throw new AppException(
        ErrorCode.PURCHASE_ITEM_NOT_FOUND,
        'One of the lines is not part of this purchase order.',
        HttpStatus.NOT_FOUND,
      );
    }

    return item;
  }

  /** Rejects a quantity that exceeds what is still outstanding on the line. */
  private assertReceivable(
    order: PurchaseOrderDocument,
    item: PurchaseOrderItem,
    quantity: number,
  ): void {
    const remaining = item.orderedQuantity - item.receivedQuantity;

    if (quantity > remaining) {
      throw new AppException(
        ErrorCode.RECEIVING_EXCEEDS_ORDERED,
        remaining === 0
          ? `Nothing remains to be received on this line of ${order.purchaseOrderNumber}.`
          : `Only ${String(remaining)} unit${remaining === 1 ? '' : 's'} remain to be received on this line.`,
        HttpStatus.CONFLICT,
        [
          {
            field: 'quantity',
            constraints: [
              `requested ${String(quantity)}`,
              `remaining ${String(remaining)}`,
              `ordered ${String(item.orderedQuantity)}`,
              `received ${String(item.receivedQuantity)}`,
              `purchaseOrderItem ${item._id.toString()}`,
            ],
          },
        ],
      );
    }
  }

  private assertNoDuplicateLines(itemIds: readonly Types.ObjectId[]): void {
    const seen = new Set<string>();
    for (const id of itemIds) {
      const key = id.toString();
      if (seen.has(key)) {
        throw new AppException(
          ErrorCode.PURCHASE_ITEM_DUPLICATE,
          'Each purchase order line may appear only once in a receipt. Combine the quantities instead.',
          HttpStatus.BAD_REQUEST,
        );
      }
      seen.add(key);
    }
  }

  /**
   * Increments one line's received quantity, CONDITIONALLY.
   *
   * The guard lives in the update's own filter, exactly as the stock guard does
   * in Phase 5: `receivedQuantity` must still be low enough for this delivery to
   * fit. So the database decides, and no interleaving of two concurrent receipts
   * can push a line past its ordered quantity — one update matches, the other
   * does not.
   *
   * `orderedQuantity` is safe to use in the computed bound because an order's
   * lines are immutable once it leaves DRAFT, and receiving only happens after
   * that. The status is in the filter too, so a cancel committing concurrently
   * makes this fail rather than receive into a cancelled order.
   *
   * Checked on `matchedCount`, not `modifiedCount`: an increment of a value that
   * happens to leave the document byte-identical is not a case here, but relying
   * on "something changed" to mean "the guard passed" is the kind of shortcut
   * that stops being true the moment the update grows a second field.
   */
  private async applyReceivedQuantity(
    session: ClientSession,
    company: Types.ObjectId,
    orderId: Types.ObjectId,
    item: PurchaseOrderItem,
    quantity: number,
  ): Promise<void> {
    const maxAlreadyReceived = item.orderedQuantity - quantity;

    const result = await this.orderModel
      .updateOne(
        {
          _id: orderId,
          company,
          status: { $in: [...RECEIVABLE_STATUSES] },
          items: {
            $elemMatch: {
              _id: item._id,
              receivedQuantity: { $lte: maxAlreadyReceived },
            },
          },
        },
        { $inc: { 'items.$[line].receivedQuantity': quantity } },
        { arrayFilters: [{ 'line._id': item._id }], session },
      )
      .exec();

    if (result.matchedCount === 0) {
      // Either the line filled up or the order left a receivable state while
      // this transaction was running. Re-read to say which — a read is safe
      // here because nothing has errored, only failed to match.
      await this.throwReceivingConflict(session, company, orderId, item, quantity);
    }
  }

  private async throwReceivingConflict(
    session: ClientSession,
    company: Types.ObjectId,
    orderId: Types.ObjectId,
    item: PurchaseOrderItem,
    quantity: number,
  ): Promise<never> {
    const current = await this.orderModel
      .findOne({ _id: orderId, company })
      .session(session)
      .exec();

    if (current === null || !RECEIVABLE_STATUSES.has(current.status)) {
      throw new AppException(
        ErrorCode.RECEIVING_NOT_ALLOWED,
        'This purchase order changed while the delivery was being recorded. Reload and try again.',
        HttpStatus.CONFLICT,
      );
    }

    const line = current.items.find((candidate) => candidate._id.equals(item._id));
    const remaining = line === undefined ? 0 : line.orderedQuantity - line.receivedQuantity;

    throw new AppException(
      ErrorCode.RECEIVING_EXCEEDS_ORDERED,
      remaining === 0
        ? 'Nothing remains to be received on this line.'
        : `Only ${String(remaining)} unit${remaining === 1 ? '' : 's'} remain to be received on this line.`,
      HttpStatus.CONFLICT,
      [
        {
          field: 'quantity',
          constraints: [
            `requested ${String(quantity)}`,
            `remaining ${String(remaining)}`,
            `purchaseOrderItem ${item._id.toString()}`,
          ],
        },
      ],
    );
  }

  /**
   * Re-derives the order's status from ALL of its lines and stores it.
   *
   * Read back inside the session so the derivation sees the increments this
   * transaction just made. The status is therefore never a claim about what a
   * client thinks happened — it is a function of the quantities, computed in the
   * same transaction that changed them, so the two cannot disagree.
   */
  private async applyStatus(
    session: ClientSession,
    company: Types.ObjectId,
    orderId: Types.ObjectId,
  ): Promise<PurchaseOrderDocument> {
    const current = await this.orderModel
      .findOne({ _id: orderId, company })
      .session(session)
      .exec();

    if (current === null) {
      throw new AppException(
        ErrorCode.PURCHASE_ORDER_NOT_FOUND,
        'Purchase order not found.',
        HttpStatus.NOT_FOUND,
      );
    }

    const next = deriveStatus(current.status, current.items);
    if (next === current.status) return current;

    const updated = await this.orderModel
      .findOneAndUpdate(
        { _id: orderId, company, status: { $in: [...RECEIVABLE_STATUSES] } },
        { $set: { status: next } },
        { returnDocument: 'after', session },
      )
      .exec();

    return updated ?? current;
  }

  private async insertReceipt(
    session: ClientSession,
    fields: {
      receiptId: Types.ObjectId;
      company: Types.ObjectId;
      order: PurchaseOrderDocument;
      location: PurchaseReceipt['location'];
      lines: PurchaseReceiptLine[];
      receivedBy: Types.ObjectId;
      receivedAt: Date;
      notes?: string | undefined;
      idempotencyKey: string;
      requestFingerprint: string;
    },
  ): Promise<PurchaseReceiptDocument> {
    const [created] = await this.receiptModel.create(
      [
        {
          _id: fields.receiptId,
          company: fields.company,
          purchaseOrder: fields.order._id,
          purchaseOrderNumber: fields.order.purchaseOrderNumber,
          location: fields.location,
          lines: fields.lines,
          receivedBy: fields.receivedBy,
          receivedAt: fields.receivedAt,
          ...(fields.notes === undefined ? {} : { notes: fields.notes }),
          idempotencyKey: fields.idempotencyKey,
          requestFingerprint: fields.requestFingerprint,
        },
      ],
      { session },
    );

    if (created === undefined) {
      throw new AppException(
        ErrorCode.INTERNAL_SERVER_ERROR,
        'The receipt could not be recorded.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    return created;
  }
}
