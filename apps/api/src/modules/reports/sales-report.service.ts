import { SizeType } from '@/modules/catalog/enums/size-type.enum';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import type { CompanyContext } from '@/modules/authz/authz.types';
import {
  ProductVariant,
  type ProductVariantDocument,
} from '@/modules/catalog/schemas/product-variant.schema';
import { Product, type ProductDocument } from '@/modules/catalog/schemas/product.schema';
import { Customer, type CustomerDocument } from '@/modules/sales/schemas/customer.schema';
import { Sale, type SaleDocument } from '@/modules/sales/schemas/sale.schema';

import {
  TopCustomersSort,
  TopProductsGroupBy,
  TopProductsSort,
} from './dto/reports-request.dto';
import type {
  CustomerKpiView,
  SalesKpiView,
  SalesTrendPointView,
  TopCustomerRowView,
  TopProductRowView,
} from './dto/reports-response.dto';
import {
  averagePaise,
  bucketExpression,
  companyFilter,
  dateRange,
  SUM_SALE_UNITS,
  zeroFill,
} from './report-aggregation';
import type { ReportBucket, ReportPeriod } from './report-period';

/**
 * Everything the sales reports are made of.
 *
 * READ-ONLY, and structurally so: this service injects Mongoose models and
 * nothing else. It has no reference to `SalesService`, `SalesFulfillmentService`
 * or `InventoryWriteService`, so there is no path from a reporting request to a
 * write — not as a matter of discipline but as a matter of what is in scope.
 *
 * THE ONE DEFINITION EVERYTHING HERE RESTS ON: a sale counts as sold in the
 * period containing `fulfillment.at` — the moment the goods actually left —
 * REGARDLESS OF ITS CURRENT STATUS.
 *
 * That last clause is the whole game. `Sale.status` is a single field, so a sale
 * fulfilled on the 3rd and returned on the 10th reads `RETURNED` today and
 * carries no trace of `FULFILLED`. A pipeline that filtered on
 * `status: 'FULFILLED'` would therefore erase that sale from the 3rd — a day
 * that is over. Run the March report in March and it says one thing; run it in
 * April and it says less, with no error and no clue why. Numbers that quietly
 * shrink as returns come in are the worst kind of wrong, because they stay
 * plausible.
 *
 * So the filter is on the DATE FIELD ALONE. Only a sale that was fulfilled has a
 * `fulfillment.at`, which makes the field's presence the fact we actually want
 * to test, and its value the period we want to bucket by. Returns are counted
 * separately on `returnRecord.at`, in the period they happened in.
 *
 * @see docs/reports.md
 */
@Injectable()
export class SalesReportService {
  constructor(
    @InjectModel(Sale.name) private readonly saleModel: Model<SaleDocument>,
    @InjectModel(Customer.name) private readonly customerModel: Model<CustomerDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(Product.name) private readonly productModel: Model<ProductDocument>,
  ) {}

  /**
   * Sales whose goods left during the period.
   *
   * Serving index: `{company, 'fulfillment.at'}`.
   */
  private fulfilledFilter(context: CompanyContext, period: ReportPeriod): Record<string, unknown> {
    return { ...companyFilter(context.id), 'fulfillment.at': dateRange(period) };
  }

  /** Sales whose goods came back during the period. `{company, 'returnRecord.at'}`. */
  private returnedFilter(context: CompanyContext, period: ReportPeriod): Record<string, unknown> {
    return { ...companyFilter(context.id), 'returnRecord.at': dateRange(period) };
  }

  /* ------------------------------------------------------------------ */
  /* KPIs                                                               */
  /* ------------------------------------------------------------------ */

  async kpi(context: CompanyContext, period: ReportPeriod): Promise<SalesKpiView> {
    const [fulfilled, returned] = await Promise.all([
      this.saleModel
        .aggregate<{
          orders: number;
          units: number;
          subtotalPaise: number;
          walkInOrders: number;
        }>([
          { $match: this.fulfilledFilter(context, period) },
          {
            $group: {
              _id: null,
              orders: { $sum: 1 },
              // `$sum` over an array expression sums the array, so the whole
              // basket is one stage rather than an `$unwind` that multiplies
              // the pipeline's input by the average number of lines.
              units: { $sum: SUM_SALE_UNITS },
              // The stored subtotal, which the write path computes from the
              // very lines summed above. `reports.e2e.spec` pins the identity so
              // that the day an order-level discount is introduced, a test fails
              // rather than two dashboard tiles quietly disagreeing.
              subtotalPaise: { $sum: '$subtotalPaise' },
              walkInOrders: { $sum: { $cond: [WAS_SOLD_TO_A_CUSTOMER, 0, 1] } },
            },
          },
        ])
        .exec(),
      this.saleModel
        .aggregate<{ orders: number; units: number; subtotalPaise: number }>([
          { $match: this.returnedFilter(context, period) },
          {
            $group: {
              _id: null,
              orders: { $sum: 1 },
              units: { $sum: SUM_SALE_UNITS },
              subtotalPaise: { $sum: '$subtotalPaise' },
            },
          },
        ])
        .exec(),
    ]);

    const sold = fulfilled[0] ?? { orders: 0, units: 0, subtotalPaise: 0, walkInOrders: 0 };
    const back = returned[0] ?? { orders: 0, units: 0, subtotalPaise: 0 };

    return {
      fulfilledOrders: sold.orders,
      unitsSold: sold.units,
      salesSubtotalPaise: sold.subtotalPaise,
      averageOrderValuePaise: averagePaise(sold.subtotalPaise, sold.orders),

      returnedOrders: back.orders,
      returnedUnits: back.units,
      returnedSubtotalPaise: back.subtotalPaise,

      // Can go negative when a return lands in a period the original sale did
      // not. That is arithmetic working, not a bug — see the field's comment.
      salesAfterReturnsPaise: sold.subtotalPaise - back.subtotalPaise,

      walkInOrders: sold.walkInOrders,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Trend                                                              */
  /* ------------------------------------------------------------------ */

  async trend(
    context: CompanyContext,
    period: ReportPeriod,
    bucket: ReportBucket,
    now: Date,
  ): Promise<SalesTrendPointView[]> {
    const rows = await this.saleModel
      .aggregate<{ _id: Date; orders: number; units: number; subtotalPaise: number }>([
        { $match: this.fulfilledFilter(context, period) },
        {
          $group: {
            _id: bucketExpression('fulfillment.at', bucket, period),
            orders: { $sum: 1 },
            units: { $sum: SUM_SALE_UNITS },
            subtotalPaise: { $sum: '$subtotalPaise' },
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
        orders: 0,
        units: 0,
        salesSubtotalPaise: 0,
      }),
      (bucketStart, row) => ({
        bucketStart: bucketStart.toISOString(),
        orders: row.orders,
        units: row.units,
        salesSubtotalPaise: row.subtotalPaise,
      }),
      now,
    );
  }

  /** Just the money series, for the sales-versus-purchases comparison. */
  async subtotalSeries(
    context: CompanyContext,
    period: ReportPeriod,
    bucket: ReportBucket,
    now: Date,
  ): Promise<Map<string, number>> {
    const points = await this.trend(context, period, bucket, now);
    return new Map(points.map((point) => [point.bucketStart, point.salesSubtotalPaise]));
  }

  /* ------------------------------------------------------------------ */
  /* Top-selling products                                               */
  /* ------------------------------------------------------------------ */

  /**
   * What sold most, by article or by individual size and colour.
   *
   * `$unwind` runs AFTER the `$match`, so the stage that multiplies the row
   * count only ever sees sales already narrowed to the period — the difference
   * between unwinding a month and unwinding the whole history.
   *
   * `allowDiskUse` because a `$group` over a large catalog can exceed the 100 MB
   * in-memory limit, and a report that fails on a busy tenant is worse than one
   * that spills.
   */
  async topProducts(
    context: CompanyContext,
    period: ReportPeriod,
    groupBy: TopProductsGroupBy,
    sortBy: TopProductsSort,
    limit: number,
  ): Promise<TopProductRowView[]> {
    // A choice between two specifications this file owns, selected by an
    // allowlisted enum. The client never names a field.
    const sortStage: Record<string, 1 | -1> =
      sortBy === TopProductsSort.UNITS
        ? { unitsSold: -1, salesSubtotalPaise: -1 }
        : { salesSubtotalPaise: -1, unitsSold: -1 };

    // Line-level money, computed from the line's own price snapshot rather than
    // from the catalog's current one: a ranking must reflect what was charged.
    const lineTotals = {
      unitsSold: { $sum: '$items.quantity' },
      salesSubtotalPaise: {
        $sum: { $multiply: ['$items.quantity', '$items.unitSellingPricePaise'] },
      },
    };

    // `_id` breaks every remaining tie, which makes the order TOTAL. Without it
    // two items with identical figures swap places between identical requests —
    // the ranking flickers on a refresh, and an e2e asserting on row order is
    // flaky rather than wrong.
    const totalOrder = { $sort: { ...sortStage, _id: -1 as const } };

    if (groupBy === TopProductsGroupBy.VARIANT) {
      const [rows, returned] = await Promise.all([
        this.saleModel
          .aggregate<{ _id: Types.ObjectId; unitsSold: number; salesSubtotalPaise: number }>([
            { $match: this.fulfilledFilter(context, period) },
            { $unwind: '$items' },
            { $group: { _id: '$items.variant', ...lineTotals } },
            totalOrder,
            { $limit: limit },
          ])
          .allowDiskUse(true)
          .exec(),
        this.returnedUnits(context, period, groupBy),
      ]);

      return this.withReturns(await this.labelVariants(context, rows), rows, returned);
    }

    const [rows, returned] = await Promise.all([
      this.saleModel
        .aggregate<{ _id: Types.ObjectId; unitsSold: number; salesSubtotalPaise: number }>([
          { $match: this.fulfilledFilter(context, period) },
          { $unwind: '$items' },
          // Grouped by variant FIRST so the join runs against distinct variants
          // rather than one lookup per sale line.
          { $group: { _id: '$items.variant', ...lineTotals } },
          {
            $lookup: {
              from: this.variantModel.collection.name,
              localField: '_id',
              foreignField: '_id',
              as: 'variant',
              // Company-scoped even here. A `$lookup` inherits NOTHING from the
              // outer stage, so a join without its own tenant filter is a
              // cross-tenant read wearing a presentation costume — and one that
              // returns a larger, entirely plausible number.
              pipeline: [{ $match: companyFilter(context.id) }, { $project: { product: 1 } }],
            },
          },
          { $unwind: '$variant' },
          {
            $group: {
              _id: '$variant.product',
              unitsSold: { $sum: '$unitsSold' },
              salesSubtotalPaise: { $sum: '$salesSubtotalPaise' },
            },
          },
          totalOrder,
          { $limit: limit },
        ])
        .allowDiskUse(true)
        .exec(),
      this.returnedUnits(context, period, groupBy),
    ]);

    return this.withReturns(await this.labelProducts(context, rows), rows, returned);
  }

  /**
   * Units returned in the period, per variant or per product.
   *
   * A SEPARATE PASS over a separate event. Returns are keyed on
   * `returnRecord.at` and fulfilments on `fulfillment.at`, so no single `$match`
   * can produce both — and a return processed this month against a sale from
   * last month belongs in this month's returns while its sale belongs in last
   * month's. Two questions, two queries, merged by id.
   *
   * Unrestricted by the top-N list on purpose: returns are a small minority of
   * sales, so the whole period's returns are cheaper to group than to filter
   * against a list of ids, and the resulting map serves every row.
   */
  private async returnedUnits(
    context: CompanyContext,
    period: ReportPeriod,
    groupBy: TopProductsGroupBy,
  ): Promise<Map<string, number>> {
    const byVariant = [
      { $match: this.returnedFilter(context, period) },
      { $unwind: '$items' },
      { $group: { _id: '$items.variant', units: { $sum: '$items.quantity' } } },
    ];

    const stages =
      groupBy === TopProductsGroupBy.VARIANT
        ? byVariant
        : [
            ...byVariant,
            {
              $lookup: {
                from: this.variantModel.collection.name,
                localField: '_id',
                foreignField: '_id',
                as: 'variant',
                pipeline: [{ $match: companyFilter(context.id) }, { $project: { product: 1 } }],
              },
            },
            { $unwind: '$variant' },
            { $group: { _id: '$variant.product', units: { $sum: '$units' } } },
          ];

    const rows = await this.saleModel
      .aggregate<{ _id: Types.ObjectId; units: number }>(stages)
      .allowDiskUse(true)
      .exec();

    return new Map(rows.map((row) => [row._id.toString(), row.units]));
  }

  /**
   * Attaches the returns column.
   *
   * The ranking's ORDER is untouched — it is a ranking of what sold, and
   * reordering it by a netted figure would be the silent subtraction this module
   * refuses everywhere else. The returned count sits beside the sold one so the
   * reader can do the subtraction themselves, and see that they are doing it.
   */
  private withReturns(
    labelled: LabelledRow[],
    rows: readonly { _id: Types.ObjectId }[],
    returned: ReadonlyMap<string, number>,
  ): TopProductRowView[] {
    return labelled.map((row, index) => {
      const groupId = rows[index]?._id.toString();
      const unitsReturned = groupId === undefined ? 0 : (returned.get(groupId) ?? 0);

      return { ...row, unitsReturned, netUnits: row.unitsSold - unitsReturned };
    });
  }

  /** Attaches article and SKU labels to a variant-level ranking, in two queries. */
  private async labelVariants(
    context: CompanyContext,
    rows: readonly { _id: Types.ObjectId; unitsSold: number; salesSubtotalPaise: number }[],
  ): Promise<LabelledRow[]> {
    if (rows.length === 0) return [];

    const variants = await this.variantModel
      .find({ ...companyFilter(context.id), _id: { $in: rows.map((row) => row._id) } })
      .select({ sku: 1, size: 1, color: 1, sizeType: 1, product: 1 })
      .lean()
      .exec();

    const byVariant = new Map(variants.map((variant) => [variant._id.toString(), variant]));

    const products = await this.productModel
      .find({
        ...companyFilter(context.id),
        _id: { $in: variants.map((variant) => variant.product) },
      })
      .select({ articleNo: 1, articleName: 1 })
      .lean()
      .exec();

    const byProduct = new Map(products.map((product) => [product._id.toString(), product]));

    return rows.map((row) => {
      const variant = byVariant.get(row._id.toString());
      const product =
        variant === undefined ? undefined : byProduct.get(variant.product.toString());

      const view: LabelledRow = {
        productId: variant === undefined ? null : variant.product.toString(),
        variantId: row._id.toString(),
        articleNo: product?.articleNo ?? '',
        articleName: product?.articleName ?? '',
        unitsSold: row.unitsSold,
        salesSubtotalPaise: row.salesSubtotalPaise,
      };
      if (variant !== undefined) {
        view.sku = variant.sku;
        view.sizeType = variant.sizeType ?? SizeType.BIG;
      }
      if (variant?.size !== undefined) view.size = variant.size;
      if (variant?.color !== undefined) view.color = variant.color;

      return view;
    });
  }

  /** Attaches article labels to a product-level ranking. */
  private async labelProducts(
    context: CompanyContext,
    rows: readonly { _id: Types.ObjectId; unitsSold: number; salesSubtotalPaise: number }[],
  ): Promise<LabelledRow[]> {
    if (rows.length === 0) return [];

    const products = await this.productModel
      .find({ ...companyFilter(context.id), _id: { $in: rows.map((row) => row._id) } })
      .select({ articleNo: 1, articleName: 1 })
      .lean()
      .exec();

    const byProduct = new Map(products.map((product) => [product._id.toString(), product]));

    return rows.map((row) => {
      const product = byProduct.get(row._id.toString());
      return {
        productId: row._id.toString(),
        // Null on a product-level row: an article is not one of its sizes, so
        // there is no single variant this row refers to.
        variantId: null,
        articleNo: product?.articleNo ?? '',
        articleName: product?.articleName ?? '',
        unitsSold: row.unitsSold,
        salesSubtotalPaise: row.salesSubtotalPaise,
      };
    });
  }

  /* ------------------------------------------------------------------ */
  /* Top customers                                                      */
  /* ------------------------------------------------------------------ */

  /**
   * Who bought most.
   *
   * WALK-INS ARE EXCLUDED BY THE MATCH, not filtered out afterwards. A sale with
   * no customer has no customer to rank; grouping them together would produce a
   * synthetic row that usually tops the list, cannot be opened, and does not
   * exist. The count of walk-in sales is returned alongside instead, so the list
   * is honest about what it leaves out.
   */
  async topCustomers(
    context: CompanyContext,
    period: ReportPeriod,
    sortBy: TopCustomersSort,
    limit: number,
  ): Promise<TopCustomerRowView[]> {
    // Annotated rather than inferred: the three branches have different keys,
    // and the union of their inferred shapes carries `prop?: undefined` members
    // that `$sort`'s `Record<string, 1 | -1>` rightly rejects.
    //
    // Every branch is a LITERAL this file owns. `sortBy` is an allowlisted enum
    // and is used to CHOOSE one of three specifications, never to name a field —
    // there is no path by which a caller's string becomes a sort key.
    const sortStage: Record<string, 1 | -1> =
      sortBy === TopCustomersSort.ORDERS
        ? { orders: -1, salesSubtotalPaise: -1 }
        : sortBy === TopCustomersSort.UNITS
          ? { unitsPurchased: -1, salesSubtotalPaise: -1 }
          : { salesSubtotalPaise: -1, orders: -1 };

    const rows = await this.saleModel
      .aggregate<{
        _id: Types.ObjectId;
        orders: number;
        unitsPurchased: number;
        salesSubtotalPaise: number;
      }>([
        {
          $match: {
            ...this.fulfilledFilter(context, period),
            customer: { $type: 'objectId' },
          },
        },
        {
          $group: {
            _id: '$customer',
            orders: { $sum: 1 },
            unitsPurchased: { $sum: SUM_SALE_UNITS },
            salesSubtotalPaise: { $sum: '$subtotalPaise' },
          },
        },
        // `_id` completes the ordering, so equal customers cannot swap places
        // between two identical requests.
        { $sort: { ...sortStage, _id: -1 } },
        { $limit: limit },
      ])
      .allowDiskUse(true)
      .exec();

    if (rows.length === 0) return [];

    const customers = await this.customerModel
      .find({ ...companyFilter(context.id), _id: { $in: rows.map((row) => row._id) } })
      .select({ name: 1, phone: 1, isActive: 1 })
      .lean()
      .exec();

    const byCustomer = new Map(customers.map((customer) => [customer._id.toString(), customer]));

    return rows.map((row) => {
      const customer = byCustomer.get(row._id.toString());
      const view: TopCustomerRowView = {
        customerId: row._id.toString(),
        // A customer that no longer resolves still ranks: the sales happened,
        // and dropping the row would make the totals stop adding up.
        name: customer?.name ?? 'Unknown customer',
        isActive: customer?.isActive ?? false,
        orders: row.orders,
        unitsPurchased: row.unitsPurchased,
        salesSubtotalPaise: row.salesSubtotalPaise,
      };
      if (customer?.phone !== undefined) view.phone = customer.phone;

      return view;
    });
  }

  /* ------------------------------------------------------------------ */
  /* Customer KPIs                                                      */
  /* ------------------------------------------------------------------ */

  async customerKpi(context: CompanyContext, period: ReportPeriod): Promise<CustomerKpiView> {
    const company = companyFilter(context.id);

    const [activeCustomers, newCustomers, transacting] = await Promise.all([
      this.customerModel.countDocuments({ ...company, isActive: true }).exec(),
      this.customerModel.countDocuments({ ...company, createdAt: dateRange(period) }).exec(),
      this.saleModel
        .aggregate<{ customers: number; walkInOrders: number; walkInSubtotalPaise: number }>([
          { $match: this.fulfilledFilter(context, period) },
          {
            $group: {
              // Distinct customers, counted by grouping rather than by
              // `$addToSet` — a set of every customer id would be held in memory
              // whole, and only its size is wanted.
              //
              // Every walk-in sale collapses into the single `null` bucket, so
              // that one row carries both their count and their value.
              _id: { $cond: [WAS_SOLD_TO_A_CUSTOMER, '$customer', null] },
              orders: { $sum: 1 },
              subtotalPaise: { $sum: '$subtotalPaise' },
            },
          },
          {
            $group: {
              _id: null,
              customers: { $sum: { $cond: [{ $eq: ['$_id', null] }, 0, 1] } },
              walkInOrders: { $sum: { $cond: [{ $eq: ['$_id', null] }, '$orders', 0] } },
              walkInSubtotalPaise: {
                $sum: { $cond: [{ $eq: ['$_id', null] }, '$subtotalPaise', 0] },
              },
            },
          },
        ])
        .exec(),
    ]);

    const sales = transacting[0] ?? { customers: 0, walkInOrders: 0, walkInSubtotalPaise: 0 };

    return {
      activeCustomers,
      newCustomers,
      customersWithPurchases: sales.customers,
      walkInOrders: sales.walkInOrders,
      walkInSubtotalPaise: sales.walkInSubtotalPaise,
    };
  }
}

/**
 * Whether a sale names a customer.
 *
 * A type check rather than `{ $ne: null }`, because "no customer" reaches the
 * database in two shapes: the field is ABSENT on a sale that never had one, and
 * it can be NULL on one whose customer was cleared. Both mean walk-in, and
 * `$type` collapses them — anything that is not an ObjectId is not a customer.
 */
const WAS_SOLD_TO_A_CUSTOMER = { $eq: [{ $type: '$customer' }, 'objectId'] } as const;

/**
 * A ranking row with its labels on but its returns not yet counted.
 *
 * The two halves come from different queries — one grouped on `fulfillment.at`,
 * one on `returnRecord.at` — so the type makes the intermediate state explicit
 * rather than letting a half-built `TopProductRowView` circulate with two fields
 * quietly missing.
 */
type LabelledRow = Omit<TopProductRowView, 'unitsReturned' | 'netUnits'>;
