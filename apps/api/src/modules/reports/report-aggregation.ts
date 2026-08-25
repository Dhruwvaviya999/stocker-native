/**
 * The pieces every reporting pipeline is built from.
 *
 * Small, boring and shared on purpose. A bucketing expression written twice
 * drifts, and two pipelines that disagree about where a week starts produce two
 * charts that disagree about the same Tuesday.
 *
 * NOTHING HERE TAKES CLIENT INPUT DIRECTLY. Every function takes an already
 * validated enum or an already resolved `ReportPeriod`, so no string a caller
 * chose can reach an aggregation stage. See `dto/reports-request.dto.ts`.
 */

import { Types } from 'mongoose';

import {
  dateTruncUnit,
  enumerateBuckets,
  offsetToTimezone,
  type ReportBucket,
  type ReportPeriod,
} from './report-period';

/** The company filter every single pipeline starts with. Never optional. */
export function companyFilter(companyId: string): { company: Types.ObjectId } {
  return { company: new Types.ObjectId(companyId) };
}

/**
 * A half-open range predicate on one date field.
 *
 * `$gte` / `$lt` — never `$lte`. The whole date-range contract rests on this
 * one asymmetry, so it exists in exactly one place.
 */
export function dateRange(period: ReportPeriod): { $gte: Date; $lt: Date } {
  return { $gte: period.from, $lt: period.to };
}

/**
 * The `$dateTrunc` expression that assigns a document to its bucket.
 *
 * The timezone is what makes a "day" the operator's day rather than UTC's, and
 * `startOfWeek` is pinned to Sunday so the database agrees with
 * `enumerateBuckets` about where a week begins. If those two ever disagree the
 * merge below finds no matching key and every bucket silently reads zero, which
 * is the kind of bug that looks like a quiet fortnight.
 */
export function bucketExpression(
  field: string,
  bucket: ReportBucket,
  period: ReportPeriod,
): Record<string, unknown> {
  return {
    $dateTrunc: {
      date: `$${field}`,
      unit: dateTruncUnit(bucket),
      timezone: offsetToTimezone(period.tzOffsetMinutes),
      startOfWeek: 'sunday',
    },
  };
}

/**
 * Integer division that answers 0 rather than NaN or Infinity.
 *
 * An average order value over a period with no orders is not infinite and it is
 * not "not a number" — it is nothing, and a dashboard should say so. Every
 * average and every percentage in this module goes through here.
 */
export function safeDivide(numerator: number, denominator: number): number {
  if (denominator === 0) return 0;
  return numerator / denominator;
}

/** A rupee average, rounded to whole paise. Money never leaves as a fraction. */
export function averagePaise(totalPaise: number, count: number): number {
  return Math.round(safeDivide(totalPaise, count));
}

/**
 * A share of a total, as a percentage rounded to one decimal place.
 *
 * Zero total gives zero, not a division error — an empty warehouse is 0% at the
 * Shop and 0% at the Godown, and that reads correctly.
 */
export function percentageOf(part: number, total: number): number {
  return Math.round(safeDivide(part * 100, total) * 10) / 10;
}

/* -------------------------------------------------------------------------- */
/* Zero-filling                                                               */
/* -------------------------------------------------------------------------- */

/** One row as a `$group` returns it: a bucket start and whatever was summed. */
export interface BucketedRow {
  _id: Date | null;
}

/**
 * Merges a sparse aggregation result into the full bucket skeleton.
 *
 * THIS IS WHY TRENDS ARE CORRECT. A `$group` emits only the buckets that had
 * documents, so a Tuesday with no sales does not appear at all and a chart drawn
 * straight from the result joins Monday to Wednesday as though nothing happened
 * in between. Filling the gaps with an explicit zero is the difference between
 * "we sold nothing on Tuesday" and "Tuesday is missing".
 *
 * Keyed on the millisecond value rather than the Date object, because two Date
 * instances for the same instant are not equal and a Map keyed on them would
 * match nothing.
 */
export function zeroFill<TRow extends BucketedRow, TPoint>(
  period: ReportPeriod,
  bucket: ReportBucket,
  rows: readonly TRow[],
  empty: (bucketStart: Date) => TPoint,
  fill: (bucketStart: Date, row: TRow) => TPoint,
  now: Date = new Date(),
): TPoint[] {
  const byInstant = new Map<number, TRow>();
  for (const row of rows) {
    if (row._id !== null) {
      byInstant.set(row._id.getTime(), row);
    }
  }

  return enumerateBuckets(period, bucket, now).map((bucketStart) => {
    const row = byInstant.get(bucketStart.getTime());
    return row === undefined ? empty(bucketStart) : fill(bucketStart, row);
  });
}

/* -------------------------------------------------------------------------- */
/* Sale line arithmetic                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Units on a sale, summed without unwinding it.
 *
 * `$sum` applied to an array expression sums the array, so the whole document's
 * quantity is one expression rather than a `$unwind` that multiplies the
 * pipeline's input by the average basket size. For a KPI that only wants totals
 * that is a large saving; rankings still unwind, because they genuinely need
 * one row per line.
 */
export const SUM_SALE_UNITS = { $sum: '$items.quantity' } as const;

/** The same, for a purchase receipt's lines. */
export const SUM_RECEIPT_UNITS = { $sum: '$lines.quantity' } as const;

/**
 * The value of a receipt's lines, computed rather than stored.
 *
 * A purchase receipt has no `subtotalPaise` field — unlike a sale, which stores
 * one — so this is the only way to get it, and it is computed from the line's
 * own price snapshot rather than from the order's current one.
 */
export const SUM_RECEIPT_VALUE = {
  $sum: {
    $map: {
      input: '$lines',
      as: 'line',
      in: { $multiply: ['$$line.quantity', '$$line.unitPurchasePricePaise'] },
    },
  },
} as const;

/** Ordered value on a purchase order, from its own lines. */
export const SUM_ORDER_UNITS = { $sum: '$items.orderedQuantity' } as const;

/* -------------------------------------------------------------------------- */
/* Ids                                                                        */
/* -------------------------------------------------------------------------- */

/** A hex string, or `null` when there was nothing to convert. */
export function idToString(value: Types.ObjectId | null | undefined): string | null {
  return value === null || value === undefined ? null : value.toString();
}
