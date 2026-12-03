import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type QueryFilter } from 'mongoose';

import {
  AppException,
  ErrorCode,
  containsIgnoreCase,
  paginate,
  type PaginatedResult,
} from '@/common';
import { AuditService, auditText } from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';
import type { CompanyContext } from '@/modules/authz/authz.types';
import {
  ProductVariant,
  type ProductVariantDocument,
} from '@/modules/catalog/schemas/product-variant.schema';
import { SALE_SEQUENCE } from '@/modules/sequences/schemas/sequence-counter.schema';
import { SequenceService } from '@/modules/sequences/sequence.service';
import type { AuthUser } from '@/modules/users/dto/auth-user.dto';

import { CustomersService } from './customers.service';
import type {
  CreateSaleDto,
  CustomerSalesQueryDto,
  SaleItemDto,
  SaleQueryDto,
  UpdateSaleDto,
} from './dto/sales-request.dto';
import { SaleSort } from './dto/sales-request.dto';
import {
  CANCELLABLE_STATUSES,
  CONFIRMABLE_STATUSES,
  EDITABLE_STATUSES,
  SALE_STATUS_LABEL,
  SaleStatus,
} from './enums/sale-status.enum';
import { Sale, type SaleDocument, type SaleItem } from './schemas/sale.schema';

const DUPLICATE_KEY_ERROR_CODE = 11000;

const NOT_FOUND_MESSAGE = 'Sale not found.';

/**
 * How far ahead of the server's clock an order date may sit.
 *
 * Not zero, because a device in a timezone ahead of UTC legitimately calls
 * "today" a date the server has not reached yet. One day absorbs every real
 * timezone and still rejects a sale dated next month, which is a typo.
 */
const ORDER_DATE_FUTURE_TOLERANCE_MS = 24 * 60 * 60 * 1000;

/** Sort vocabulary, resolved through this map and never from raw input. */
const SORT_SPECS: Readonly<Record<SaleSort, Record<string, 1 | -1>>> = {
  [SaleSort.NEWEST]: { createdAt: -1 },
  [SaleSort.OLDEST]: { createdAt: 1 },
  [SaleSort.ORDER_DATE_DESC]: { orderDate: -1, createdAt: -1 },
  [SaleSort.ORDER_DATE_ASC]: { orderDate: 1, createdAt: 1 },
  [SaleSort.STATUS]: { status: 1, createdAt: -1 },
  [SaleSort.SUBTOTAL_DESC]: { subtotalPaise: -1, createdAt: -1 },
  [SaleSort.SUBTOTAL_ASC]: { subtotalPaise: 1, createdAt: -1 },
};

/**
 * Cap on how many customers a name search resolves to before feeding the sales
 * query. Past this the right shape is an aggregation with a `$lookup`; see
 * `docs/sales.md`.
 */
const MAX_RESOLVED_CUSTOMERS = 500;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDuplicateKeyError(value: unknown): boolean {
  return isRecord(value) && value['code'] === DUPLICATE_KEY_ERROR_CODE;
}

/**
 * Sales: drafting, confirming, cancelling and reading.
 *
 * FULFILMENT AND RETURNS ARE NOT HERE. They live in `SalesFulfillmentService`,
 * because they are the operations that reach into the inventory engine and they
 * carry their own transaction, idempotency and concurrency rules. Keeping them
 * separate stops those rules leaking into the ordinary CRUD paths.
 *
 * NOTHING HERE TOUCHES STOCK. A draft touches nothing, and neither does a
 * confirmation — that is the central decision of Phase 7, and the reason this
 * service has no inventory dependency at all to tempt anyone with.
 *
 * STATUS IS OWNED BY THIS SERVICE AND THE FULFILMENT SERVICE. No DTO carries a
 * status field and no method accepts one — see `SaleStatus`.
 *
 * @see docs/sales.md
 */
@Injectable()
export class SalesService {
  constructor(
    @InjectModel(Sale.name)
    private readonly saleModel: Model<SaleDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    private readonly customers: CustomersService,
    private readonly sequences: SequenceService,
    private readonly audit: AuditService,
  ) {}

  /* ---------------------------------------------------------------------- */
  /* Reads                                                                  */
  /* ---------------------------------------------------------------------- */

  async list(context: CompanyContext, query: SaleQueryDto): Promise<PaginatedResult<SaleDocument>> {
    const company = new Types.ObjectId(context.id);

    // Assembled field by field from validated properties — never spread from a
    // request object. See `common/query-safety.ts`.
    const filter: QueryFilter<SaleDocument> = { company };

    if (query.status !== undefined) {
      filter.status = query.status;
    }

    if (query.customer !== undefined) {
      // Scoped to the company, so a customer id from another tenant narrows the
      // result to nothing rather than reaching across the boundary.
      filter.customer = new Types.ObjectId(query.customer);
    }

    const dateRange = this.resolveDateRange(query.from, query.to);
    if (dateRange !== null) {
      filter.orderDate = dateRange;
    }

    const search = containsIgnoreCase(query.search);
    if (search !== null) {
      // The customer's name and phone live on another collection, so they are
      // resolved to ids first and fed in as an `$in`. The sale number is on this
      // document and matches directly.
      const customerIds = await this.customers.idsMatching(
        company,
        search,
        MAX_RESOLVED_CUSTOMERS,
      );

      filter.$or = [
        { salesOrderNumber: search },
        ...(customerIds.length === 0 ? [] : [{ customer: { $in: customerIds } }]),
      ];
    }

    const sort = SORT_SPECS[query.sort ?? SaleSort.NEWEST];

    const [items, total] = await Promise.all([
      this.saleModel.find(filter).sort(sort).skip(query.skip).limit(query.limit).exec(),
      this.saleModel.countDocuments(filter).exec(),
    ]);

    return paginate(items, total, { page: query.page, limit: query.limit });
  }

  /**
   * Everything one customer has bought.
   *
   * The customer is resolved FIRST, scoped to the company. Without that, an
   * unknown or foreign id would fall through to a filter of
   * `{company, customer: <that id>}` — which returns nothing, and reads as "this
   * customer has bought nothing" rather than "no such customer". Worse, a
   * malformed id that failed to cast could drop the clause entirely and return
   * every sale in the company.
   */
  async listForCustomer(
    context: CompanyContext,
    customerId: string,
    query: CustomerSalesQueryDto,
  ): Promise<PaginatedResult<SaleDocument>> {
    const customer = await this.customers.findByIdOrThrow(context, customerId);

    const filter = {
      company: new Types.ObjectId(context.id),
      customer: customer._id,
    };

    const [items, total] = await Promise.all([
      this.saleModel.find(filter).sort({ createdAt: -1 }).skip(query.skip).limit(query.limit).exec(),
      this.saleModel.countDocuments(filter).exec(),
    ]);

    return paginate(items, total, { page: query.page, limit: query.limit });
  }

  /**
   * Loads one sale, scoped to the caller's company.
   *
   * A sale belonging to another tenant reads as NOT FOUND rather than forbidden —
   * distinguishing the two would confirm another company holds that id. The
   * company is part of the FILTER rather than checked after loading, so a foreign
   * document is never in memory at all.
   */
  async findByIdOrThrow(context: CompanyContext, saleId: string): Promise<SaleDocument> {
    if (!Types.ObjectId.isValid(saleId)) {
      throw new AppException(ErrorCode.SALE_NOT_FOUND, NOT_FOUND_MESSAGE, HttpStatus.NOT_FOUND);
    }

    const sale = await this.saleModel
      .findOne({ _id: new Types.ObjectId(saleId), company: new Types.ObjectId(context.id) })
      .exec();

    if (sale === null) {
      throw new AppException(ErrorCode.SALE_NOT_FOUND, NOT_FOUND_MESSAGE, HttpStatus.NOT_FOUND);
    }

    return sale;
  }

  /* ---------------------------------------------------------------------- */
  /* Writes                                                                 */
  /* ---------------------------------------------------------------------- */

  /**
   * Creates a DRAFT. Never anything else, and never any stock.
   *
   * Confirming is a separate, explicit act, so agreeing a sale with a customer is
   * something somebody chose to do rather than a side effect of filling a form.
   */
  async create(
    context: CompanyContext,
    actor: AuthUser,
    dto: CreateSaleDto,
  ): Promise<SaleDocument> {
    const company = new Types.ObjectId(context.id);

    // Must be active when one is named at all: a sale to somebody the business
    // has stopped dealing with should be caught now, not at confirmation.
    const customer =
      dto.customer === undefined
        ? null
        : await this.customers.findActiveOrThrow(context, dto.customer);

    const items = await this.buildItems(context, dto.items);
    const orderDate = this.resolveOrderDate(dto.orderDate);

    // Taken AFTER validation, so a rejected request does not burn a number.
    const salesOrderNumber = await this.nextSaleNumber(context.id, orderDate);

    let sale: SaleDocument;
    try {
      sale = await this.saleModel.create({
        company,
        ...(customer === null ? {} : { customer: customer._id }),
        salesOrderNumber,
        status: SaleStatus.DRAFT,
        orderDate,
        items,
        subtotalPaise: this.computeSubtotal(items),
        ...(dto.notes === undefined ? {} : { notes: dto.notes }),
        createdBy: new Types.ObjectId(actor.id),
      });
    } catch (error: unknown) {
      if (isDuplicateKeyError(error)) {
        // The counter hands out distinct values, so this is close to
        // unreachable — it would mean two callers got the same sequence.
        throw new AppException(
          ErrorCode.SALE_NUMBER_EXISTS,
          'That sale number is already in use. Please try again.',
          HttpStatus.CONFLICT,
        );
      }
      throw error;
    }

    /*
     * The sale NUMBER and the customer ID — section 29.
     *
     * Not the customer's name, phone or address: `customerId` resolves to all
     * of that for anyone entitled to look, and duplicating it here would put
     * personal data in an immutable collection that no correction can reach.
     * The lines are on the sale.
     */
    await this.audit.record(context, actor, {
      action: AuditAction.SALE_CREATED,
      targetType: AuditTargetType.SALE,
      targetId: sale._id,
      summary: `Created sale ${auditText(sale.salesOrderNumber, 40)}`,
      metadata: {
        salesOrderNumber: sale.salesOrderNumber,
        ...(customer === null ? {} : { customerId: customer._id.toString() }),
        itemCount: sale.items.length,
        subtotalPaise: sale.subtotalPaise,
      },
    });

    return sale;
  }

  /**
   * Edits a DRAFT.
   *
   * The status guard is in the UPDATE FILTER as well as checked here, so a
   * request that races a concurrent confirm cannot edit a sale that has just
   * become CONFIRMED — the update simply does not match, and the caller is told
   * the sale is no longer editable rather than silently rewriting agreed terms.
   */
  async update(context: CompanyContext, saleId: string, dto: UpdateSaleDto): Promise<SaleDocument> {
    const sale = await this.findByIdOrThrow(context, saleId);
    this.assertStatus(sale, EDITABLE_STATUSES, 'edited');

    const changes: Record<string, unknown> = {};
    const unset: Record<string, ''> = {};

    if (dto.customer !== undefined) {
      if (dto.customer === null) {
        // An explicit null turns the sale into a walk-in. `$unset` rather than
        // setting null, so the sparse customer index keeps excluding it.
        unset['customer'] = '';
      } else {
        const customer = await this.customers.findActiveOrThrow(context, dto.customer);
        changes['customer'] = customer._id;
      }
    }

    if (dto.items !== undefined) {
      const items = await this.buildItems(context, dto.items);
      changes['items'] = items;
      // Recomputed here, never accepted from the client. The subtotal is stored
      // only so the list screen need not load every line; it is derived, and
      // this is the one place it is derived.
      changes['subtotalPaise'] = this.computeSubtotal(items);
    }

    if (dto.orderDate !== undefined) {
      changes['orderDate'] = this.resolveOrderDate(dto.orderDate);
    }

    if (dto.notes !== undefined) changes['notes'] = dto.notes;

    const updated = await this.saleModel
      .findOneAndUpdate(
        {
          _id: sale._id,
          company: new Types.ObjectId(context.id),
          // The guard that matters. Without it, a confirm landing between the
          // read above and this write would be silently overwritten — and the
          // fulfilment fingerprint is computed over these very lines, so a late
          // edit would change what a confirmed sale means.
          status: SaleStatus.DRAFT,
        },
        {
          ...(Object.keys(changes).length > 0 ? { $set: changes } : {}),
          ...(Object.keys(unset).length > 0 ? { $unset: unset } : {}),
        },
        { returnDocument: 'after' },
      )
      .exec();

    if (updated === null) {
      throw new AppException(
        ErrorCode.SALE_INVALID_STATUS,
        'This sale changed while you were editing it. Reload and try again.',
        HttpStatus.CONFLICT,
      );
    }

    return updated;
  }

  /**
   * DRAFT → CONFIRMED. The commercial commitment.
   *
   * REVALIDATES rather than trusting what the draft happens to hold: a variant
   * may have been retired, or the customer deactivated, in the time between
   * writing the sale and agreeing it.
   *
   * STILL NO STOCK MOVES. This is the step people expect to consume inventory
   * and it deliberately does not — see `SaleStatus`.
   */
  async confirm(context: CompanyContext, actor: AuthUser, saleId: string): Promise<SaleDocument> {
    const sale = await this.findByIdOrThrow(context, saleId);
    this.assertStatus(sale, CONFIRMABLE_STATUSES, 'confirmed');

    if (sale.items.length === 0) {
      throw new AppException(
        ErrorCode.SALE_EMPTY,
        'Add at least one item before confirming this sale.',
        HttpStatus.BAD_REQUEST,
      );
    }

    // The customer may have been deactivated since the draft was written.
    // Refused rather than confirmed, because deactivating somebody is how a
    // business says it has stopped selling to them.
    if (sale.customer !== undefined) {
      await this.customers.findActiveOrThrow(context, sale.customer.toString());
    }

    // Retired variants cannot be sold. Caught now rather than at fulfilment, so
    // the problem surfaces before anybody is promised anything.
    await this.assertVariantsSellable(
      context,
      sale.items.map((item) => item.variant),
    );

    const updated = await this.saleModel
      .findOneAndUpdate(
        {
          _id: sale._id,
          company: new Types.ObjectId(context.id),
          // Conditional, so two concurrent confirms cannot both succeed and
          // stamp different confirmedBy values on one sale.
          status: SaleStatus.DRAFT,
        },
        {
          $set: {
            status: SaleStatus.CONFIRMED,
            confirmedAt: new Date(),
            confirmedBy: new Types.ObjectId(actor.id),
          },
        },
        { returnDocument: 'after' },
      )
      .exec();

    if (updated === null) {
      throw new AppException(
        ErrorCode.SALE_INVALID_STATUS,
        'This sale is no longer a draft.',
        HttpStatus.CONFLICT,
      );
    }

    // After the CONDITIONAL update, so exactly one of two concurrent confirms
    // records the event — the loser threw above having recorded nothing.
    await this.audit.record(context, actor, {
      action: AuditAction.SALE_CONFIRMED,
      targetType: AuditTargetType.SALE,
      targetId: updated._id,
      summary: `Confirmed sale ${auditText(updated.salesOrderNumber, 40)}`,
      metadata: {
        salesOrderNumber: updated.salesOrderNumber,
        itemCount: updated.items.length,
        subtotalPaise: updated.subtotalPaise,
      },
    });

    return updated;
  }

  /**
   * DRAFT or CONFIRMED → CANCELLED.
   *
   * Not from FULFILLED: those goods have left and their SALE movement is in the
   * ledger, so cancelling would claim they never went. Taking them back is a
   * RETURN, which records the goods coming back rather than erasing the fact
   * they left.
   */
  async cancel(context: CompanyContext, actor: AuthUser, saleId: string): Promise<SaleDocument> {
    const sale = await this.findByIdOrThrow(context, saleId);
    this.assertStatus(sale, CANCELLABLE_STATUSES, 'cancelled');

    const updated = await this.saleModel
      .findOneAndUpdate(
        {
          _id: sale._id,
          company: new Types.ObjectId(context.id),
          // Conditional against the SAME set the check above used. Without this
          // a fulfilment committing in between would be overwritten by a
          // cancellation, leaving stock issued against a cancelled sale.
          status: { $in: [...CANCELLABLE_STATUSES] },
        },
        {
          $set: {
            status: SaleStatus.CANCELLED,
            cancelledAt: new Date(),
            cancelledBy: new Types.ObjectId(actor.id),
          },
        },
        { returnDocument: 'after' },
      )
      .exec();

    if (updated === null) {
      throw new AppException(
        ErrorCode.SALE_INVALID_STATUS,
        'This sale changed while you were cancelling it. Reload and try again.',
        HttpStatus.CONFLICT,
      );
    }

    await this.audit.record(context, actor, {
      action: AuditAction.SALE_CANCELLED,
      targetType: AuditTargetType.SALE,
      targetId: updated._id,
      summary: `Cancelled sale ${auditText(updated.salesOrderNumber, 40)}`,
      metadata: {
        salesOrderNumber: updated.salesOrderNumber,
        // Cancelling a draft and cancelling a sale a customer has agreed to are
        // different acts, and the record should not flatten them.
        previousStatus: sale.status,
      },
    });

    return updated;
  }

  /* ---------------------------------------------------------------------- */
  /* Internals                                                              */
  /* ---------------------------------------------------------------------- */

  /**
   * The next number for this company and year: `SO-2026-000214`.
   *
   * Delegated to the shared `SequenceService`, which uses an atomic `$inc` on one
   * document. See there for why counting existing sales and adding one is wrong.
   *
   * Keyed by the YEAR OF THE ORDER DATE rather than of "now", so a back-dated
   * sale gets a matching number — the year is part of the printed number, so the
   * two must agree.
   */
  private async nextSaleNumber(companyId: string, orderDate: Date): Promise<string> {
    const year = orderDate.getUTCFullYear();
    const sequence = await this.sequences.next(companyId, SALE_SEQUENCE, year);
    return `SO-${String(year)}-${String(sequence).padStart(6, '0')}`;
  }

  /**
   * Validates the requested lines and turns them into stored items.
   *
   * Every variant is resolved SCOPED TO THE COMPANY, so an id from another tenant
   * is simply not found — which is both the correct answer and the safe one,
   * since a distinct "exists but not yours" would leak the other tenant's
   * catalog.
   */
  private async buildItems(
    context: CompanyContext,
    requested: readonly SaleItemDto[],
  ): Promise<SaleItem[]> {
    if (requested.length === 0) {
      throw new AppException(
        ErrorCode.SALE_EMPTY,
        'A sale needs at least one item.',
        HttpStatus.BAD_REQUEST,
      );
    }

    // Two lines for one variant would make "how many of this did we sell" read
    // twice, and give fulfilment two separate decrements to apply against one
    // stock position — each individually affordable, together not. Rejected
    // rather than merged, because merging silently discards one of the two
    // prices the caller supplied.
    const seen = new Set<string>();
    for (const item of requested) {
      if (seen.has(item.variant)) {
        throw new AppException(
          ErrorCode.SALE_ITEM_DUPLICATE,
          'Each variant may appear only once on a sale. Combine the quantities instead.',
          HttpStatus.BAD_REQUEST,
        );
      }
      seen.add(item.variant);
    }

    const variants = await this.assertVariantsSellable(
      context,
      requested.map((item) => new Types.ObjectId(item.variant)),
    );

    return requested.map((item) => ({
      // A fresh id per line, minted here so fulfilment has a stable handle from
      // the moment the sale exists — the ledger keys are derived from it.
      _id: new Types.ObjectId(),
      variant: variants.get(item.variant)!._id,
      quantity: item.quantity,
      unitSellingPricePaise: item.unitSellingPricePaise,
    }));
  }

  /**
   * Loads the variants and refuses unless every one is this company's and active.
   *
   * Returns them keyed by id so the caller need not re-query.
   */
  private async assertVariantsSellable(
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
          `"${variant.sku}" is inactive and cannot be sold.`,
          HttpStatus.CONFLICT,
        );
      }
    }

    return byId;
  }

  /**
   * The sale's value, in integer paise.
   *
   * Integer arithmetic throughout — `quantity` and `unitSellingPricePaise` are
   * both integers, so their product and sum are exact. This is the whole reason
   * money is stored in paise rather than rupees; see `common/money.ts`.
   */
  private computeSubtotal(items: readonly SaleItem[]): number {
    return items.reduce((sum, item) => sum + item.quantity * item.unitSellingPricePaise, 0);
  }

  private assertStatus(
    sale: SaleDocument,
    allowed: ReadonlySet<SaleStatus>,
    verb: string,
  ): void {
    if (allowed.has(sale.status)) return;

    // The message names the CURRENT state, so the caller can tell "too late"
    // from "too early" without a second request.
    throw new AppException(
      ErrorCode.SALE_INVALID_STATUS,
      `A sale that is ${SALE_STATUS_LABEL[sale.status].toLowerCase()} cannot be ${verb}.`,
      HttpStatus.CONFLICT,
    );
  }

  /**
   * Parses and bounds the order date.
   *
   * Defaults to now when absent. Refused if meaningfully in the FUTURE — a sale
   * happens when it happens, and a date next month is a typo. The past is
   * unbounded on purpose: entering yesterday's counter sales is exactly what the
   * field is for.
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
   * Turns a `from`/`to` pair into a range clause, or null when neither is given.
   *
   * An inverted range is REFUSED rather than quietly returning nothing: an empty
   * result would read as "no sales in that period" when the real problem is a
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
}
