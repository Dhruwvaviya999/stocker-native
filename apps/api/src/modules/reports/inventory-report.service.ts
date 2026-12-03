import { SizeType } from '@/modules/catalog/enums/size-type.enum';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import {
  INVENTORY_LOCATIONS,
  InventoryLocation,
} from '@/modules/inventory/enums/inventory-location.enum';
import {
  MOVEMENT_DIRECTION,
  MOVEMENT_TYPES,
  MovementType,
} from '@/modules/inventory/enums/movement-type.enum';
import {
  InventoryMovement,
  type InventoryMovementDocument,
} from '@/modules/inventory/schemas/inventory-movement.schema';
import { StockState } from '@/modules/inventory/enums/stock-state.enum';
import { Inventory, type InventoryDocument } from '@/modules/inventory/schemas/inventory.schema';
import type { CompanyContext } from '@/modules/authz/authz.types';
import {
  ProductVariant,
  type ProductVariantDocument,
} from '@/modules/catalog/schemas/product-variant.schema';
import { Product, type ProductDocument } from '@/modules/catalog/schemas/product.schema';

import type {
  InventorySummaryView,
  MovementSummaryRowView,
  MovementSummaryView,
  MovementTrendPointView,
  PeriodView,
  StockedVariantView,
} from './dto/reports-response.dto';
import {
  bucketExpression,
  companyFilter,
  dateRange,
  percentageOf,
  zeroFill,
} from './report-aggregation';
import type { ReportBucket, ReportPeriod } from './report-period';

/**
 * Stock reports: what is on the shelf now, and what moved it there. Read-only.
 *
 * CURRENT STOCK COMES FROM THE `inventory` COLLECTION, NEVER FROM THE LEDGER.
 * Replaying every movement ever recorded would produce the same answer at a cost
 * that grows forever, and would produce a DIFFERENT answer the moment the two
 * disagreed — at which point the report would be quietly asserting that the
 * shelves are wrong. The inventory rows are authoritative; the ledger explains
 * how they got that way.
 *
 * THE MOVEMENT SUMMARY IS AN OPERATIONAL COUNT, NOT A FINANCIAL ONE. It says how
 * much stock moved and why. It says nothing about what any of it was worth, and
 * there is deliberately no money field anywhere in it.
 *
 * @see docs/reports.md
 */
@Injectable()
export class InventoryReportService {
  constructor(
    @InjectModel(Inventory.name) private readonly inventoryModel: Model<InventoryDocument>,
    @InjectModel(InventoryMovement.name)
    private readonly movementModel: Model<InventoryMovementDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(Product.name) private readonly productModel: Model<ProductDocument>,
  ) {}

  /* ------------------------------------------------------------------ */
  /* Current stock                                                      */
  /* ------------------------------------------------------------------ */

  /**
   * What is on the shelves right now.
   *
   * NO DATE RANGE, and that is not an omission. The `inventory` collection holds
   * a current quantity per variant per location and no history, so there is no
   * such thing as "stock as at last Tuesday" to report. Reconstructing one from
   * the ledger's `inventoryAfter` snapshots is possible and is deliberately out
   * of scope; until it exists, a period filter here would be accepted and
   * silently ignored, which is a quiet way to be misunderstood.
   */
  async summary(context: CompanyContext): Promise<InventorySummaryView> {
    const company = companyFilter(context.id);

    /*
     * ONE SCAN, THREE ANSWERS.
     *
     * `$facet` is normally worth avoiding — its branches cannot each use their
     * own index, so it turns several cheap indexed queries into one expensive
     * one. This is the exception that proves the rule: all three branches want
     * exactly the same input, one tenant's inventory rows selected by the same
     * leading `$match`, and none of them could use a further index anyway
     * because each is a full grouping of that set.
     *
     * So the choice here is not "index versus no index" — it is one pass over
     * those rows versus three. On a screen that loads every morning, it is three
     * round trips saved for nothing given up.
     */
    const [faceted] = await this.inventoryModel
      .aggregate<{
        byLocation: { _id: InventoryLocation; positions: number; units: number }[];
        totals: {
          positions: number;
          totalUnits: number;
          zeroStockPositions: number;
          lowStockPositions: number;
          outOfStockPositions: number;
          reorderPolicyPositions: number;
        }[];
        withStock: { variants: number }[];
      }>([
        { $match: company },
        {
          $facet: {
            byLocation: [
              {
                $group: {
                  _id: '$location',
                  positions: { $sum: 1 },
                  units: { $sum: '$quantity' },
                },
              },
            ],
            totals: [
              {
                $group: {
                  _id: null,
                  positions: { $sum: 1 },
                  totalUnits: { $sum: '$quantity' },
                  zeroStockPositions: { $sum: { $cond: [{ $eq: ['$quantity', 0] }, 1, 0] } },
                  // Counted from the STORED state (Phase 12), not recomputed
                  // from quantity and threshold. The report and the alerting
                  // have to agree about what is low, and they can only be
                  // guaranteed to agree by reading the same field.
                  lowStockPositions: {
                    $sum: { $cond: [{ $eq: ['$stockState', StockState.LOW] }, 1, 0] },
                  },
                  outOfStockPositions: {
                    $sum: { $cond: [{ $eq: ['$stockState', StockState.OUT_OF_STOCK] }, 1, 0] },
                  },
                  // How much of the shop is actually watched. A low-stock count
                  // of zero means something very different when no position has
                  // a threshold at all, and the dashboard says so.
                  reorderPolicyPositions: {
                    $sum: { $cond: [{ $ne: [{ $ifNull: ['$reorderPoint', null] }, null] }, 1, 0] },
                  },
                },
              },
            ],
            // Distinct variants holding stock somewhere. Grouped rather than
            // collected into a set, so only the count is materialised.
            withStock: [
              { $match: { quantity: { $gt: 0 } } },
              { $group: { _id: '$variant' } },
              { $count: 'variants' },
            ],
          },
        },
      ])
      .allowDiskUse(true)
      .exec();

    const byLocationRows = faceted?.byLocation ?? [];
    const overall = faceted?.totals[0] ?? {
      positions: 0,
      totalUnits: 0,
      zeroStockPositions: 0,
      lowStockPositions: 0,
      outOfStockPositions: 0,
      reorderPolicyPositions: 0,
    };
    const withStock = faceted?.withStock ?? [];

    const found = new Map(byLocationRows.map((row) => [row._id, row]));

    return {
      positions: overall.positions,
      totalUnits: overall.totalUnits,
      // Built from the ENUM rather than from the aggregation's output, so a
      // location holding nothing appears as an honest zero instead of vanishing
      // — and so adding a third location later needs no change here.
      byLocation: INVENTORY_LOCATIONS.map((location) => {
        const row = found.get(location);
        const units = row?.units ?? 0;
        return {
          location,
          positions: row?.positions ?? 0,
          units,
          // Zero total gives zero, not a division error: an empty warehouse is
          // 0% at the Shop and 0% at the Godown, which reads correctly.
          percentage: percentageOf(units, overall.totalUnits),
        };
      }),
      zeroStockPositions: overall.zeroStockPositions,
      variantsWithStock: withStock[0]?.variants ?? 0,
      lowStockPositions: overall.lowStockPositions,
      outOfStockPositions: overall.outOfStockPositions,
      reorderPolicyPositions: overall.reorderPolicyPositions,
    };
  }

  /**
   * The variants holding the most stock. Current state, like `summary`.
   *
   * Useful on the inventory report as "where is all the stock sitting", which is
   * a different question from "what sells" and is often answered by a different
   * list — slow-moving stock is exactly what piles up.
   */
  async topStockedVariants(
    context: CompanyContext,
    limit: number,
  ): Promise<StockedVariantView[]> {
    const company = companyFilter(context.id);

    const rows = await this.inventoryModel
      .aggregate<{
        _id: Types.ObjectId;
        units: number;
        byLocation: { location: InventoryLocation; units: number }[];
      }>([
        { $match: { ...company, quantity: { $gt: 0 } } },
        {
          $group: {
            _id: '$variant',
            units: { $sum: '$quantity' },
            byLocation: { $push: { location: '$location', units: '$quantity' } },
          },
        },
        { $sort: { units: -1 } },
        { $limit: limit },
      ])
      .allowDiskUse(true)
      .exec();

    if (rows.length === 0) return [];

    const variants = await this.variantModel
      .find({ ...company, _id: { $in: rows.map((row) => row._id) } })
      .select({ sku: 1, size: 1, color: 1, sizeType: 1, product: 1 })
      .lean()
      .exec();

    const byVariant = new Map(variants.map((variant) => [variant._id.toString(), variant]));

    const products = await this.productModel
      .find({ ...company, _id: { $in: variants.map((variant) => variant.product) } })
      .select({ articleNo: 1, articleName: 1 })
      .lean()
      .exec();

    const byProduct = new Map(products.map((product) => [product._id.toString(), product]));

    return rows.map((row) => {
      const variant = byVariant.get(row._id.toString());
      const product =
        variant === undefined ? undefined : byProduct.get(variant.product.toString());

      const view: StockedVariantView = {
        variantId: row._id.toString(),
        productId: variant === undefined ? null : variant.product.toString(),
        articleNo: product?.articleNo ?? '',
        articleName: product?.articleName ?? '',
        sku: variant?.sku ?? '',
        sizeType: variant?.sizeType ?? SizeType.BIG,
        units: row.units,
        byLocation: row.byLocation,
      };
      if (variant?.size !== undefined) view.size = variant.size;
      if (variant?.color !== undefined) view.color = variant.color;

      return view;
    });
  }

  /* ------------------------------------------------------------------ */
  /* Movement summary                                                   */
  /* ------------------------------------------------------------------ */

  /**
   * What the ledger recorded during the period, by type.
   *
   * THE SIGNED-ADJUSTMENT TRAP. `ADJUSTMENT` is the one movement type whose
   * stored `quantity` carries a sign: `-40` means forty units written off. Every
   * other type stores a positive quantity and takes its direction from the type.
   * A pipeline that summed `quantity` naively would report a write-off of forty
   * as forty units gained.
   *
   * So each row carries both: `units`, the magnitude that moved, and `netUnits`,
   * the signed effect on stock. The `$switch` below is built from
   * `MOVEMENT_DIRECTION`, which is an exhaustive record — adding a movement type
   * without deciding its direction is a compile error rather than a silently
   * mis-signed report.
   *
   * NO GRAND TOTAL. Adding every row's `units` together would count a transfer
   * twice, because one transfer writes both a TRANSFER_OUT and a TRANSFER_IN:
   * the same pair of shoes, counted at both ends of its walk across the yard.
   * The named totals below each count one thing once.
   */
  async movementSummary(
    context: CompanyContext,
    period: ReportPeriod,
    periodView: PeriodView,
  ): Promise<MovementSummaryView> {
    const rows = await this.movementModel
      .aggregate<{ _id: MovementType; movements: number; units: number; netUnits: number }>([
        { $match: { ...companyFilter(context.id), createdAt: dateRange(period) } },
        {
          $group: {
            _id: '$type',
            movements: { $sum: 1 },
            // Magnitude: `$abs` so a negative adjustment still reads as units
            // that moved. Every other type is already positive.
            units: { $sum: { $abs: '$quantity' } },
            netUnits: { $sum: signedQuantityExpression() },
          },
        },
      ])
      .exec();

    const found = new Map(rows.map((row) => [row._id, row]));

    // Built from the enum so a type with no activity appears as an honest zero
    // rather than vanishing from the report.
    const summaryRows: MovementSummaryRowView[] = MOVEMENT_TYPES.map((type) => {
      const row = found.get(type);
      return {
        type,
        movements: row?.movements ?? 0,
        units: row?.units ?? 0,
        netUnits: row?.netUnits ?? 0,
      };
    });

    const unitsOf = (type: MovementType): number => found.get(type)?.units ?? 0;

    return {
      period: periodView,
      rows: summaryRows,
      unitsReceived: unitsOf(MovementType.PURCHASE),
      unitsIssued: unitsOf(MovementType.SALE),
      unitsReturned: unitsOf(MovementType.SALES_RETURN),
      unitsReturnedToSupplier: unitsOf(MovementType.PURCHASE_RETURN),
      // ONE LEG ONLY. Counting both would double the goods; the outbound leg is
      // chosen because a transfer is initiated by sending, and every transfer
      // has exactly one of each.
      unitsTransferred: unitsOf(MovementType.TRANSFER_OUT),
      netAdjustmentUnits: found.get(MovementType.ADJUSTMENT)?.netUnits ?? 0,
    };
  }

  /**
   * Stock in and out over time.
   *
   * Four separate series rather than one net line, because they answer different
   * questions and netting them hides both: a week that received 200 and issued
   * 200 is not the same as a week where nothing happened.
   *
   * Transfers are absent here on purpose. Within a company a transfer moves
   * stock without changing how much there is, so plotting it against receipts
   * and issues would put a non-event on the same axis as real ones.
   */
  async movementTrend(
    context: CompanyContext,
    period: ReportPeriod,
    bucket: ReportBucket,
    now: Date,
  ): Promise<MovementTrendPointView[]> {
    const rows = await this.movementModel
      .aggregate<{
        _id: Date;
        received: number;
        issued: number;
        returned: number;
        returnedToSupplier: number;
        adjusted: number;
      }>([
        {
          $match: {
            ...companyFilter(context.id),
            createdAt: dateRange(period),
            type: {
              $in: [
                MovementType.PURCHASE,
                MovementType.SALE,
                MovementType.SALES_RETURN,
                MovementType.PURCHASE_RETURN,
                MovementType.ADJUSTMENT,
              ],
            },
          },
        },
        {
          $group: {
            _id: bucketExpression('createdAt', bucket, period),
            received: { $sum: unitsWhenType(MovementType.PURCHASE) },
            issued: { $sum: unitsWhenType(MovementType.SALE) },
            returned: { $sum: unitsWhenType(MovementType.SALES_RETURN) },
            returnedToSupplier: { $sum: unitsWhenType(MovementType.PURCHASE_RETURN) },
            // Signed, because an adjustment's sign is its meaning.
            adjusted: {
              $sum: {
                $cond: [{ $eq: ['$type', MovementType.ADJUSTMENT] }, '$quantity', 0],
              },
            },
          },
        },
      ])
      .exec();

    return zeroFill(
      period,
      bucket,
      rows,
      (bucketStart) => ({
        bucketStart: bucketStart.toISOString(),
        received: 0,
        issued: 0,
        returned: 0,
        returnedToSupplier: 0,
        adjusted: 0,
      }),
      (bucketStart, row) => ({
        bucketStart: bucketStart.toISOString(),
        received: row.received,
        issued: row.issued,
        returned: row.returned,
        returnedToSupplier: row.returnedToSupplier,
        adjusted: row.adjusted,
      }),
      now,
    );
  }
}

/**
 * `quantity`, signed by the movement's direction.
 *
 * Generated from `MOVEMENT_DIRECTION` rather than typed out, so the two cannot
 * drift: a new movement type must be given a direction there, and this
 * expression picks it up without being edited.
 *
 * ADJUSTMENT has direction `0`, which is exactly right — its quantity is already
 * signed, so the branch passes it through untouched.
 */
function signedQuantityExpression(): Record<string, unknown> {
  const branches = MOVEMENT_TYPES.filter(
    (type) => MOVEMENT_DIRECTION[type] !== 0,
  ).map((type) => ({
    case: { $eq: ['$type', type] },
    then:
      MOVEMENT_DIRECTION[type] === 1 ? '$quantity' : { $multiply: ['$quantity', -1] },
  }));

  return { $switch: { branches, default: '$quantity' } };
}

/** The magnitude of a movement, but only for one type. Zero otherwise. */
function unitsWhenType(type: MovementType): Record<string, unknown> {
  return { $cond: [{ $eq: ['$type', type] }, { $abs: '$quantity' }, 0] };
}
