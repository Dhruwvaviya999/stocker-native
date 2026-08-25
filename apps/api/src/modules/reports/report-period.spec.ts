/**
 * The date-range core, tested where it is easiest to get wrong: at the edges.
 *
 * No database and no Nest — these are pure functions, and the boundary
 * behaviour of a reporting period is a property of the arithmetic rather than
 * of any query. Every assertion here is a fact the aggregations downstream take
 * for granted.
 */

import { AppException } from '@/common/exceptions/app.exception';
import { ErrorCode } from '@/common/enums/error-code.enum';

import {
  chooseBucket,
  dateTruncUnit,
  enumerateBuckets,
  makePeriod,
  MAX_PERIOD_DAYS,
  MAX_TREND_POINTS,
  offsetToTimezone,
  previousPeriod,
  RangePreset,
  ReportBucket,
  resolveBucket,
  resolvePreset,
} from './report-period';

/** Indian Standard Time, the app's home offset. Minutes to ADD to UTC. */
const IST = 330;
const UTC = 0;
/** A whole-hour negative offset, to prove the sign handling both ways. */
const NEW_YORK_EST = -300;

function iso(value: string): Date {
  return new Date(value);
}

describe('offsetToTimezone', () => {
  it('formats the offsets $dateTrunc understands', () => {
    expect(offsetToTimezone(0)).toBe('+00:00');
    expect(offsetToTimezone(IST)).toBe('+05:30');
    expect(offsetToTimezone(NEW_YORK_EST)).toBe('-05:00');
    expect(offsetToTimezone(-570)).toBe('-09:30');
    expect(offsetToTimezone(840)).toBe('+14:00');
  });

  it('refuses an offset no real zone uses', () => {
    expect(() => offsetToTimezone(900)).toThrow(AppException);
    expect(() => offsetToTimezone(-800)).toThrow(AppException);
    // Half-minute offsets are not a thing, and allowing them would let a client
    // shift bucket boundaries by arbitrary amounts.
    expect(() => offsetToTimezone(30.5)).toThrow(AppException);
  });
});

describe('resolvePreset', () => {
  /*
   * 2026-08-25T07:34:00Z is 13:04 on the 25th in IST, and 03:34 on the 25th in
   * New York. Chosen so the UTC date and both local dates agree, isolating the
   * arithmetic under test.
   */
  const now = iso('2026-08-25T07:34:00.000Z');

  it('gives TODAY as one local calendar day, half-open', () => {
    const period = resolvePreset(RangePreset.TODAY, now, IST);

    // Local midnight on the 25th in IST is 18:30 UTC on the 24th.
    expect(period.from.toISOString()).toBe('2026-08-24T18:30:00.000Z');
    expect(period.to.toISOString()).toBe('2026-08-25T18:30:00.000Z');
    expect(period.to.getTime() - period.from.getTime()).toBe(86_400_000);
  });

  it('gives a different day for the same instant in a different zone', () => {
    // The whole reason the offset exists. At 07:34 UTC these two operators are
    // on the same calendar day, but their days started at different instants.
    const mumbai = resolvePreset(RangePreset.TODAY, now, IST);
    const newYork = resolvePreset(RangePreset.TODAY, now, NEW_YORK_EST);

    expect(mumbai.from.toISOString()).toBe('2026-08-24T18:30:00.000Z');
    // Local time in New York is UTC-5, so the 25th began at 05:00 UTC there —
    // ten and a half hours after it began in Mumbai.
    expect(newYork.from.toISOString()).toBe('2026-08-25T05:00:00.000Z');
  });

  it('puts a late-evening IST instant on the right local day', () => {
    // 2026-08-25T20:00Z is 01:30 on the 26th in IST. A dashboard that trusted
    // UTC would show this operator the 25th's takings after midnight.
    const lateEvening = iso('2026-08-25T20:00:00.000Z');
    const period = resolvePreset(RangePreset.TODAY, lateEvening, IST);

    expect(period.from.toISOString()).toBe('2026-08-25T18:30:00.000Z');
    expect(period.to.toISOString()).toBe('2026-08-26T18:30:00.000Z');
  });

  it('tiles consecutive periods exactly', () => {
    // The property the half-open interval exists for: no instant is in both
    // yesterday and today, and none is in neither.
    const today = resolvePreset(RangePreset.TODAY, now, IST);
    const yesterday = resolvePreset(RangePreset.YESTERDAY, now, IST);

    expect(yesterday.to.getTime()).toBe(today.from.getTime());
  });

  it('counts LAST_7_DAYS inclusive of today', () => {
    const period = resolvePreset(RangePreset.LAST_7_DAYS, now, IST);

    expect(period.from.toISOString()).toBe('2026-08-18T18:30:00.000Z');
    expect(period.to.toISOString()).toBe('2026-08-25T18:30:00.000Z');
    expect((period.to.getTime() - period.from.getTime()) / 86_400_000).toBe(7);
  });

  it('counts LAST_30_DAYS inclusive of today', () => {
    const period = resolvePreset(RangePreset.LAST_30_DAYS, now, IST);
    expect((period.to.getTime() - period.from.getTime()) / 86_400_000).toBe(30);
  });

  it('runs THIS_MONTH to the start of the next one', () => {
    const period = resolvePreset(RangePreset.THIS_MONTH, now, IST);

    expect(period.from.toISOString()).toBe('2026-07-31T18:30:00.000Z');
    expect(period.to.toISOString()).toBe('2026-08-31T18:30:00.000Z');
  });

  it('runs LAST_MONTH over the whole previous month', () => {
    const period = resolvePreset(RangePreset.LAST_MONTH, now, IST);

    expect(period.from.toISOString()).toBe('2026-06-30T18:30:00.000Z');
    expect(period.to.toISOString()).toBe('2026-07-31T18:30:00.000Z');
  });

  it('crosses a year boundary without special-casing', () => {
    const january = iso('2026-01-15T10:00:00.000Z');

    const lastMonth = resolvePreset(RangePreset.LAST_MONTH, january, UTC);
    expect(lastMonth.from.toISOString()).toBe('2025-12-01T00:00:00.000Z');
    expect(lastMonth.to.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });

  it('handles the first of the month, where the previous day is in another month', () => {
    const firstOfMarch = iso('2026-03-01T02:00:00.000Z');

    const yesterday = resolvePreset(RangePreset.YESTERDAY, firstOfMarch, UTC);
    expect(yesterday.from.toISOString()).toBe('2026-02-28T00:00:00.000Z');
    expect(yesterday.to.toISOString()).toBe('2026-03-01T00:00:00.000Z');
  });

  it('handles a leap February', () => {
    const leapMarch = iso('2028-03-10T00:00:00.000Z');
    const lastMonth = resolvePreset(RangePreset.LAST_MONTH, leapMarch, UTC);

    expect(lastMonth.from.toISOString()).toBe('2028-02-01T00:00:00.000Z');
    expect(lastMonth.to.toISOString()).toBe('2028-03-01T00:00:00.000Z');
    expect((lastMonth.to.getTime() - lastMonth.from.getTime()) / 86_400_000).toBe(29);
  });

  it('carries the offset through onto the period', () => {
    expect(resolvePreset(RangePreset.TODAY, now, IST).tzOffsetMinutes).toBe(IST);
  });
});

describe('previousPeriod', () => {
  it('is the same LENGTH immediately before, not the previous calendar unit', () => {
    // Comparing a 31-day month against a 28-day one would attribute three days
    // of trading to a trend.
    const period = makePeriod(iso('2026-08-01T00:00:00Z'), iso('2026-09-01T00:00:00Z'), UTC);
    const previous = previousPeriod(period);

    expect(previous.to.getTime()).toBe(period.from.getTime());
    expect(previous.to.getTime() - previous.from.getTime()).toBe(
      period.to.getTime() - period.from.getTime(),
    );
    expect(previous.from.toISOString()).toBe('2026-07-01T00:00:00.000Z');
  });

  it('abuts the period exactly, so nothing is counted twice', () => {
    const period = resolvePreset(RangePreset.TODAY, iso('2026-08-25T07:34:00Z'), IST);
    const previous = previousPeriod(period);

    expect(previous.to.getTime()).toBe(period.from.getTime());
  });
});

describe('makePeriod', () => {
  it('accepts a well-formed range', () => {
    const period = makePeriod(iso('2026-08-01T00:00:00Z'), iso('2026-08-02T00:00:00Z'), UTC);
    expect(period.from.toISOString()).toBe('2026-08-01T00:00:00.000Z');
  });

  it('refuses a reversed range', () => {
    expect(() =>
      makePeriod(iso('2026-08-02T00:00:00Z'), iso('2026-08-01T00:00:00Z'), UTC),
    ).toThrow(AppException);
  });

  it('refuses an EMPTY range rather than answering zero', () => {
    // Under a half-open interval `from === to` selects no instant at all. A page
    // of zeros would look like a quiet day rather than a malformed question.
    const instant = iso('2026-08-01T00:00:00Z');
    expect(() => makePeriod(instant, instant, UTC)).toThrow(AppException);
  });

  it('refuses an unparseable date', () => {
    expect(() => makePeriod(new Date('nonsense'), iso('2026-08-01T00:00:00Z'), UTC)).toThrow(
      AppException,
    );
    expect(() => makePeriod(iso('2026-08-01T00:00:00Z'), new Date('nonsense'), UTC)).toThrow(
      AppException,
    );
  });

  it('refuses a range longer than the cap', () => {
    const from = iso('2020-01-01T00:00:00Z');
    const to = new Date(from.getTime() + (MAX_PERIOD_DAYS + 1) * 86_400_000);

    expect(() => makePeriod(from, to, UTC)).toThrow(AppException);
  });

  it('allows a range exactly at the cap', () => {
    const from = iso('2020-01-01T00:00:00Z');
    const to = new Date(from.getTime() + MAX_PERIOD_DAYS * 86_400_000);

    expect(() => makePeriod(from, to, UTC)).not.toThrow();
  });

  it('reports every refusal as REPORT_INVALID_RANGE', () => {
    try {
      makePeriod(iso('2026-08-02T00:00:00Z'), iso('2026-08-01T00:00:00Z'), UTC);
      throw new Error('expected a refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).getErrorCode()).toBe(ErrorCode.REPORT_INVALID_RANGE);
    }
  });

  it('refuses an out-of-range timezone offset', () => {
    expect(() =>
      makePeriod(iso('2026-08-01T00:00:00Z'), iso('2026-08-02T00:00:00Z'), 999),
    ).toThrow(AppException);
  });
});

describe('chooseBucket', () => {
  function span(days: number): ReturnType<typeof makePeriod> {
    const from = iso('2026-01-01T00:00:00Z');
    return makePeriod(from, new Date(from.getTime() + days * 86_400_000), UTC);
  }

  it('reads a single day hour by hour', () => {
    expect(chooseBucket(span(1))).toBe(ReportBucket.HOUR);
    expect(chooseBucket(span(2))).toBe(ReportBucket.HOUR);
  });

  it('reads a week or a month day by day', () => {
    expect(chooseBucket(span(7))).toBe(ReportBucket.DAY);
    expect(chooseBucket(span(30))).toBe(ReportBucket.DAY);
    expect(chooseBucket(span(31))).toBe(ReportBucket.DAY);
  });

  it('reads a quarter week by week', () => {
    expect(chooseBucket(span(32))).toBe(ReportBucket.WEEK);
    expect(chooseBucket(span(90))).toBe(ReportBucket.WEEK);
    expect(chooseBucket(span(120))).toBe(ReportBucket.WEEK);
  });

  it('reads a year month by month', () => {
    expect(chooseBucket(span(121))).toBe(ReportBucket.MONTH);
    expect(chooseBucket(span(365))).toBe(ReportBucket.MONTH);
  });
});

describe('resolveBucket', () => {
  function span(days: number): ReturnType<typeof makePeriod> {
    const from = iso('2026-01-01T00:00:00Z');
    return makePeriod(from, new Date(from.getTime() + days * 86_400_000), UTC);
  }

  it('honours an explicit choice when the series stays renderable', () => {
    expect(resolveBucket(span(7), ReportBucket.HOUR)).toBe(ReportBucket.HOUR);
    expect(resolveBucket(span(365), ReportBucket.MONTH)).toBe(ReportBucket.MONTH);
  });

  it('COARSENS rather than refusing an unrenderable request', () => {
    // Two years of hourly sales is a reasonable question asked badly. Coarsening
    // one step at a time answers it as finely as a phone can draw: hourly is
    // 17,520 points and daily is 730, but weekly is 105 and fits — so it stops
    // there rather than jumping all the way to months.
    expect(resolveBucket(span(730), ReportBucket.HOUR)).toBe(ReportBucket.WEEK);
    // Three years of daily needs one more step.
    expect(resolveBucket(span(1096), ReportBucket.DAY)).toBe(ReportBucket.WEEK);
  });

  it('never produces more points than a phone can draw', () => {
    for (const days of [1, 7, 30, 120, 365, 730, MAX_PERIOD_DAYS]) {
      for (const bucket of [ReportBucket.HOUR, ReportBucket.DAY, ReportBucket.WEEK]) {
        const period = span(days);
        const resolved = resolveBucket(period, bucket);
        expect(enumerateBuckets(period, resolved, period.to).length).toBeLessThanOrEqual(
          MAX_TREND_POINTS + 1,
        );
      }
    }
  });

  it('falls back to the natural bucket when none is requested', () => {
    expect(resolveBucket(span(7))).toBe(ReportBucket.DAY);
  });
});

describe('enumerateBuckets', () => {
  it('produces one bucket per local day, aligned to local midnight', () => {
    const period = makePeriod(
      iso('2026-08-24T18:30:00Z'),
      iso('2026-08-27T18:30:00Z'),
      330,
    );

    const buckets = enumerateBuckets(period, ReportBucket.DAY, iso('2026-08-27T18:30:00Z'));

    expect(buckets.map((b) => b.toISOString())).toEqual([
      '2026-08-24T18:30:00.000Z',
      '2026-08-25T18:30:00.000Z',
      '2026-08-26T18:30:00.000Z',
    ]);
  });

  it('CLAMPS to the present, so a chart of today stops at the current hour', () => {
    // Buckets that have not started yet are omitted. Drawing them would say "we
    // sold nothing this afternoon" about an afternoon that has not happened.
    const period = makePeriod(iso('2026-08-25T00:00:00Z'), iso('2026-08-26T00:00:00Z'), UTC);
    const buckets = enumerateBuckets(period, ReportBucket.HOUR, iso('2026-08-25T05:20:00Z'));

    expect(buckets).toHaveLength(6);
    expect(buckets[0]!.toISOString()).toBe('2026-08-25T00:00:00.000Z');
    expect(buckets[5]!.toISOString()).toBe('2026-08-25T05:00:00.000Z');
  });

  it('is unaffected by the clamp when the period is entirely in the past', () => {
    const period = makePeriod(iso('2026-08-01T00:00:00Z'), iso('2026-08-04T00:00:00Z'), UTC);
    const buckets = enumerateBuckets(period, ReportBucket.DAY, iso('2026-09-01T00:00:00Z'));

    expect(buckets).toHaveLength(3);
  });

  it('includes the bucket a mid-bucket start falls into', () => {
    // `from` at 09:30 still belongs to the 09:00 hour, and its data lands there,
    // so the series has to contain that bucket or the total will not reconcile.
    const period = makePeriod(iso('2026-08-25T09:30:00Z'), iso('2026-08-25T12:00:00Z'), UTC);
    const buckets = enumerateBuckets(period, ReportBucket.HOUR, iso('2026-08-25T12:00:00Z'));

    expect(buckets[0]!.toISOString()).toBe('2026-08-25T09:00:00.000Z');
    expect(buckets).toHaveLength(3);
  });

  it('aligns weeks to Sunday, matching $dateTrunc', () => {
    // The skeleton and the database must agree on where a week starts, or the
    // merge finds no matching key and every bucket reads zero.
    const period = makePeriod(iso('2026-08-01T00:00:00Z'), iso('2026-08-29T00:00:00Z'), UTC);
    const buckets = enumerateBuckets(period, ReportBucket.WEEK, iso('2026-08-29T00:00:00Z'));

    for (const bucket of buckets) {
      expect(bucket.getUTCDay()).toBe(0);
    }
    // 2026-08-01 is a Saturday, so the first week starts on 2026-07-26.
    expect(buckets[0]!.toISOString()).toBe('2026-07-26T00:00:00.000Z');
  });

  it('steps months through the calendar, not through milliseconds', () => {
    const period = makePeriod(iso('2026-01-01T00:00:00Z'), iso('2026-05-01T00:00:00Z'), UTC);
    const buckets = enumerateBuckets(period, ReportBucket.MONTH, iso('2026-05-01T00:00:00Z'));

    expect(buckets.map((b) => b.toISOString())).toEqual([
      '2026-01-01T00:00:00.000Z',
      '2026-02-01T00:00:00.000Z',
      '2026-03-01T00:00:00.000Z',
      '2026-04-01T00:00:00.000Z',
    ]);
  });

  it('steps months correctly across a year boundary', () => {
    const period = makePeriod(iso('2026-11-01T00:00:00Z'), iso('2027-02-01T00:00:00Z'), UTC);
    const buckets = enumerateBuckets(period, ReportBucket.MONTH, iso('2027-02-01T00:00:00Z'));

    expect(buckets.map((b) => b.toISOString())).toEqual([
      '2026-11-01T00:00:00.000Z',
      '2026-12-01T00:00:00.000Z',
      '2027-01-01T00:00:00.000Z',
    ]);
  });

  it('offsets month buckets to local midnight too', () => {
    const period = makePeriod(iso('2026-07-31T18:30:00Z'), iso('2026-09-30T18:30:00Z'), IST);
    const buckets = enumerateBuckets(period, ReportBucket.MONTH, iso('2026-09-30T18:30:00Z'));

    expect(buckets.map((b) => b.toISOString())).toEqual([
      '2026-07-31T18:30:00.000Z',
      '2026-08-31T18:30:00.000Z',
    ]);
  });

  it('always returns at least one bucket for a valid period', () => {
    // A period cannot be empty (makePeriod refuses that), so a series that came
    // back with no buckets at all would be a bug rather than a quiet day.
    const period = makePeriod(iso('2026-08-25T09:00:00Z'), iso('2026-08-25T09:00:01Z'), UTC);
    expect(enumerateBuckets(period, ReportBucket.HOUR, iso('2026-08-25T09:00:00Z'))).toHaveLength(
      1,
    );
  });
});

describe('dateTruncUnit', () => {
  it('maps every bucket to the spelling the driver expects', () => {
    expect(dateTruncUnit(ReportBucket.HOUR)).toBe('hour');
    expect(dateTruncUnit(ReportBucket.DAY)).toBe('day');
    expect(dateTruncUnit(ReportBucket.WEEK)).toBe('week');
    expect(dateTruncUnit(ReportBucket.MONTH)).toBe('month');
  });
});
