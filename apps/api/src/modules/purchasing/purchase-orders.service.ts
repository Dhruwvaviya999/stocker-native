import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type QueryFilter } from 'mongoose';

import { AppException, ErrorCode, containsIgnoreCase, paginate, type PaginatedResult } from '@/common';
import { AuditService, auditText } from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';
import type { CompanyContext } from '@/modules/authz/authz.types';
import {
  ProductVariant,
  type ProductVariantDocument,
} from '@/modules/catalog/schemas/product-variant.schema';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import type {
  CreatePurchaseOrderDto,
  PurchaseOrderItemDto,
  PurchaseOrderQueryDto,
  UpdatePurchaseOrderDto,
} from './dto/purchasing-request.dto';
import { PurchaseOrderSort } from './dto/purchasing-request.dto';
import {
  CANCELLABLE_STATUSES,
  EDITABLE_STATUSES,
  PURCHASE_ORDER_STATUS_LABEL,
  PurchaseOrderStatus,
  SUBMITTABLE_STATUSES,
} from './enums/purchase-order-status.enum';
import {
  PurchaseOrder,
  type PurchaseOrderDocument,
  type PurchaseOrderItem,
} from './schemas/purchase-order.schema';
import { PURCHASE_ORDER_SEQUENCE } from '@/modules/sequences/schemas/sequence-counter.schema';
import { SequenceService } from '@/modules/sequences/sequence.service';

import { SuppliersService } from './suppliers.service';

const DUPLICATE_KEY_ERROR_CODE = 11000;

const NOT_FOUND_MESSAGE = 'Purchase order not found.';

/**
 * How far ahead of the server's clock an order date may sit.
 *
 * Not zero, because a device in a timezone ahead of UTC legitimately calls
 * "today" a date the server has not reached yet, and refusing that would make
 * the form unusable east of Greenwich. One day absorbs every real timezone and
 * still rejects an order dated next month, which is a typo rather than a plan.
 */
const ORDER_DATE_FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;

/** Sort vocabulary, resolved through this map and never from raw input. */
const SORT_SPECS: Readonly<Record<PurchaseOrderSort, Record<string, 1 | -1>>> = {
  [PurchaseOrderSort.NEWEST]: { createdAt: -1 },
  [PurchaseOrderSort.OLDEST]: { createdAt: 1 },
  [PurchaseOrderSort.ORDER_DATE_DESC]: { orderDate: -1, createdAt: -1 },
  [PurchaseOrderSort.ORDER_DATE_ASC]: { orderDate: 1, createdAt: 1 },
  [PurchaseOrderSort.EXPECTED_DATE_ASC]: { expectedDate: 1, createdAt: -1 },
  [PurchaseOrderSort.STATUS]: { status: 1, createdAt: -1 },
};

/**
 * Cap on how many suppliers a name search resolves to before feeding the order
 * query. Beyond this the right shape is an aggregation with a `$lookup`; see
 * the note in `docs/purchasing.md`.
 */
const MAX_RESOLVED_SUPPLIERS = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDuplicateKeyError(value: unknown): boolean {
  return isRecord(value) && value['code'] === DUPLICATE_KEY_ERROR_CODE;
}

/**
 * Purchase orders: drafting, submitting, cancelling and reading.
 *
 * RECEIVING IS NOT HERE. It lives in `PurchaseReceivingService`, because it is
 * the one operation that reaches into the inventory engine and it carries its
 * own transaction, idempotency and concurrency rules. Keeping it separate stops
 * those rules leaking into the ordinary CRUD paths.
 *
 * STATUS IS OWNED BY THIS SERVICE AND THE RECEIVING SERVICE. No DTO carries a
 * status field and no method accepts one — see `PurchaseOrderStatus`.
 *
 * @see docs/purchasing.md
 */
@Injectable()
export class PurchaseOrdersService {
  constructor(
    @InjectModel(PurchaseOrder.name)
    private readonly orderModel: Model<PurchaseOrderDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    private readonly suppliers: SuppliersService,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
  ) {}

  /* ---------------------------------------------------------------------- */
  /* Reads                                                                  */
  /* ---------------------------------------------------------------------- */

  async list(
    context: CompanyContext,
    query: PurchaseOrderQueryDto,
  ): Promise<PaginatedResult<PurchaseOrderDocument>> {
    const company = new Types.ObjectId(context.id);

    // Assembled field by field from validated properties — never spread from a
    // request object. See `common/query-safety.ts`.
    const filter: QueryFilter<PurchaseOrderDocument> = { company };

    if (query.status !== undefined) {
      filter.status = query.status;
    }

    if (query.supplier !== undefined) {
      // Scoped to the company, so a supplier id from another tenant narrows the
      // result to nothing rather than reaching across the boundary.
      filter.supplier = new Types.ObjectId(query.supplier);
    }

    const dateRange = this.resolveDateRange(query.from, query.to);
    if (dateRange !== null) {
      filter.orderDate = dateRange;
    }

    const search = containsIgnoreCase(query.search);
    if (search !== null) {
      // The supplier's NAME lives on another collection, so it is resolved to
      // ids first and fed in as an `$in`. The order number and the supplier's
      // own reference are on this document and match directly.
      const supplierIds = await this.resolveSuppliersByName(company, search);

      filter.$or = [
        { purchaseOrderNumber: search },
        { supplierReference: search },
        ...(supplierIds.length === 0 ? [] : [{ supplier: { $in: supplierIds } }]),
      ];
    }

    const sort = SORT_SPECS[query.sort ?? PurchaseOrderSort.NEWEST];

    const [items, total] = await Promise.all([
      this.orderModel.find(filter).sort(sort).skip(query.skip).limit(query.limit).exec(),
      this.orderModel.countDocuments(filter).exec(),
    ]);

    return paginate(items, total, { page: query.page, limit: query.limit });
  }

  /**
   * Loads one order, scoped to the caller's company.
   *
   * An order belonging to another tenant reads as NOT FOUND rather than
   * forbidden — distinguishing the two would confirm that another company holds
   * that id. The company is part of the FILTER rather than checked after
   * loading, so there is no path where a foreign document is in memory at all.
   */
  async findByIdOrThrow(
    context: CompanyContext,
    orderId: string,
  ): Promise<PurchaseOrderDocument> {
    if (!Types.ObjectId.isValid(orderId)) {
      throw new AppException(
        ErrorCode.PURCHASE_ORDER_NOT_FOUND,
        NOT_FOUND_MESSAGE,
        HttpStatus.NOT_FOUND,
      );
    }

    const order = await this.orderModel
      .findOne({ _id: new Types.ObjectId(orderId), company: new Types.ObjectId(context.id) })
      .exec();

    if (order === null) {
      throw new AppException(
        ErrorCode.PURCHASE_ORDER_NOT_FOUND,
        NOT_FOUND_MESSAGE,
        HttpStatus.NOT_FOUND,
      );
    }

    return order;
  }

  /* ---------------------------------------------------------------------- */
  /* Writes                                                                 */
  /* ---------------------------------------------------------------------- */

  /**
   * Creates a DRAFT.
   *
   * Always a draft, never straight to PENDING. Submitting is a separate,
   * explicit act — see `submit` — so that placing an order with a supplier is
   * something somebody chose to do rather than a side effect of filling a form.
   */
  async create(
    context: CompanyContext,
    actor: AuthUser,
    dto: CreatePurchaseOrderDto,
  ): Promise<PurchaseOrderDocument> {
    const company = new Types.ObjectId(context.id);

    // Must be active: a draft against a supplier nobody buys from any more is a
    // dead end, and catching it now is kinder than at submit.
    const supplier = await this.suppliers.findActiveOrThrow(context, dto.supplier);

    const items = await this.buildItems(context, dto.items);
    const orderDate = this.resolveOrderDate(dto.orderDate);
    const expectedDate = this.resolveExpectedDate(dto.expectedDate, orderDate);

    // Taken AFTER validation, so a rejected request does not burn a number.
    const purchaseOrderNumber = await this.nextOrderNumber(context.id, orderDate);

    let order: PurchaseOrderDocument;
    try {
      order = await this.orderModel.create({
        company,
        supplier: supplier._id,
        purchaseOrderNumber,
        status: PurchaseOrderStatus.DRAFT,
        orderDate,
        ...(expectedDate === undefined ? {} : { expectedDate }),
        items,
        subtotalPaise: this.computeSubtotal(items),
        ...(dto.supplierReference === undefined
          ? {}
          : { supplierReference: dto.supplierReference }),
        ...(dto.notes === undefined ? {} : { notes: dto.notes }),
        createdBy: new Types.ObjectId(actor.id),
      });
    } catch (error: unknown) {
      if (isDuplicateKeyError(error)) {
        // The counter hands out distinct values, so this is close to
        // unreachable — it would mean two callers got the same sequence. Report
        // it as the conflict it is rather than as a generic failure.
        throw new AppException(
          ErrorCode.PURCHASE_ORDER_NUMBER_EXISTS,
          'That purchase order number is already in use. Please try again.',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }

    /*
     * The ORDER NUMBER, not its contents — section 28.
     *
     * "PO-2026-000143 was created for supplier X, 4 lines, Rs 12,500" is the
     * whole event. The lines themselves are on the order, which is where an
     * investigator looks next; copying them here would grow one audit record
     * with the size of the document it describes.
     */
    await this.audit.record(context, actor, {
      action: AuditAction.PURCHASE_CREATED,
      targetType: AuditTargetType.PURCHASE_ORDER,
      targetId: order._id,
      summary: `Created purchase order ${auditText(order.purchaseOrderNumber, 40)} for ${auditText(supplier.name, 60)}`,
      metadata: {
        purchaseOrderNumber: order.purchaseOrderNumber,
        supplierId: supplier._id.toString(),
        itemCount: order.items.length,
        subtotalPaise: order.subtotalPaise,
      },
    });

    return order;
  }

  /**
   * Edits a DRAFT.
   *
   * The status guard is in the UPDATE FILTER as well as checked here, so a
   * request that races a concurrent submit cannot edit an order that has just
   * become PENDING — the update simply does not match, and the caller is told
   * the order is no longer editable rather than silently rewriting agreed terms.
   */
  async update(
    context: CompanyContext,
    orderId: string,
    dto: UpdatePurchaseOrderDto,
  ): Promise<PurchaseOrderDocument> {
    const order = await this.findByIdOrThrow(context, orderId);
    this.assertStatus(order, EDITABLE_STATUSES, 'edited');

    const changes: Record<string, unknown> = {};

    if (dto.supplier !== undefined) {
      const supplier = await this.suppliers.findActiveOrThrow(context, dto.supplier);
      changes['supplier'] = supplier._id;
    }

    if (dto.items !== undefined) {
      const items = await this.buildItems(context, dto.items);
      changes['items'] = items;
      // Recomputed here, never accepted from the client. The subtotal is stored
      // only so the list screen need not load every line; it is derived, and
      // this is the one place it is derived.
      changes['subtotalPaise'] = this.computeSubtotal(items);
    }

    const orderDate =
      dto.orderDate === undefined ? order.orderDate : this.resolveOrderDate(dto.orderDate);
    if (dto.orderDate !== undefined) {
      changes['orderDate'] = orderDate;
    }

    if (dto.expectedDate !== undefined) {
      changes['expectedDate'] = this.resolveExpectedDate(dto.expectedDate, orderDate);
    }

    if (dto.supplierReference !== undefined) changes['supplierReference'] = dto.supplierReference;
    if (dto.notes !== undefined) changes['notes'] = dto.notes;

    const updated = await this.orderModel
      .findOneAndUpdate(
        {
          _id: order._id,
          company: new Types.ObjectId(context.id),
          // The guard that matters. Without it, a submit landing between the
          // read above and this write would be silently overwritten.
          status: PurchaseOrderStatus.DRAFT,
        },
        { $set: changes },
        { returnDocument: 'after' },
      )
      .exec();

    if (updated === null) {
      throw new AppException(
        ErrorCode.PURCHASE_ORDER_INVALID_STATUS,
        'This purchase order changed while you were editing it. Reload and try again.',
        HttpStatus.CONFLICT,
      );
    }

    return updated;
  }

  /**
   * DRAFT → PENDING. The commercial commitment.
   *
   * Revalidates everything rather than trusting what the draft happens to hold:
   * a variant may have been retired, or the supplier deactivated, in the days
   * between drafting and sending.
   */
  async submit(
    context: CompanyContext,
    actor: AuthUser,
    orderId: string,
  ): Promise<PurchaseOrderDocument> {
    const order = await this.findByIdOrThrow(context, orderId);
    this.assertStatus(order, SUBMITTABLE_STATUSES, 'submitted');

    if (order.items.length === 0) {
      throw new AppException(
        ErrorCode.PURCHASE_ORDER_EMPTY,
        'Add at least one item before submitting this purchase order.',
        HttpStatus.BAD_REQUEST,
      );
    }

    // The supplier may have been deactivated since the draft was written.
    // Refused rather than submitted, because an order is a commitment to a
    // business somebody has decided not to buy from.
    await this.suppliers.findActiveOrThrow(context, order.supplier.toString());

    // Same for the variants: a retired variant cannot take new stock, so an
    // order that would receive into one is refused now rather than at delivery.
    await this.assertVariantsUsable(
      context,
      order.items.map((item) => item.variant),
    );

    const updated = await this.orderModel
      .findOneAndUpdate(
        {
          _id: order._id,
          company: new Types.ObjectId(context.id),
          // Conditional, so two concurrent submits cannot both succeed and
          // stamp different submittedBy values on one order.
          status: PurchaseOrderStatus.DRAFT,
        },
        {
          $set: {
            status: PurchaseOrderStatus.PENDING,
            submittedAt: new Date(),
            submittedBy: new Types.ObjectId(actor.id),
          },
        },
        { returnDocument: 'after' },
      )
      .exec();

    if (updated === null) {
      throw new AppException(
        ErrorCode.PURCHASE_ORDER_INVALID_STATUS,
        'This purchase order is no longer a draft.',
        HttpStatus.CONFLICT,
      );
    }

    /*
     * After the CONDITIONAL update, so exactly one of two concurrent submits
     * records the event. The loser gets `updated === null` and throws above,
     * having recorded nothing — which is section 56's requirement reached by
     * the same guard that makes the operation itself correct, rather than by a
     * second mechanism that could disagree with it.
     */
    await this.audit.record(context, actor, {
      action: AuditAction.PURCHASE_SUBMITTED,
      targetType: AuditTargetType.PURCHASE_ORDER,
      targetId: updated._id,
      summary: `Submitted purchase order ${auditText(updated.purchaseOrderNumber, 40)}`,
      metadata: {
        purchaseOrderNumber: updated.purchaseOrderNumber,
        supplierId: updated.supplier.toString(),
        itemCount: updated.items.length,
        subtotalPaise: updated.subtotalPaise,
      },
    });

    return updated;
  }

  /**
   * DRAFT or PENDING → CANCELLED.
   *
   * Not from PARTIAL: some of those goods are on a shelf and their
   * movements are already in the ledger, so marking the order cancelled would
   * claim they never arrived. Short-closing the outstanding part is a real
   * workflow, but a different one, and Phase 6 does not implement it.
   */
  async cancel(
    context: CompanyContext,
    actor: AuthUser,
    orderId: string,
  ): Promise<PurchaseOrderDocument> {
    const order = await this.findByIdOrThrow(context, orderId);
    this.assertStatus(order, CANCELLABLE_STATUSES, 'cancelled');

    const updated = await this.orderModel
      .findOneAndUpdate(
        {
          _id: order._id,
          company: new Types.ObjectId(context.id),
          // Conditional against the SAME set the check above used, so a receipt
          // committing in between cannot be cancelled out from under itself.
          status: { $in: [...CANCELLABLE_STATUSES] },
        },
        {
          $set: {
            status: PurchaseOrderStatus.CANCELLED,
            cancelledAt: new Date(),
            cancelledBy: new Types.ObjectId(actor.id),
          },
        },
        { returnDocument: 'after' },
      )
      .exec();

    if (updated === null) {
      throw new AppException(
        ErrorCode.PURCHASE_ORDER_INVALID_STATUS,
        'This purchase order changed while you were cancelling it. Reload and try again.',
        HttpStatus.CONFLICT,
      );
    }

    await this.audit.record(context, actor, {
      action: AuditAction.PURCHASE_CANCELLED,
      targetType: AuditTargetType.PURCHASE_ORDER,
      targetId: updated._id,
      summary: `Cancelled purchase order ${auditText(updated.purchaseOrderNumber, 40)}`,
      metadata: {
        purchaseOrderNumber: updated.purchaseOrderNumber,
        supplierId: updated.supplier.toString(),
        // The status it was cancelled FROM: cancelling a draft nobody had sent
        // and cancelling an order a supplier is already acting on are very
        // different acts, and the record should not make them look the same.
        previousStatus: order.status,
      },
    });

    return updated;
  }

  /* ---------------------------------------------------------------------- */
  /* Internals                                                              */
  /* ---------------------------------------------------------------------- */

  /**
   * The next number for this company and year: `PO-2026-000124`.
   *
   * `$inc` on ONE document, atomically, with an upsert for the first caller of
   * the year. The obvious alternative — count the existing orders and add one —
   * is wrong under concurrency: two requests counting at the same instant both
   * get N and both try to write N+1. That is the normal outcome of two people
   * pressing the button together, not a rare race.
   *
   * Taken OUTSIDE any transaction and after validation. A number is therefore
   * burned if the insert then fails, leaving gaps in the sequence — which is
   * deliberate and normal in purchasing systems. The alternative, holding the
   * counter inside the order's transaction, would serialise every concurrent
   * creation on one hot document to buy contiguity nobody needs.
   *
   * Keyed by the YEAR OF THE ORDER DATE rather than of "now", so an order
   * back-dated to December gets a December number. The year is part of the
   * printed number, so the two must agree.
   */
  private async nextOrderNumber(companyId: string, orderDate: Date): Promise<string> {
    const year = orderDate.getUTCFullYear();
    const sequence = await this.sequences.next(companyId, PURCHASE_ORDER_SEQUENCE, year);
    return `PO-${String(year)}-${String(sequence).padStart(6, '0')}`;
  }

  /**
   * Validates the requested lines and turns them into stored items.
   *
   * Every variant is resolved SCOPED TO THE COMPANY, so an id from another
   * tenant is simply not found — which is both the correct answer and the safe
   * one, since a distinct "exists but not yours" would leak the other tenant's
   * catalog.
   */
  private async buildItems(
    context: CompanyContext,
    requested: readonly PurchaseOrderItemDto[],
  ): Promise<PurchaseOrderItem[]> {
    if (requested.length === 0) {
      throw new AppException(
        ErrorCode.PURCHASE_ORDER_EMPTY,
        'A purchase order needs at least one item.',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Two lines for one variant would make "how many are outstanding for this
    // variant" ambiguous and give receiving two equally valid targets. Rejected
    // rather than merged, because merging would silently discard one of the two
    // prices the caller supplied.
    const seen = new Set<string>();
    for (const item of requested) {
      if (seen.has(item.variant)) {
        throw new AppException(
          ErrorCode.PURCHASE_ITEM_DUPLICATE,
          'Each variant may appear only once on a purchase order. Combine the quantities instead.',
          HttpStatus.BAD_REQUEST,
        );
      }
      seen.add(item.variant);
    }

    const variants = await this.assertVariantsUsable(
      context,
      requested.map((item) => new Types.ObjectId(item.variant)),
    );

    return requested.map((item) => ({
      // A fresh id per line, minted here so receiving has a stable handle from
      // the moment the order exists.
      _id: new Types.ObjectId(),
      variant: variants.get(item.variant)!._id,
      orderedQuantity: item.orderedQuantity,
      receivedQuantity: 0,
      returnedQuantity: 0,
      unitPurchasePricePaise: item.unitPurchasePricePaise,
    }));
  }

  /**
   * Loads the variants and refuses unless every one is this company's and active.
   *
   * Returns them keyed by id so the caller does not have to re-query.
   */
  private async assertVariantsUsable(
    context: CompanyContext,
    variantIds: readonly Types.ObjectId[],
  ): Promise<Map<string, ProductVariantDocument>> {
    const company = new Types.ObjectId(context.id);

    const found = await this.variantModel
      .find({ _id: { $in: [...variantIds] }, company })
      .exec();

    const byId = new Map(found.map((variant) => [variant._id.toString(), variant]));

    for (const variantId of variantIds) {
      const variant = byId.get(variantId.toString());

      if (variant === undefined) {
        throw new AppException(
          ErrorCode.VARIANT_NOT_FOUND,
          'One of the selected product variants could not be found.',
          HttpStatus.NOT_FOUND,
        );
      }

      if (!variant.isActive) {
        throw new AppException(
          ErrorCode.VARIANT_INACTIVE,
          `"${variant.sku}" is inactive and cannot be ordered.`,
          HttpStatus.CONFLICT,
        );
      }
    }

    return byId;
  }

  /**
   * The order's value, in integer paise.
   *
   * From `orderedQuantity`, not from what has been received: this is what the
   * order committed to, and a short delivery does not retrospectively change
   * what was agreed.
   */
  private computeSubtotal(items: readonly PurchaseOrderItem[]): number {
    return items.reduce(
      (sum, item) => sum + item.orderedQuantity * item.unitPurchasePricePaise,
      0,
    );
  }

  private assertStatus(
    order: PurchaseOrderDocument,
    allowed: ReadonlySet<PurchaseOrderStatus>,
    verb: string,
  ): void {
    if (allowed.has(order.status)) return;

    // The message names the CURRENT state, so the caller can tell "too late"
    // from "too early" without a second request.
    throw new AppException(
      ErrorCode.PURCHASE_ORDER_INVALID_STATUS,
      `A purchase order that is ${PURCHASE_ORDER_STATUS_LABEL[order.status].toLowerCase()} cannot be ${verb}.`,
      HttpStatus.CONFLICT,
    );
  }

  /**
   * Parses and bounds the order date.
   *
   * Defaults to now when absent. Refused if it is meaningfully in the FUTURE:
   * an order is placed when it is placed, and a date next month is a typo. The
   * past is unbounded on purpose — back-dating a paper order somebody is
   * entering a week later is exactly what this field is for.
   */
  private resolveOrderDate(raw: string | undefined): Date {
    if (raw === undefined) return new Date();

    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'orderDate is not a valid date.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (parsed.getTime() > Date.now() + ORDER_DATE_FUTURE_TOLERANCE_MS) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'orderDate cannot be in the future.',
        HttpStatus.BAD_REQUEST,
      );
    }

    return parsed;
  }

  /**
   * Parses the expected delivery date.
   *
   * May be in the future — that is the entire point of it. May NOT be before the
   * order date, which would mean the goods arrived before anybody asked for them.
   */
  private resolveExpectedDate(raw: string | undefined, orderDate: Date): Date | undefined {
    if (raw === undefined) return undefined;

    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'expectedDate is not a valid date.',
        HttpStatus.BAD_REQUEST,
      );
    }

    if (parsed.getTime() < orderDate.getTime()) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        'expectedDate cannot be before the order date.',
        HttpStatus.BAD_REQUEST,
      );
    }

    return parsed;
  }

  /**
   * Turns a `from`/`to` pair into a range clause, or null when neither is given.
   *
   * An inverted range is REFUSED rather than quietly returning nothing: an empty
   * result would read as "no orders in that period" when the real problem is a
   * window that runs backwards.
   */
  private resolveDateRange(
    from: string | undefined,
    to: string | undefined,
  ): Record<string, Date> | null {
    if (from === undefined && to === undefined) return null;

    const range: Record<string, Date> = {};

    if (from !== undefined) {
      const parsed = new Date(from);
      if (Number.isNaN(parsed.getTime())) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          '`from` is not a valid date.',
          HttpStatus.BAD_REQUEST,
        );
      }
      range['$gte'] = parsed;
    }

    if (to !== undefined) {
      const parsed = new Date(to);
      if (Number.isNaN(parsed.getTime())) {
        throw new AppException(
          ErrorCode.VALIDATION_ERROR,
          '`to` is not a valid date.',
          HttpStatus.BAD_REQUEST,
        );
      }
      range['$lte'] = parsed;
    }

    const lower = range['$gte'];
    const upper = range['$lte'];
    if (lower !== undefined && upper !== undefined && lower.getTime() > upper.getTime()) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        '`from` must not be after `to`.',
        HttpStatus.BAD_REQUEST,
      );
    }

    return range;
  }

  /** Resolves a supplier-name search to ids, capped. See MAX_RESOLVED_SUPPLIERS. */
  private async resolveSuppliersByName(
    company: Types.ObjectId,
    pattern: RegExp,
  ): Promise<Types.ObjectId[]> {
    const matches = await this.supplierIdsMatching(company, pattern);
    return matches;
  }

  private async supplierIdsMatching(
    company: Types.ObjectId,
    pattern: RegExp,
  ): Promise<Types.ObjectId[]> {
    // Reaches the supplier collection through the order model's connection
    // rather than injecting the model, so this service keeps one dependency on
    // suppliers (the service) instead of two.
    const supplierModel = this.orderModel.db.model<{ _id: Types.ObjectId }>('Supplier');

    const found = await supplierModel
      .find({ company, name: pattern })
      .select({ _id: 1 })
      .limit(MAX_RESOLVED_SUPPLIERS)
      .exec();

    return found.map((supplier) => supplier._id);
  }
}
