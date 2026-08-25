/**
 * Report periods, presets and time bucketing.
 *
 * The one place in the reporting layer that knows what "last 30 days" means, so
 * no aggregation pipeline ever computes a date itself.
 *
 * THE INTERVAL IS HALF-OPEN: `[from, to)`. `from` is included, `to` is excluded.
 * This is not a stylistic choice. A closed interval forces every caller to pick
 * an end instant — 23:59:59? .999? .999999? — and whichever they pick silently
 * drops the records in the gap. With a half-open interval, consecutive periods
 * tile the timeline exactly: yesterday's `to` IS today's `from`, and no instant
 * belongs to both or to neither.
 *
 * TIMEZONE. The database stores UTC and this module works in UTC instants. But
 * "today" is a CALENDAR question, and a calendar needs a timezone: at 02:00 IST
 * on the 3rd it is still the 2nd in UTC, so a dashboard that trusted UTC would
 * show an operator in Mumbai the wrong day's takings for five and a half hours
 * every night.
 *
 * The answer here is an explicit offset. `tzOffsetMinutes` is the number of
 * minutes to ADD to UTC to get local wall-clock time — IST is `+330`. Note that
 * this is the OPPOSITE sign to JavaScript's `Date.prototype.getTimezoneOffset()`,
 * which returns `-330` for IST; the client converts, and `report-period.spec`
 * pins the convention.
 *
 * A fixed offset rather than an IANA zone name is a deliberate simplification,
 * and its limit is worth stating: a period that straddles a daylight-saving
 * transition is computed with one offset throughout, so one of its days is an
 * hour long or an hour short. India does not observe DST, which is why this is
 * acceptable now; a zone-aware version would replace `tzOffsetMinutes` with an
 * IANA identifier and pass that straight to `$dateTrunc`, which already accepts
 * one.
 *
 * @see docs/reports.md
 */

import { HttpStatus } from '@nestjs/common';

import { AppException } from '@/common/exceptions/app.exception';
import { ErrorCode } from '@/common/enums/error-code.enum';

const MINUTES_PER_HOUR = 60;
const MS_PER_MINUTE = 60_000;
const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 86_400_000;

/** The widest offset any real zone uses is +14:00 / -12:00. */
const MAX_TZ_OFFSET_MINUTES = 14 * MINUTES_PER_HOUR;
const MIN_TZ_OFFSET_MINUTES = -12 * MINUTES_PER_HOUR;

/**
 * The longest period a report will compute, in days.
 *
 * A bound rather than a preference: without one, a client can ask for a
 * thousand-year range and make the server enumerate four hundred thousand
 * empty buckets to answer it.
 */
export const MAX_PERIOD_DAYS = 1096;

/**
 * The most points any trend returns.
 *
 * A phone cannot render more than a few dozen bars legibly and a chart with
 * four hundred points is a smear, so the bucket is coarsened until the series
 * fits rather than the request being refused.
 */
export const MAX_TREND_POINTS = 400;

/* -------------------------------------------------------------------------- */
/* Presets                                                                    */
/* -------------------------------------------------------------------------- */

export enum RangePreset {
  TODAY = 'TODAY',
  YESTERDAY = 'YESTERDAY',
  LAST_7_DAYS = 'LAST_7_DAYS',
  LAST_30_DAYS = 'LAST_30_DAYS',
  THIS_MONTH = 'THIS_MONTH',
  LAST_MONTH = 'LAST_MONTH',
  CUSTOM = 'CUSTOM',
}

export const RANGE_PRESETS: readonly RangePreset[] = [
  RangePreset.TODAY,
  RangePreset.YESTERDAY,
  RangePreset.LAST_7_DAYS,
  RangePreset.LAST_30_DAYS,
  RangePreset.THIS_MONTH,
  RangePreset.LAST_MONTH,
  RangePreset.CUSTOM,
];

/** What a request resolves to. Both instants are UTC; `to` is EXCLUSIVE. */
export interface ReportPeriod {
  from: Date;
  /** Exclusive. See the note at the top of this file. */
  to: Date;
  /** Minutes to ADD to UTC for local wall-clock time. IST is +330. */
  tzOffsetMinutes: number;
}

/* -------------------------------------------------------------------------- */
/* Buckets                                                                    */
/* -------------------------------------------------------------------------- */

export enum ReportBucket {
  HOUR = 'HOUR',
  DAY = 'DAY',
  WEEK = 'WEEK',
  MONTH = 'MONTH',
}

export const REPORT_BUCKETS: readonly ReportBucket[] = [
  ReportBucket.HOUR,
  ReportBucket.DAY,
  ReportBucket.WEEK,
  ReportBucket.MONTH,
];

/** `$dateTrunc` unit names. The one place the driver's spelling is used. */
const DATE_TRUNC_UNIT: Readonly<Record<ReportBucket, 'hour' | 'day' | 'week' | 'month'>> = {
  [ReportBucket.HOUR]: 'hour',
  [ReportBucket.DAY]: 'day',
  [ReportBucket.WEEK]: 'week',
  [ReportBucket.MONTH]: 'month',
};

export function dateTruncUnit(bucket: ReportBucket): 'hour' | 'day' | 'week' | 'month' {
  return DATE_TRUNC_UNIT[bucket];
}

/* -------------------------------------------------------------------------- */
/* Offset helpers                                                             */
/* -------------------------------------------------------------------------- */

function assertValidOffset(tzOffsetMinutes: number): void {
  if (
    !Number.isInteger(tzOffsetMinutes) ||
    tzOffsetMinutes < MIN_TZ_OFFSET_MINUTES ||
    tzOffsetMinutes > MAX_TZ_OFFSET_MINUTES
  ) {
    throw new AppException(
      ErrorCode.REPORT_INVALID_RANGE,
      'Timezone offset must be a whole number of minutes between -720 and +840.',
      HttpStatus.BAD_REQUEST,
      [{ field: 'tzOffsetMinutes', constraints: [`received ${String(tzOffsetMinutes)}`] }],
    );
  }
}

/**
 * Formats an offset the way `$dateTrunc` wants it: `330` -> `"+05:30"`.
 *
 * MongoDB accepts either an Olson zone name or a UTC offset string here, and a
 * fixed offset is what this module models — see the timezone note above.
 */
export function offsetToTimezone(tzOffsetMinutes: number): string {
  assertValidOffset(tzOffsetMinutes);

  const sign = tzOffsetMinutes < 0 ? '-' : '+';
  const absolute = Math.abs(tzOffsetMinutes);
  const hours = Math.floor(absolute / MINUTES_PER_HOUR);
  const minutes = absolute % MINUTES_PER_HOUR;

  return `${sign}${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
}

/**
 * The local calendar date an instant falls on, as a `[year, month, day]` tuple.
 *
 * Shifting into "local milliseconds" and then reading the UTC fields is the
 * whole trick: it lets the standard UTC getters answer local calendar questions
 * without a zone database.
 */
function localParts(instant: Date, tzOffsetMinutes: number): [number, number, number] {
  const shifted = new Date(instant.getTime() + tzOffsetMinutes * MS_PER_MINUTE);
  return [shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()];
}

/** The UTC instant at which a given local calendar midnight occurs. */
function localMidnightUtc(
  year: number,
  month: number,
  day: number,
  tzOffsetMinutes: number,
): Date {
  return new Date(Date.UTC(year, month, day) - tzOffsetMinutes * MS_PER_MINUTE);
}

/* -------------------------------------------------------------------------- */
/* Preset resolution                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Turns a preset into a concrete UTC interval.
 *
 * EVERY PRESET ENDS AT THE EXCLUSIVE END OF ITS CALENDAR PERIOD, not at `now`.
 * `TODAY` therefore runs to tomorrow's local midnight. That keeps consecutive
 * periods tiling exactly, keeps `YESTERDAY` and `TODAY` the same shape, and
 * costs nothing in the data — no record has a future timestamp.
 *
 * Where it would cost something is a chart: enumerating buckets to the end of
 * the period would draw the rest of today as a row of zeros that reads as "we
 * sold nothing this afternoon" rather than "the afternoon has not happened".
 * `enumerateBuckets` clamps to the present for exactly that reason.
 */
export function resolvePreset(
  preset: Exclude<RangePreset, RangePreset.CUSTOM>,
  now: Date,
  tzOffsetMinutes: number,
): ReportPeriod {
  assertValidOffset(tzOffsetMinutes);

  const [year, month, day] = localParts(now, tzOffsetMinutes);
  const midnight = (y: number, m: number, d: number): Date =>
    localMidnightUtc(y, m, d, tzOffsetMinutes);

  const startOfToday = midnight(year, month, day);
  const startOfTomorrow = midnight(year, month, day + 1);

  switch (preset) {
    case RangePreset.TODAY:
      return { from: startOfToday, to: startOfTomorrow, tzOffsetMinutes };

    case RangePreset.YESTERDAY:
      return { from: midnight(year, month, day - 1), to: startOfToday, tzOffsetMinutes };

    // Inclusive of today, so "last 7 days" is seven calendar days ending with
    // this one — the reading somebody expects when they tap it at lunchtime.
    case RangePreset.LAST_7_DAYS:
      return { from: midnight(year, month, day - 6), to: startOfTomorrow, tzOffsetMinutes };

    case RangePreset.LAST_30_DAYS:
      return { from: midnight(year, month, day - 29), to: startOfTomorrow, tzOffsetMinutes };

    case RangePreset.THIS_MONTH:
      return { from: midnight(year, month, 1), to: midnight(year, month + 1, 1), tzOffsetMinutes };

    case RangePreset.LAST_MONTH:
      return {
        from: midnight(year, month - 1, 1),
        to: midnight(year, month, 1),
        tzOffsetMinutes,
      };
  }
}

/**
 * The period immediately before this one, of the same length.
 *
 * What a comparison is measured against. Length rather than calendar unit on
 * purpose: comparing a 31-day month against a 28-day one would attribute three
 * days of trading to a trend.
 */
export function previousPeriod(period: ReportPeriod): ReportPeriod {
  const span = period.to.getTime() - period.from.getTime();
  return {
    from: new Date(period.from.getTime() - span),
    to: period.from,
    tzOffsetMinutes: period.tzOffsetMinutes,
  };
}

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

function invalidRange(message: string, field: string, detail: string): AppException {
  return new AppException(ErrorCode.REPORT_INVALID_RANGE, message, HttpStatus.BAD_REQUEST, [
    { field, constraints: [detail] },
  ]);
}

/**
 * Builds a period from explicit instants, refusing the ones that cannot mean
 * anything.
 *
 * An EMPTY range (`from === to`) is refused rather than silently returning
 * nothing: under a half-open interval it selects no instant at all, so a client
 * that sent one would get a page of zeros and no indication that it had asked
 * the wrong question.
 */
export function makePeriod(from: Date, to: Date, tzOffsetMinutes: number): ReportPeriod {
  assertValidOffset(tzOffsetMinutes);

  if (Number.isNaN(from.getTime())) {
    throw invalidRange('The start of the range is not a valid date.', 'from', 'unparseable');
  }
  if (Number.isNaN(to.getTime())) {
    throw invalidRange('The end of the range is not a valid date.', 'to', 'unparseable');
  }

  if (to.getTime() <= from.getTime()) {
    throw invalidRange(
      'The end of the range must be after the start.',
      'to',
      `from ${from.toISOString()} to ${to.toISOString()}`,
    );
  }

  const days = (to.getTime() - from.getTime()) / MS_PER_DAY;
  if (days > MAX_PERIOD_DAYS) {
    throw invalidRange(
      `A report period cannot be longer than ${String(MAX_PERIOD_DAYS)} days.`,
      'to',
      `span ${String(Math.ceil(days))} days`,
    );
  }

  return { from, to, tzOffsetMinutes };
}

/* -------------------------------------------------------------------------- */
/* Bucket selection                                                           */
/* -------------------------------------------------------------------------- */

const APPROX_DAYS_PER_MONTH = 30.4375;

/**
 * The natural bucket for a period, when the caller has not chosen one.
 *
 * The thresholds are about LEGIBILITY, not arithmetic: a day of trading is
 * interesting hour by hour, a month is interesting day by day, and a year is a
 * wall of noise unless it is monthly.
 */
export function chooseBucket(period: ReportPeriod): ReportBucket {
  const days = (period.to.getTime() - period.from.getTime()) / MS_PER_DAY;

  if (days <= 2) return ReportBucket.HOUR;
  if (days <= 31) return ReportBucket.DAY;
  if (days <= 120) return ReportBucket.WEEK;
  return ReportBucket.MONTH;
}

/** How many points a bucket produces over a period. Approximate for months. */
function estimatePoints(period: ReportPeriod, bucket: ReportBucket): number {
  const days = (period.to.getTime() - period.from.getTime()) / MS_PER_DAY;

  switch (bucket) {
    case ReportBucket.HOUR:
      return Math.ceil(days * 24);
    case ReportBucket.DAY:
      return Math.ceil(days);
    case ReportBucket.WEEK:
      return Math.ceil(days / 7);
    case ReportBucket.MONTH:
      return Math.ceil(days / APPROX_DAYS_PER_MONTH);
  }
}

const COARSER: Readonly<Record<ReportBucket, ReportBucket | null>> = {
  [ReportBucket.HOUR]: ReportBucket.DAY,
  [ReportBucket.DAY]: ReportBucket.WEEK,
  [ReportBucket.WEEK]: ReportBucket.MONTH,
  [ReportBucket.MONTH]: null,
};

/**
 * Settles the bucket for a request: the caller's choice if they made one,
 * otherwise the natural one — then coarsened until the series is renderable.
 *
 * COARSENING RATHER THAN REFUSING. Somebody who asks for two years of hourly
 * sales has asked a reasonable question badly; answering it monthly is more
 * useful than a 400 telling them so, and the response says which bucket it
 * actually used.
 */
export function resolveBucket(period: ReportPeriod, requested?: ReportBucket): ReportBucket {
  let bucket = requested ?? chooseBucket(period);

  while (estimatePoints(period, bucket) > MAX_TREND_POINTS) {
    const coarser = COARSER[bucket];
    if (coarser === null) break;
    bucket = coarser;
  }

  return bucket;
}

/* -------------------------------------------------------------------------- */
/* Bucket enumeration                                                         */
/* -------------------------------------------------------------------------- */

/** The start of the bucket an instant falls in, in local calendar terms. */
function truncate(instant: Date, bucket: ReportBucket, tzOffsetMinutes: number): Date {
  const offsetMs = tzOffsetMinutes * MS_PER_MINUTE;
  const shifted = new Date(instant.getTime() + offsetMs);

  switch (bucket) {
    case ReportBucket.HOUR:
      return new Date(Math.floor(shifted.getTime() / MS_PER_HOUR) * MS_PER_HOUR - offsetMs);

    case ReportBucket.DAY:
      return new Date(Math.floor(shifted.getTime() / MS_PER_DAY) * MS_PER_DAY - offsetMs);

    case ReportBucket.WEEK: {
      // Sunday-start, matching `$dateTrunc`'s default `startOfWeek`. The two
      // must agree or the zero-filled skeleton will not line up with the keys
      // the database returns.
      const dayOfWeek = shifted.getUTCDay();
      const midnight = Math.floor(shifted.getTime() / MS_PER_DAY) * MS_PER_DAY;
      return new Date(midnight - dayOfWeek * MS_PER_DAY - offsetMs);
    }

    case ReportBucket.MONTH:
      return new Date(
        Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1) - offsetMs,
      );
  }
}

/** The start of the bucket after this one. */
function advance(bucketStart: Date, bucket: ReportBucket, tzOffsetMinutes: number): Date {
  switch (bucket) {
    case ReportBucket.HOUR:
      return new Date(bucketStart.getTime() + MS_PER_HOUR);

    case ReportBucket.DAY:
      return new Date(bucketStart.getTime() + MS_PER_DAY);

    case ReportBucket.WEEK:
      return new Date(bucketStart.getTime() + 7 * MS_PER_DAY);

    case ReportBucket.MONTH: {
      // Months are not a fixed number of milliseconds, so this one has to go
      // through the calendar rather than through arithmetic.
      const offsetMs = tzOffsetMinutes * MS_PER_MINUTE;
      const shifted = new Date(bucketStart.getTime() + offsetMs);
      return new Date(
        Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth() + 1, 1) - offsetMs,
      );
    }
  }
}

/**
 * Every bucket start in a period, in order — the skeleton a trend is filled
 * into.
 *
 * ZERO-FILLING IS THE POINT. A `$group` returns only the buckets that had data,
 * so a quiet Tuesday simply vanishes and the chart silently joins Monday to
 * Wednesday. Producing the skeleton here and merging the aggregation into it
 * means a quiet day is a zero, which is what actually happened.
 *
 * CLAMPED TO `now`. Buckets that have not started yet are omitted, so a chart of
 * today shows the hours that have happened rather than a row of zeros stretching
 * to midnight. A period entirely in the past is unaffected.
 */
export function enumerateBuckets(
  period: ReportPeriod,
  bucket: ReportBucket,
  now: Date = new Date(),
): Date[] {
  const limit = Math.min(period.to.getTime(), Math.max(now.getTime(), period.from.getTime() + 1));

  const buckets: Date[] = [];
  let cursor = truncate(period.from, bucket, period.tzOffsetMinutes);

  // The first bucket can start before `from` when `from` is mid-bucket; it is
  // still the bucket that `from`'s data lands in, so it belongs in the series.
  while (cursor.getTime() < limit && buckets.length <= MAX_TREND_POINTS) {
    buckets.push(cursor);
    cursor = advance(cursor, bucket, period.tzOffsetMinutes);
  }

  return buckets;
}

/** ISO-8601, the form every timestamp crosses the wire in. */
export function toIso(date: Date): string {
  return date.toISOString();
}
