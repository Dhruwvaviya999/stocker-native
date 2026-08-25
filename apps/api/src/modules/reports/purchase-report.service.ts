import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import type { CompanyContext } from '@/modules/authz/authz.types';
import { PurchaseOrderStatus } from '@/modules/purchasing/enums/purchase-order-status.enum';
import {
  PurchaseOrder,
  type PurchaseOrderDocument,
} from '@/modules/purchasing/schemas/purchase-order.schema';
import {
  PurchaseReceipt,
  type PurchaseReceiptDocument,
} from '@/modules/purchasing/schemas/purchase-receipt.schema';

import type { PurchaseKpiView, PurchaseTrendPointView } from './dto/reports-response.dto';
import {
  averagePaise,
  bucketExpression,
  companyFilter,
  dateRange,
  SUM_ORDER_UNITS,
  SUM_RECEIPT_UNITS,
  SUM_RECEIPT_VALUE,
  zeroFill,
} from './report-aggregation';
import type { ReportBucket, ReportPeriod } from './report-period';

/**
 * Everything the purchase reports are made of. Read-only; models only.
 *
 * TWO CLOCKS, NEVER MIXED.
 *
 *   ORDERED   measured on `PurchaseOrder.orderDate` — a commitment to a supplier
 *   RECEIVED  measured on `PurchaseReceipt.receivedAt` — goods actually arriving
 *
 * An order placed on 28 March and delivered on 2 April is March's commitment and
 * April's arrival. Both facts are true and neither is the other. A report that
 * added them would count that delivery twice; one that silently picked a single
 * date field would answer a different question depending on which month you
 * asked about.
 *
 * RECEIVED IS THE PRIMARY MEASURE, because it is the one that matches reality on
 * the shelf: it is the number that agrees with the inventory ledger, and the
 * only one that answers "what actually came in". ORDERED is reported alongside
 * it because a buyer genuinely needs to know what is still on the water.
 *
 * ORDERED EXCLUDES DRAFTS AND CANCELLATIONS. A draft is a thought and a
 * cancellation is a retracted one; neither is a commitment to a supplier, and
 * counting them would inflate the figure with orders that were never placed.
 *
 * @see docs/reports.md
 */
@Injectable()
export class PurchaseReportService {
  constructor(
    @InjectModel(PurchaseOrder.name)
    private readonly orderModel: Model<PurchaseOrderDocument>,
    @InjectModel(PurchaseReceipt.name)
    private readonly receiptModel: Model<PurchaseReceiptDocument>,
  ) {}

  /**
   * Orders actually placed with a supplier, dated in the period.
   *
   * Serving index: `{company, orderDate}`. The status clause is a residual
   * filter on an already narrow set, which is the right way round — the date
   * cuts the collection, the status cuts the handful that remain.
   */
  private orderedFilter(context: CompanyContext, period: ReportPeriod): Record<string, unknown> {
    return {
      ...companyFilter(context.id),
      orderDate: dateRange(period),
      status: {
        $in: [
          PurchaseOrderStatus.ORDERED,
          PurchaseOrderStatus.PARTIALLY_RECEIVED,
          PurchaseOrderStatus.RECEIVED,
        ],
      },
    };
  }

  /** Deliveries recorded in the period. Serving index: `{company, receivedAt}`. */
  private receivedFilter(context: CompanyContext, period: ReportPeriod): Record<string, unknown> {
    return { ...companyFilter(context.id), receivedAt: dateRange(period) };
  }

  async kpi(context: CompanyContext, period: ReportPeriod): Promise<PurchaseKpiView> {
    const [ordered, received] = await Promise.all([
      this.orderModel
        .aggregate<{ orders: number; units: number; subtotalPaise: number }>([
          { $match: this.orderedFilter(context, period) },
          {
            $group: {
              _id: null,
              orders: { $sum: 1 },
              units: { $sum: SUM_ORDER_UNITS },
              // The stored subtotal, computed by the write path from the very
              // lines summed above.
              subtotalPaise: { $sum: '$subtotalPaise' },
            },
          },
        ])
        .exec(),
      this.receiptModel
        .aggregate<{ receipts: number; units: number; subtotalPaise: number }>([
          { $match: this.receivedFilter(context, period) },
          {
            $group: {
              _id: null,
              receipts: { $sum: 1 },
              units: { $sum: SUM_RECEIPT_UNITS },
              // Receipts store no subtotal of their own — unlike sales and
              // orders — so this is computed from each line's own price
              // snapshot, which is what was actually paid for those units.
              subtotalPaise: { $sum: SUM_RECEIPT_VALUE },
            },
          },
        ])
        .exec(),
    ]);

    const commitment = ordered[0] ?? { orders: 0, units: 0, subtotalPaise: 0 };
    const arrival = received[0] ?? { receipts: 0, units: 0, subtotalPaise: 0 };

    return {
      ordered: {
        orders: commitment.orders,
        units: commitment.units,
        subtotalPaise: commitment.subtotalPaise,
      },
      received: {
        receipts: arrival.receipts,
        units: arrival.units,
        subtotalPaise: arrival.subtotalPaise,
        averageReceiptValuePaise: averagePaise(arrival.subtotalPaise, arrival.receipts),
      },
    };
  }

  /**
   * The purchase series. Measured on ARRIVALS.
   *
   * Deliberately the received side rather than the ordered side: this series is
   * plotted against sales, and sales are measured on goods leaving. Pairing an
   * actual with a commitment would put two different kinds of event on one axis.
   */
  async trend(
    context: CompanyContext,
    period: ReportPeriod,
    bucket: ReportBucket,
    now: Date,
  ): Promise<PurchaseTrendPointView[]> {
    const rows = await this.receiptModel
      .aggregate<{ _id: Date; receipts: number; units: number; subtotalPaise: number }>([
        { $match: this.receivedFilter(context, period) },
        {
          $group: {
            _id: bucketExpression('receivedAt', bucket, period),
            receipts: { $sum: 1 },
            units: { $sum: SUM_RECEIPT_UNITS },
            subtotalPaise: { $sum: SUM_RECEIPT_VALUE },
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
        receipts: 0,
        units: 0,
        purchaseSubtotalPaise: 0,
      }),
      (bucketStart, row) => ({
        bucketStart: bucketStart.toISOString(),
        receipts: row.receipts,
        units: row.units,
        purchaseSubtotalPaise: row.subtotalPaise,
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
    return new Map(points.map((point) => [point.bucketStart, point.purchaseSubtotalPaise]));
  }
}
