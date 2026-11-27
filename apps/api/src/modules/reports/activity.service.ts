import { SizeType } from '@/modules/catalog/enums/size-type.enum';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { paginate, type PaginatedResult } from '@/common/types/paginated';
import type { CompanyContext } from '@/modules/authz/authz.types';
import { INVENTORY_LOCATION_LABEL } from '@/modules/inventory/enums/inventory-location.enum';
import {
  MovementReferenceType,
  MovementType,
} from '@/modules/inventory/enums/movement-type.enum';
import {
  InventoryMovement,
  type InventoryMovementDocument,
} from '@/modules/inventory/schemas/inventory-movement.schema';
import {
  ProductVariant,
  type ProductVariantDocument,
} from '@/modules/catalog/schemas/product-variant.schema';
import { Product, type ProductDocument } from '@/modules/catalog/schemas/product.schema';
import {
  PurchaseReceipt,
  type PurchaseReceiptDocument,
} from '@/modules/purchasing/schemas/purchase-receipt.schema';
import { Sale, type SaleDocument } from '@/modules/sales/schemas/sale.schema';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';

import { ActivityKind } from './dto/reports-request.dto';
import type { ActivityEntryView, ActivityType } from './dto/reports-response.dto';
import { companyFilter, dateRange } from './report-aggregation';
import type { ReportPeriod } from './report-period';

/**
 * How deep the feed can be paged.
 *
 * An n-way merge has to read `skip + limit` from EVERY source to know which
 * entries win, so page 30 of a 20-row feed reads 2,400 documents to show 20.
 * The cap is what stops a client turning a recent-activity panel into an
 * unbounded history scan.
 *
 * This is a real functional limit, not a formality: the feed shows the most
 * recent 200 events and no more. Older records are not lost — they are in the
 * sales, purchase and movement histories, which are properly paginated and
 * indexed for exactly that. If the feed ever needs to go deeper, the answer is a
 * `before=<timestamp>` cursor rather than a bigger number here, because a cursor
 * reads `limit` rows per source per page no matter how far down you are.
 */
export const MAX_ACTIVITY_WINDOW = 200;

/** An entry before its labels have been resolved. */
interface RawEntry {
  id: string;
  type: ActivityType;
  at: Date;
  title: string;
  description: string;
  referenceType: 'SALE' | 'PURCHASE_ORDER' | 'INVENTORY_MOVEMENT';
  referenceId: string | null;
  performedBy: Types.ObjectId | null;
  units: number | null;
}

/**
 * The recent-activity feed. Read-only.
 *
 * FOUR SOURCES, NO DUPLICATES. Sales, purchase receipts and MANUAL inventory
 * movements — where "manual" means a ledger entry no purchase or sale raised.
 * The engine marks those with a PURCHASE_ORDER or SALE `referenceType`;
 * hand-driven work carries none, except a transfer, whose legs carry TRANSFER
 * (their transfer record).
 *
 * That exclusion is the whole design. Fulfilling a three-line sale writes three
 * SALE movements; including them would show one sale four times — once as itself
 * and once per line — which is how an activity feed becomes unreadable on the
 * busiest day of the month. A sale appears as a sale, a delivery as a delivery,
 * and the ledger contributes only the operations that have no feed source of
 * their own: adjustments, transfers, and hand-keyed stock in and out.
 *
 * EVERY SOURCE IS DATE-BOUNDED, SORTED BY ITS OWN INDEX AND LIMITED. No source
 * is scanned; each is a bounded index walk that stops early.
 *
 * @see docs/reports.md
 */
@Injectable()
export class ActivityService {
  constructor(
    @InjectModel(Sale.name) private readonly saleModel: Model<SaleDocument>,
    @InjectModel(PurchaseReceipt.name)
    private readonly receiptModel: Model<PurchaseReceiptDocument>,
    @InjectModel(InventoryMovement.name)
    private readonly movementModel: Model<InventoryMovementDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(Product.name) private readonly productModel: Model<ProductDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
  ) {}

  async feed(
    context: CompanyContext,
    period: ReportPeriod,
    options: { page: number; limit: number; kind?: ActivityKind | undefined },
  ): Promise<PaginatedResult<ActivityEntryView>> {
    const { page, limit, kind } = options;
    const skip = (page - 1) * limit;

    // How far each source must be read for the merge to be correct at this
    // offset — never more than the window.
    const depth = Math.min(skip + limit, MAX_ACTIVITY_WINDOW);

    const wants = (candidate: ActivityKind): boolean => kind === undefined || kind === candidate;

    const [sales, returns, receipts, movements] = await Promise.all([
      wants(ActivityKind.SALE) ? this.fulfilledSales(context, period, depth) : [],
      wants(ActivityKind.SALE) ? this.returnedSales(context, period, depth) : [],
      wants(ActivityKind.PURCHASE) ? this.receipts(context, period, depth) : [],
      wants(ActivityKind.INVENTORY) ? this.manualMovements(context, period, depth) : [],
    ]);

    const merged = [...sales, ...returns, ...receipts, ...movements].sort(
      // Newest first. Ties broken by id so the order is STABLE: two events in
      // the same millisecond must not swap places between two requests, or a
      // client paging through the feed would see one twice and miss the other.
      (left, right) =>
        right.at.getTime() - left.at.getTime() || (left.id < right.id ? 1 : -1),
    );

    /*
     * `total` COMES FROM REAL COUNTS, not from the merge.
     *
     * The merge only ever fetched `depth` rows per source, and `depth` is
     * `skip + limit` — twenty on the first page. Deriving the total from what
     * the merge happened to hold would report "80 events" on page one of a feed
     * with hundreds, and `hasMore` would then be false on a feed that plainly
     * has more. Four counts, each an index-served COUNT_SCAN over a bounded
     * range, are a small price for a number that is not a lie inside a shared
     * pagination envelope.
     *
     * Capped at the window, because that IS what the feed exposes.
     */
    const total = Math.min(await this.countSources(context, period, kind), MAX_ACTIVITY_WINDOW);
    const window = merged.slice(skip, skip + limit);

    return paginate(await this.resolveActors(window), total, { page, limit });
  }

  /** How many events the period actually holds, across every included source. */
  private async countSources(
    context: CompanyContext,
    period: ReportPeriod,
    kind: ActivityKind | undefined,
  ): Promise<number> {
    const company = companyFilter(context.id);
    const wants = (candidate: ActivityKind): boolean => kind === undefined || kind === candidate;

    const counts = await Promise.all([
      wants(ActivityKind.SALE)
        ? this.saleModel
            .countDocuments({ ...company, 'fulfillment.at': dateRange(period) })
            .exec()
        : 0,
      wants(ActivityKind.SALE)
        ? this.saleModel
            .countDocuments({ ...company, 'returnRecord.at': dateRange(period) })
            .exec()
        : 0,
      wants(ActivityKind.PURCHASE)
        ? this.receiptModel.countDocuments({ ...company, receivedAt: dateRange(period) }).exec()
        : 0,
      wants(ActivityKind.INVENTORY)
        ? this.movementModel.countDocuments(this.movementFilter(context, period)).exec()
        : 0,
    ]);

    return counts.reduce((sum, count) => sum + count, 0);
  }

  /* ------------------------------------------------------------------ */
  /* Sources                                                            */
  /* ------------------------------------------------------------------ */

  /** Served by `{company, 'fulfillment.at'}` — a bounded, ordered index walk. */
  private async fulfilledSales(
    context: CompanyContext,
    period: ReportPeriod,
    depth: number,
  ): Promise<RawEntry[]> {
    const sales = await this.saleModel
      .find({ ...companyFilter(context.id), 'fulfillment.at': dateRange(period) })
      .select({ salesOrderNumber: 1, items: 1, fulfillment: 1 })
      .sort({ 'fulfillment.at': -1 })
      .limit(depth)
      .lean()
      .exec();

    return sales.map((sale) => {
      const units = sale.items.reduce((sum, item) => sum + item.quantity, 0);
      const location = sale.fulfillment?.location;

      return {
        // Prefixed so two sources cannot collide, and so the same sale appearing
        // as both a fulfilment and a return gets two distinct rows.
        id: `sale-fulfilled:${sale._id.toString()}`,
        type: 'SALE_FULFILLED' as const,
        at: sale.fulfillment?.at ?? sale.createdAt,
        title: `Sale ${sale.salesOrderNumber} fulfilled`,
        description:
          location === undefined
            ? `${String(units)} ${unitWord(units)}`
            : `${String(units)} ${unitWord(units)} from ${INVENTORY_LOCATION_LABEL[location]}`,
        referenceType: 'SALE' as const,
        referenceId: sale._id.toString(),
        performedBy: sale.fulfillment?.by ?? null,
        // Negative: the goods left.
        units: -units,
      };
    });
  }

  /** Served by `{company, 'returnRecord.at'}`. */
  private async returnedSales(
    context: CompanyContext,
    period: ReportPeriod,
    depth: number,
  ): Promise<RawEntry[]> {
    const sales = await this.saleModel
      .find({ ...companyFilter(context.id), 'returnRecord.at': dateRange(period) })
      .select({ salesOrderNumber: 1, items: 1, returnRecord: 1 })
      .sort({ 'returnRecord.at': -1 })
      .limit(depth)
      .lean()
      .exec();

    return sales.map((sale) => {
      const units = sale.items.reduce((sum, item) => sum + item.quantity, 0);
      const location = sale.returnRecord?.location;

      return {
        id: `sale-returned:${sale._id.toString()}`,
        type: 'SALE_RETURNED' as const,
        at: sale.returnRecord?.at ?? sale.updatedAt,
        title: `Sale ${sale.salesOrderNumber} returned`,
        description:
          location === undefined
            ? `${String(units)} ${unitWord(units)}`
            : `${String(units)} ${unitWord(units)} back into ${INVENTORY_LOCATION_LABEL[location]}`,
        referenceType: 'SALE' as const,
        referenceId: sale._id.toString(),
        performedBy: sale.returnRecord?.by ?? null,
        units,
      };
    });
  }

  /** Served by `{company, receivedAt}`. */
  private async receipts(
    context: CompanyContext,
    period: ReportPeriod,
    depth: number,
  ): Promise<RawEntry[]> {
    const receipts = await this.receiptModel
      .find({ ...companyFilter(context.id), receivedAt: dateRange(period) })
      .select({ purchaseOrder: 1, purchaseOrderNumber: 1, lines: 1, location: 1, receivedBy: 1, receivedAt: 1 })
      .sort({ receivedAt: -1 })
      .limit(depth)
      .lean()
      .exec();

    return receipts.map((receipt) => {
      const units = receipt.lines.reduce((sum, line) => sum + line.quantity, 0);

      return {
        id: `receipt:${receipt._id.toString()}`,
        type: 'PURCHASE_RECEIVED' as const,
        at: receipt.receivedAt,
        title: `Purchase ${receipt.purchaseOrderNumber} received`,
        description: `${String(units)} ${unitWord(units)} into ${INVENTORY_LOCATION_LABEL[receipt.location]}`,
        // Points at the ORDER rather than the receipt: the purchase order detail
        // screen exists and shows the receipt in its history, and a receipt has
        // no screen of its own to open.
        referenceType: 'PURCHASE_ORDER' as const,
        referenceId: receipt.purchaseOrder.toString(),
        performedBy: receipt.receivedBy,
        units,
      };
    });
  }

  /**
   * Ledger entries that no purchase or sale raised.
   *
   * TWO CLAUSES, AND BOTH ARE LOAD-BEARING.
   *
   * `referenceType` absent or TRANSFER is the first: the engine sets a
   * PURCHASE_ORDER or SALE reference when a purchase or a sale caused the
   * movement, and those appear in the feed as themselves. What is left is the
   * hand-driven work — adjustments, transfers, and stock keyed in or out
   * directly — which would otherwise never appear in the feed at all. A
   * transfer has a record of its own, but no feed source of its own, so its
   * legs stay here. (`null` in `$in` also matches an absent field.) Without
   * it, fulfilling a three-line sale would show that sale four times: once as
   * itself and once per line.
   *
   * `type: { $ne: TRANSFER_IN }` is the second, and it is easy to miss. ONE
   * transfer writes TWO ledger entries — an OUT leg at the source and an IN leg
   * at the destination — and both are manual, so both survive the first clause.
   * Keeping both would show a single movement of stock across the yard as two
   * separate events, seconds apart, describing the same shoes. The OUT leg is
   * the one kept, because it is the end the operator acted at, and it carries
   * `counterpartLocation` so the row can still name where the stock went.
   */
  private movementFilter(context: CompanyContext, period: ReportPeriod): Record<string, unknown> {
    return {
      ...companyFilter(context.id),
      createdAt: dateRange(period),
      referenceType: { $in: [null, MovementReferenceType.TRANSFER] },
      type: { $ne: MovementType.TRANSFER_IN },
    };
  }

  private async manualMovements(
    context: CompanyContext,
    period: ReportPeriod,
    depth: number,
  ): Promise<RawEntry[]> {
    const movements = await this.movementModel
      .find(this.movementFilter(context, period))
      .select({ type: 1, quantity: 1, location: 1, counterpartLocation: 1, variant: 1, performedBy: 1, createdAt: 1, reason: 1 })
      .sort({ createdAt: -1 })
      .limit(depth)
      .lean()
      .exec();

    if (movements.length === 0) return [];

    const labels = await this.variantLabels(
      context,
      movements.map((movement) => movement.variant),
    );

    return movements.map((movement) => {
      const label = labels.get(movement.variant.toString()) ?? 'Unknown item';
      const magnitude = Math.abs(movement.quantity);
      const where = INVENTORY_LOCATION_LABEL[movement.location];

      return {
        id: `movement:${movement._id.toString()}`,
        type: MOVEMENT_ACTIVITY_TYPE[movement.type],
        at: movement.createdAt,
        title: MOVEMENT_TITLE[movement.type],
        description:
          movement.type === MovementType.TRANSFER_OUT && movement.counterpartLocation !== undefined
            ? `${label} — ${String(magnitude)} ${unitWord(magnitude)} from ${where} to ${INVENTORY_LOCATION_LABEL[movement.counterpartLocation]}`
            : `${label} — ${String(magnitude)} ${unitWord(magnitude)} at ${where}`,
        referenceType: 'INVENTORY_MOVEMENT' as const,
        // Deliberately null: there is no screen that opens a single ledger
        // entry, and a row that navigates nowhere is worse than one that
        // plainly does not navigate.
        referenceId: null,
        performedBy: movement.performedBy,
        // ADJUSTMENT keeps its own sign, which IS its meaning. Everything else
        // takes its sign from the type.
        units:
          movement.type === MovementType.ADJUSTMENT
            ? movement.quantity
            : MOVEMENT_SIGN[movement.type] * magnitude,
      };
    });
  }

  /* ------------------------------------------------------------------ */
  /* Labels                                                             */
  /* ------------------------------------------------------------------ */

  /** "Nike Air Max 90 (9 / Black)" per variant, in two batched queries. */
  private async variantLabels(
    context: CompanyContext,
    variantIds: readonly Types.ObjectId[],
  ): Promise<Map<string, string>> {
    const company = companyFilter(context.id);

    const variants = await this.variantModel
      .find({ ...company, _id: { $in: [...new Set(variantIds.map(String))] } })
      .select({ sku: 1, size: 1, color: 1, sizeType: 1, product: 1 })
      .lean()
      .exec();

    const products = await this.productModel
      .find({ ...company, _id: { $in: variants.map((variant) => variant.product) } })
      .select({ articleName: 1 })
      .lean()
      .exec();

    const byProduct = new Map(products.map((product) => [product._id.toString(), product]));

    return new Map(
      variants.map((variant) => {
        const name = byProduct.get(variant.product.toString())?.articleName ?? variant.sku;
        const attributes = [variant.size, variant.color, variant.sizeType ?? SizeType.BIG].filter(
          (part): part is string => part !== undefined && part !== '',
        );

        return [
          variant._id.toString(),
          attributes.length === 0 ? name : `${name} (${attributes.join(' / ')})`,
        ];
      }),
    );
  }

  /**
   * Puts names on the entries. ONE query for the whole page, not one per row.
   *
   * Resolved after the slice, so a page of twenty resolves twenty actors rather
   * than the two hundred the merge considered.
   */
  private async resolveActors(entries: readonly RawEntry[]): Promise<ActivityEntryView[]> {
    const actorIds = [
      ...new Set(
        entries
          .map((entry) => entry.performedBy)
          .filter((id): id is Types.ObjectId => id !== null)
          .map(String),
      ),
    ];

    const users =
      actorIds.length === 0
        ? []
        : await this.userModel.find({ _id: { $in: actorIds } }).select({ name: 1 }).lean().exec();

    const byUser = new Map(users.map((user) => [user._id.toString(), user.name]));

    return entries.map((entry) => {
      const actorId = entry.performedBy?.toString();
      const name = actorId === undefined ? undefined : byUser.get(actorId);

      return {
        id: entry.id,
        type: entry.type,
        at: entry.at.toISOString(),
        title: entry.title,
        description: entry.description,
        referenceType: entry.referenceType,
        referenceId: entry.referenceId,
        performedBy:
          actorId === undefined ? null : { id: actorId, name: name ?? 'Unknown user' },
        units: entry.units,
      };
    });
  }
}

/** "1 unit", "4 units". Both halves agree with the count. */
function unitWord(count: number): string {
  return Math.abs(count) === 1 ? 'unit' : 'units';
}

const MOVEMENT_ACTIVITY_TYPE: Readonly<Record<MovementType, ActivityType>> = {
  [MovementType.PURCHASE]: 'STOCK_IN',
  [MovementType.SALE]: 'STOCK_OUT',
  [MovementType.SALES_RETURN]: 'STOCK_IN',
  [MovementType.PURCHASE_RETURN]: 'STOCK_OUT',
  [MovementType.TRANSFER_IN]: 'STOCK_TRANSFERRED',
  [MovementType.TRANSFER_OUT]: 'STOCK_TRANSFERRED',
  [MovementType.ADJUSTMENT]: 'STOCK_ADJUSTED',
};

const MOVEMENT_TITLE: Readonly<Record<MovementType, string>> = {
  [MovementType.PURCHASE]: 'Stock booked in',
  [MovementType.SALE]: 'Stock issued',
  [MovementType.SALES_RETURN]: 'Customer return',
  [MovementType.PURCHASE_RETURN]: 'Stock returned to supplier',
  [MovementType.TRANSFER_IN]: 'Stock transferred in',
  [MovementType.TRANSFER_OUT]: 'Stock transferred',
  [MovementType.ADJUSTMENT]: 'Stock adjusted',
};

/** Direction as a multiplier. ADJUSTMENT is 1 because its quantity is already signed. */
const MOVEMENT_SIGN: Readonly<Record<MovementType, 1 | -1>> = {
  [MovementType.PURCHASE]: 1,
  [MovementType.SALES_RETURN]: 1,
  [MovementType.PURCHASE_RETURN]: -1,
  [MovementType.TRANSFER_IN]: 1,
  [MovementType.SALE]: -1,
  [MovementType.TRANSFER_OUT]: -1,
  [MovementType.ADJUSTMENT]: 1,
};
