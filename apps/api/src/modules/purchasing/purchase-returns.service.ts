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

import type { PurchaseReturnQueryDto, ReturnPurchaseOrderDto } from './dto/purchasing-request.dto';
import {
  PURCHASE_ORDER_STATUS_LABEL,
  RETURNABLE_STATUSES,
} from './enums/purchase-order-status.enum';
import {
  PurchaseOrder,
  type PurchaseOrderDocument,
  type PurchaseOrderItem,
} from './schemas/purchase-order.schema';
import {
  PurchaseReturn,
  purchaseReturnMovementKey,
  type PurchaseReturnDocument,
} from './schemas/purchase-return.schema';

const DUPLICATE_KEY_ERROR_CODE = 11000;

const KEY_REUSED_MESSAGE =
  'This idempotency key was already used for a different return. Use a new key.';
const ORDER_NOT_FOUND_MESSAGE = 'Purchase order not found.';

export interface PurchaseReturnOutcome {
  purchaseReturn: PurchaseReturnDocument;
  order: PurchaseOrderDocument;
  inventory: InventoryDocument[];
  movements: InventoryMovementDocument[];
  replayed: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDuplicateKeyOn(value: unknown, fields: readonly string[]): boolean {
  if (!isRecord(value) || value['code'] !== DUPLICATE_KEY_ERROR_CODE) return false;
  const keyPattern = value['keyPattern'];
  if (!isRecord(keyPattern)) {
    const message = typeof value['errmsg'] === 'string' ? value['errmsg'] : '';
    return fields.every((field) => message.includes(field));
  }
  return Object.keys(keyPattern).sort().join(',') === [...fields].sort().join(',');
}

function orderNotFound(): AppException {
  return new AppException(
    ErrorCode.PURCHASE_ORDER_NOT_FOUND,
    ORDER_NOT_FOUND_MESSAGE,
    HttpStatus.NOT_FOUND,
  );
}

function exceedsReceived(item: PurchaseOrderItem, quantity: number): AppException {
  const returnable = item.receivedQuantity - item.returnedQuantity;
  return new AppException(
    ErrorCode.PURCHASE_RETURN_EXCEEDS_RECEIVED,
    returnable === 0
      ? 'Nothing received on this line is left to return.'
      : `Only ${String(returnable)} unit${returnable === 1 ? '' : 's'} on this line can be returned.`,
    HttpStatus.CONFLICT,
    [
      {
        field: 'quantity',
        constraints: [
          `requested ${String(quantity)}`,
          `returnable ${String(returnable)}`,
          `received ${String(item.receivedQuantity)}`,
          `returned ${String(item.returnedQuantity)}`,
          `purchaseOrderItem ${item._id.toString()}`,
        ],
      },
    ],
  );
}

/**
 * Purchase returns: received goods sent back to the supplier against a PO.
 *
 * The mirror image of receiving, with the same three guarantees:
 *
 *   ATOMIC       the return document, every PURCHASE_RETURN movement, the stock
 *                decrease and each line's `returnedQuantity` commit together in
 *                one transaction, or none of them do.
 *   GUARDED      two limits, both enforced by conditional updates rather than a
 *                read-then-write: a line can never return more than it received
 *                (`returnedQuantity <= receivedQuantity`), and a location can
 *                never go negative (the inventory engine's `$gte` guard —
 *                INSUFFICIENT_STOCK).
 *   IDEMPOTENT   one return per client key; a repeat with the same body replays
 *                the original, a different body is refused.
 *
 * A return does NOT change the order's status: the order still records what was
 * ordered and what arrived. See `PurchaseOrderItem.returnedQuantity`.
 */
@Injectable()
export class PurchaseReturnsService {
  constructor(
    @InjectModel(PurchaseOrder.name)
    private readonly orderModel: Model<PurchaseOrderDocument>,
    @InjectModel(PurchaseReturn.name)
    private readonly returnModel: Model<PurchaseReturnDocument>,
    private readonly inventory: InventoryWriteService,
    private readonly transactions: TransactionService,
    private readonly audit: AuditService,
  ) {}

  async returnToSupplier(
    context: CompanyContext,
    actor: AuthUser,
    orderId: string,
    dto: ReturnPurchaseOrderDto,
  ): Promise<PurchaseReturnOutcome> {
    this.transactions.assertAvailable();

    const digest = this.fingerprint(orderId, dto);
    const replay = await this.findReplay(context, dto.idempotencyKey, digest);
    if (replay !== null) return replay;

    const company = new Types.ObjectId(context.id);
    // Minted outside the transaction so a retried attempt writes the same ids
    // and the same movement keys.
    const returnId = new Types.ObjectId();
    const lineIds = dto.lines.map(() => new Types.ObjectId());
    const movementIds = dto.lines.map(() => new Types.ObjectId());

    try {
      return await this.transactions.run(async (session) => {
        const order = await this.loadReturnableOrder(session, company, orderId);

        const plan = dto.lines.map((line, index) => {
          const item = this.findOrderItem(order, line.purchaseOrderItem);
          if (line.quantity > item.receivedQuantity - item.returnedQuantity) {
            throw exceedsReceived(item, line.quantity);
          }
          return {
            item,
            quantity: line.quantity,
            lineId: lineIds[index]!,
            movementId: movementIds[index]!,
          };
        });
        this.assertNoDuplicateLines(plan.map((entry) => entry.item._id));

        const [purchaseReturn] = await this.returnModel.create(
          [
            {
              _id: returnId,
              company,
              purchaseOrder: order._id,
              purchaseOrderNumber: order.purchaseOrderNumber,
              location: dto.location,
              lines: plan.map((entry) => ({
                _id: entry.lineId,
                purchaseOrderItem: entry.item._id,
                variant: entry.item.variant,
                quantity: entry.quantity,
                unitPurchasePricePaise: entry.item.unitPurchasePricePaise,
                movement: entry.movementId,
              })),
              returnedBy: new Types.ObjectId(actor.id),
              returnedAt: new Date(),
              ...(dto.reason === undefined ? {} : { reason: dto.reason }),
              idempotencyKey: dto.idempotencyKey,
              requestFingerprint: digest,
            },
          ],
          { session },
        );

        const inventory: InventoryDocument[] = [];
        const movements: InventoryMovementDocument[] = [];

        for (const entry of plan) {
          await this.applyReturnedQuantity(session, company, order._id, entry.item, entry.quantity);

          const outcome = await this.inventory.returnToSupplierInSession(session, context, actor, {
            variantId: entry.item.variant.toString(),
            location: dto.location,
            quantity: entry.quantity,
            idempotencyKey: purchaseReturnMovementKey(returnId, entry.lineId),
            requestFingerprint: digest,
            reason: dto.reason,
            referenceType: MovementReferenceType.PURCHASE_ORDER,
            referenceId: order._id,
            unitCostPaise: entry.item.unitPurchasePricePaise,
            movementId: entry.movementId,
            // A variant retired after the goods arrived can still go back.
            allowInactiveVariant: true,
          });
          inventory.push(...outcome.inventory);
          movements.push(...outcome.movements);
        }

        const updated = await this.orderModel
          .findOne({ _id: order._id, company })
          .session(session)
          .exec();
        if (updated === null) throw orderNotFound();

        // After commit only: a rolled-back return must leave no audit record.
        const totalQuantity = plan.reduce((sum, entry) => sum + entry.quantity, 0);
        this.transactions.onCommitted(session, async () => {
          await this.audit.record(context, actor, {
            action: AuditAction.PURCHASE_RETURNED,
            targetType: AuditTargetType.PURCHASE_ORDER,
            targetId: order._id,
            summary:
              `Returned ${String(totalQuantity)} units to the supplier against purchase order ` +
              `${auditText(order.purchaseOrderNumber, 40)} from ${dto.location}`,
            metadata: {
              purchaseOrderNumber: order.purchaseOrderNumber,
              purchaseReturnId: returnId.toString(),
              location: dto.location,
              lineCount: plan.length,
              totalQuantity,
            },
          });
        });

        return { purchaseReturn: purchaseReturn!, order: updated, inventory, movements, replayed: false };
      });
    } catch (error: unknown) {
      // Two identical requests racing: the loser hits the unique key and gets
      // the winner's result, exactly as a later replay would.
      if (!isDuplicateKeyOn(error, ['company', 'idempotencyKey'])) {
        throw error;
      }
      const raced = await this.findReplay(context, dto.idempotencyKey, digest);
      if (raced === null) throw error;
      return raced;
    }
  }

  async listReturns(
    context: CompanyContext,
    orderId: string,
    query: PurchaseReturnQueryDto,
  ): Promise<PaginatedResult<PurchaseReturnDocument>> {
    if (!Types.ObjectId.isValid(orderId)) {
      return paginate([], 0, { page: query.page, limit: query.limit });
    }
    const filter = {
      company: new Types.ObjectId(context.id),
      purchaseOrder: new Types.ObjectId(orderId),
    };
    const [items, total] = await Promise.all([
      this.returnModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip(query.skip)
        .limit(query.limit)
        .exec(),
      this.returnModel.countDocuments(filter).exec(),
    ]);
    return paginate(items, total, { page: query.page, limit: query.limit });
  }

  /* ---------------------------------------------------------------------- */
  /* Internals                                                              */
  /* ---------------------------------------------------------------------- */

  private fingerprint(orderId: string, dto: ReturnPurchaseOrderDto): string {
    const lines = dto.lines
      .map((line) => `${line.purchaseOrderItem}:${String(line.quantity)}`)
      .sort()
      .join(',');
    return createHash('sha256')
      .update(['purchase-return', orderId, dto.location, lines].join('|'))
      .digest('hex');
  }

  private async findReplay(
    context: CompanyContext,
    idempotencyKey: string,
    digest: string,
  ): Promise<PurchaseReturnOutcome | null> {
    const company = new Types.ObjectId(context.id);
    const existing = await this.returnModel.findOne({ company, idempotencyKey }).exec();
    if (existing === null) return null;

    if (existing.requestFingerprint !== digest) {
      throw new AppException(
        ErrorCode.IDEMPOTENCY_KEY_REUSED,
        KEY_REUSED_MESSAGE,
        HttpStatus.CONFLICT,
      );
    }

    const movementModel = this.returnModel.db.model<InventoryMovementDocument>('InventoryMovement');
    const inventoryModel = this.returnModel.db.model<InventoryDocument>('Inventory');
    const variants = [...new Set(existing.lines.map((line) => line.variant.toString()))].map(
      (id) => new Types.ObjectId(id),
    );

    const [order, movements, inventory] = await Promise.all([
      this.orderModel.findOne({ _id: existing.purchaseOrder, company }).exec(),
      movementModel
        .find({ _id: { $in: existing.lines.map((line) => line.movement) }, company })
        .sort({ createdAt: 1, _id: 1 })
        .exec(),
      inventoryModel
        .find({ company, variant: { $in: variants }, location: existing.location })
        .exec(),
    ]);
    if (order === null) throw orderNotFound();

    return { purchaseReturn: existing, order, inventory, movements, replayed: true };
  }

  private async loadReturnableOrder(
    session: ClientSession,
    company: Types.ObjectId,
    orderId: string,
  ): Promise<PurchaseOrderDocument> {
    if (!Types.ObjectId.isValid(orderId)) throw orderNotFound();

    const order = await this.orderModel
      .findOne({ _id: new Types.ObjectId(orderId), company })
      .session(session)
      .exec();
    if (order === null) throw orderNotFound();

    if (!RETURNABLE_STATUSES.has(order.status)) {
      throw new AppException(
        ErrorCode.PURCHASE_RETURN_NOT_ALLOWED,
        `Goods cannot be returned against a purchase order that is ${PURCHASE_ORDER_STATUS_LABEL[order.status].toLowerCase()}. Only received goods can go back.`,
        HttpStatus.CONFLICT,
      );
    }
    return order;
  }

  private findOrderItem(order: PurchaseOrderDocument, itemId: string): PurchaseOrderItem {
    const item = order.items.find((candidate) => candidate._id.toString() === itemId);
    if (item === undefined) {
      throw new AppException(
        ErrorCode.PURCHASE_ITEM_NOT_FOUND,
        'One of the lines is not part of this purchase order.',
        HttpStatus.NOT_FOUND,
      );
    }
    return item;
  }

  private assertNoDuplicateLines(itemIds: readonly Types.ObjectId[]): void {
    const seen = new Set<string>();
    for (const id of itemIds) {
      const key = id.toString();
      if (seen.has(key)) {
        throw new AppException(
          ErrorCode.PURCHASE_ITEM_DUPLICATE,
          'Each purchase order line may appear only once in a return. Combine the quantities instead.',
          HttpStatus.BAD_REQUEST,
        );
      }
      seen.add(key);
    }
  }

  /**
   * Raises the line's `returnedQuantity`, conditionally.
   *
   * The filter carries the limit (`returnedQuantity <= received - quantity`),
   * so a concurrent return that already used the headroom makes this match
   * nothing — no read-then-write window. `receivedQuantity` only ever grows, so
   * the value read at the start of the transaction is a safe lower bound.
   */
  private async applyReturnedQuantity(
    session: ClientSession,
    company: Types.ObjectId,
    orderId: Types.ObjectId,
    item: PurchaseOrderItem,
    quantity: number,
  ): Promise<void> {
    const maxAlreadyReturned = item.receivedQuantity - quantity;

    const result = await this.orderModel
      .updateOne(
        {
          _id: orderId,
          company,
          status: { $in: [...RETURNABLE_STATUSES] },
          items: {
            $elemMatch: { _id: item._id, returnedQuantity: { $lte: maxAlreadyReturned } },
          },
        },
        { $inc: { 'items.$[line].returnedQuantity': quantity } },
        { arrayFilters: [{ 'line._id': item._id }], session },
      )
      .exec();

    if (result.matchedCount === 0) {
      const current = await this.orderModel
        .findOne({ _id: orderId, company })
        .session(session)
        .exec();
      const line = current?.items.find((candidate) => candidate._id.equals(item._id));
      if (current === null || line === undefined || !RETURNABLE_STATUSES.has(current.status)) {
        throw new AppException(
          ErrorCode.PURCHASE_RETURN_NOT_ALLOWED,
          'This purchase order changed while the return was being recorded. Reload and try again.',
          HttpStatus.CONFLICT,
        );
      }
      throw exceedsReceived(line, quantity);
    }
  }
}
