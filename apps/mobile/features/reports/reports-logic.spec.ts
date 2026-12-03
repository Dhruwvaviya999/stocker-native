/**
 * The pure logic of the reports feature: period arithmetic, formatting and the
 * wire schemas.
 *
 * No React and no network. The date maths in particular is worth testing here
 * rather than through a screen — it is where an off-by-one becomes a report
 * about the wrong week, and it is a property of the arithmetic rather than of
 * any component.
 *
 * TIMEZONE-AGNOSTIC BY CONSTRUCTION. These assertions are about STRUCTURE — that
 * a day boundary is local midnight, that consecutive periods abut — rather than
 * about particular UTC strings, so the suite passes wherever it is run.
 */

import { ApiError } from '@/lib/api';

import {
  formatBucketFull,
  formatBucketLabel,
  formatChange,
  formatCompactPaise,
  formatCount,
  formatFreshness,
  formatSigned,
} from './format';
import {
  customRange,
  defaultRange,
  describeRange,
  deviceOffsetMinutes,
  PRESET_CHIPS,
  PRESET_LABEL,
  rangeKey,
  rangeParams,
  RANGE_PRESETS,
  resolvePreset,
} from './period';
import { getReportErrorMessage, isRetryable } from './reports-errors';
import {
  activityEntrySchema,
  dashboardSchema,
  movementSummaryRowSchema,
  salesKpiSchema,
  topProductRowSchema,
} from './types';

const MS_PER_DAY = 86_400_000;

/** True when a `Date` sits at local midnight. */
function isLocalMidnight(date: Date): boolean {
  return (
    date.getHours() === 0 &&
    date.getMinutes() === 0 &&
    date.getSeconds() === 0 &&
    date.getMilliseconds() === 0
  );
}

/** Whole days between two instants, rounded — DST makes a day 23 or 25 hours. */
function daysBetween(from: Date, to: Date): number {
  return Math.round((to.getTime() - from.getTime()) / MS_PER_DAY);
}

describe('resolvePreset', () => {
  // Mid-afternoon, so no preset is near a boundary in any timezone.
  const now = new Date(2026, 7, 25, 14, 32, 17, 500);

  it('starts and ends every preset at LOCAL midnight', () => {
    // The whole reason the app computes the range itself: the boundaries have to
    // be the operator's midnight, not UTC's.
    for (const preset of PRESET_CHIPS) {
      const range = resolvePreset(preset, now);
      expect(isLocalMidnight(range.from)).toBe(true);
      expect(isLocalMidnight(range.to)).toBe(true);
    }
  });

  it('gives TODAY exactly one day, ending tomorrow', () => {
    const range = resolvePreset('TODAY', now);

    expect(range.from.getDate()).toBe(25);
    expect(range.to.getDate()).toBe(26);
    expect(daysBetween(range.from, range.to)).toBe(1);
  });

  it('lets YESTERDAY and TODAY tile exactly', () => {
    // The property the half-open interval exists for: no instant is in both and
    // none is in neither.
    const today = resolvePreset('TODAY', now);
    const yesterday = resolvePreset('YESTERDAY', now);

    expect(yesterday.to.getTime()).toBe(today.from.getTime());
  });

  it('counts LAST_7_DAYS inclusive of today', () => {
    const range = resolvePreset('LAST_7_DAYS', now);

    expect(daysBetween(range.from, range.to)).toBe(7);
    expect(range.from.getDate()).toBe(19);
    expect(range.to.getDate()).toBe(26);
  });

  it('counts LAST_30_DAYS inclusive of today', () => {
    expect(daysBetween(...periodOf('LAST_30_DAYS'))).toBe(30);
  });

  function periodOf(preset: (typeof PRESET_CHIPS)[number]): [Date, Date] {
    const range = resolvePreset(preset, now);
    return [range.from, range.to];
  }

  it('runs THIS_MONTH from the 1st to the 1st of the next', () => {
    const range = resolvePreset('THIS_MONTH', now);

    expect(range.from.getDate()).toBe(1);
    expect(range.from.getMonth()).toBe(7);
    expect(range.to.getDate()).toBe(1);
    expect(range.to.getMonth()).toBe(8);
  });

  it('runs LAST_MONTH over the whole previous month', () => {
    const range = resolvePreset('LAST_MONTH', now);

    expect(range.from.getMonth()).toBe(6);
    expect(range.to.getMonth()).toBe(7);
    expect(range.to.getDate()).toBe(1);
  });

  it('crosses a year boundary without special-casing', () => {
    const january = new Date(2026, 0, 15, 12, 0, 0);
    const range = resolvePreset('LAST_MONTH', january);

    expect(range.from.getFullYear()).toBe(2025);
    expect(range.from.getMonth()).toBe(11);
    expect(range.to.getFullYear()).toBe(2026);
    expect(range.to.getMonth()).toBe(0);
  });

  it('handles the first of a month, where yesterday is in another one', () => {
    const firstOfMarch = new Date(2026, 2, 1, 9, 0, 0);
    const range = resolvePreset('YESTERDAY', firstOfMarch);

    expect(range.from.getMonth()).toBe(1);
    expect(range.from.getDate()).toBe(28);
    expect(range.to.getMonth()).toBe(2);
    expect(range.to.getDate()).toBe(1);
  });

  it('handles a leap February', () => {
    const leapMarch = new Date(2028, 2, 10, 9, 0, 0);
    const range = resolvePreset('LAST_MONTH', leapMarch);

    expect(daysBetween(range.from, range.to)).toBe(29);
  });

  it('carries the preset through onto the range', () => {
    expect(resolvePreset('TODAY', now).preset).toBe('TODAY');
  });

  it('labels every preset', () => {
    for (const preset of RANGE_PRESETS) {
      expect(PRESET_LABEL[preset].length).toBeGreaterThan(0);
    }
  });
});

describe('deviceOffsetMinutes', () => {
  it('is the NEGATION of getTimezoneOffset', () => {
    // The API states the offset in the direction people say it — "IST is
    // UTC+5:30" — and JavaScript reports the opposite. Getting this backwards
    // would shift every bucket by twice the offset.
    const ist = new Date(2026, 7, 25, 12, 0, 0);
    jest.spyOn(ist, 'getTimezoneOffset').mockReturnValue(-330);
    expect(deviceOffsetMinutes(ist)).toBe(330);
  });

  it('is plain 0 at UTC, never -0', () => {
    // CI runs at UTC, where a bare negation gives -0.
    const utc = new Date(2026, 7, 25, 12, 0, 0);
    jest.spyOn(utc, 'getTimezoneOffset').mockReturnValue(0);
    expect(deviceOffsetMinutes(utc)).toBe(0);
  });
});

describe('customRange', () => {
  it('INCLUDES both days the user typed', () => {
    // "1st to 3rd" is three days of trading, so the exclusive bound is the 4th.
    const range = customRange(new Date(2026, 7, 1, 15, 0), new Date(2026, 7, 3, 9, 0));

    expect(range.from.getDate()).toBe(1);
    expect(range.to.getDate()).toBe(4);
    expect(daysBetween(range.from, range.to)).toBe(3);
  });

  it('reports a single day when both dates are the same', () => {
    const day = new Date(2026, 7, 15, 11, 0);
    const range = customRange(day, day);

    expect(daysBetween(range.from, range.to)).toBe(1);
  });

  it('normalises a reversed pair instead of producing an empty range', () => {
    // An empty range is refused by the API, and a user who typed the dates the
    // wrong way round meant the range between them.
    const range = customRange(new Date(2026, 7, 10), new Date(2026, 7, 5));

    expect(range.from.getDate()).toBe(5);
    expect(range.to.getDate()).toBe(11);
    expect(range.to.getTime()).toBeGreaterThan(range.from.getTime());
  });

  it('is always marked CUSTOM', () => {
    expect(customRange(new Date(2026, 7, 1), new Date(2026, 7, 2)).preset).toBe('CUSTOM');
  });
});

describe('describeRange', () => {
  it('names a preset by its label', () => {
    expect(describeRange(resolvePreset('LAST_7_DAYS', new Date(2026, 7, 25)))).toBe('7 days');
  });

  it('renders a custom range as the days INCLUDED, not the exclusive bound', () => {
    // The stored `to` is the 4th; a person reading "1 Aug – 4 Aug" would think
    // it covered four days.
    const text = describeRange(customRange(new Date(2026, 7, 1), new Date(2026, 7, 3)));

    expect(text).toContain('1');
    expect(text).toContain('3');
    expect(text).not.toContain('4 ');
  });

  it('renders a single-day custom range as one date', () => {
    const text = describeRange(customRange(new Date(2026, 7, 15), new Date(2026, 7, 15)));
    expect(text).not.toContain('–');
  });
});

describe('rangeParams and rangeKey', () => {
  const range = resolvePreset('LAST_7_DAYS', new Date(2026, 7, 25, 12, 0));

  it('sends absolute instants and the offset', () => {
    const params = rangeParams(range);

    expect(params['from']).toBe(range.from.toISOString());
    expect(params['to']).toBe(range.to.toISOString());
    expect(Number(params['tzOffsetMinutes'])).toBe(deviceOffsetMinutes(range.from));
  });

  it('keys on the INSTANTS, so two presets resolving alike share an entry', () => {
    const asPreset = resolvePreset('LAST_7_DAYS', new Date(2026, 7, 25, 12, 0));
    const asCustom = customRange(new Date(2026, 7, 19), new Date(2026, 7, 25));

    expect(rangeKey(asCustom)).toBe(rangeKey(asPreset));
  });

  it('keys differently for different periods', () => {
    const seven = resolvePreset('LAST_7_DAYS', new Date(2026, 7, 25, 12, 0));
    const thirty = resolvePreset('LAST_30_DAYS', new Date(2026, 7, 25, 12, 0));

    expect(rangeKey(seven)).not.toBe(rangeKey(thirty));
  });
});

describe('defaultRange', () => {
  it('opens on a month, which is long enough to show a shape', () => {
    const range = defaultRange(new Date(2026, 7, 25, 12, 0));
    expect(range.preset).toBe('LAST_30_DAYS');
  });
});

/* ========================================================================= */
/* Formatting                                                                */
/* ========================================================================= */

describe('formatCompactPaise', () => {
  it('does NOT abbreviate small amounts, where the exact figure fits', () => {
    expect(formatCompactPaise(84000)).toBe('₹840');
    expect(formatCompactPaise(19950)).toBe('₹199.50');
  });

  it('abbreviates on the Indian scale', () => {
    expect(formatCompactPaise(845000_00)).toBe('₹8.5L');
    expect(formatCompactPaise(84500_00)).toBe('₹84.5K');
    expect(formatCompactPaise(31000000_00)).toBe('₹3.1Cr');
  });

  it('drops a meaningless decimal', () => {
    expect(formatCompactPaise(5000_00)).toBe('₹5K');
  });

  it('keeps the sign on a negative amount', () => {
    expect(formatCompactPaise(-84500_00)).toBe('-₹84.5K');
  });

  it('reads zero as zero', () => {
    expect(formatCompactPaise(0)).toBe('₹0');
  });
});

describe('formatCount and formatSigned', () => {
  it('groups on the Indian scale', () => {
    expect(formatCount(1204)).toBe('1,204');
    expect(formatCount(1204000)).toBe('12,04,000');
  });

  it('signs a positive change but not a zero', () => {
    expect(formatSigned(12)).toBe('+12');
    expect(formatSigned(-3)).toBe('-3');
    expect(formatSigned(0)).toBe('0');
  });
});

describe('formatChange', () => {
  it('says there is NO BASELINE rather than inventing a percentage', () => {
    // The alternatives are all lies: ∞% is unusable, +100% is invented, and 0%
    // claims nothing changed when trading in fact began.
    const label = formatChange({ current: 42, previous: 0, changePercent: null });

    expect(label.text).toBe('No previous-period baseline');
    expect(label.tone).toBe('muted');
    expect(label.direction).toBeNull();
  });

  it('reads a flat period as no change, with no arrow', () => {
    const label = formatChange({ current: 10, previous: 10, changePercent: 0 });

    expect(label.text).toBe('No change');
    expect(label.direction).toBeNull();
  });

  it('paints an increase as good by default', () => {
    const label = formatChange({ current: 12, previous: 10, changePercent: 20 });

    expect(label.text).toBe('+20.0%');
    expect(label.tone).toBe('success');
    expect(label.direction).toBe('up');
  });

  it('paints a decrease as bad by default', () => {
    const label = formatChange({ current: 8, previous: 10, changePercent: -20 });

    expect(label.text).toBe('-20.0%');
    expect(label.tone).toBe('destructive');
    expect(label.direction).toBe('down');
  });

  it('INVERTS the tone where a rise is bad, without flipping the arrow', () => {
    // More returns is not good news, but the arrow still points up — direction
    // is a fact and tone is the judgement.
    const label = formatChange({ current: 12, previous: 10, changePercent: 20 }, true);

    expect(label.tone).toBe('destructive');
    expect(label.direction).toBe('up');
  });
});

describe('bucket labels', () => {
  it('labels each bucket with the part that varies', () => {
    const iso = new Date(2026, 7, 25, 14, 0).toISOString();

    expect(formatBucketLabel(iso, 'HOUR')).not.toBe('');
    expect(formatBucketLabel(iso, 'DAY')).toContain('25');
    expect(formatBucketLabel(iso, 'MONTH')).not.toContain('25');
  });

  it('marks a WEEK bucket as a range, not a single day', () => {
    // A weekly bar labelled with its first day alone reads as one day's trading.
    const iso = new Date(2026, 7, 23, 0, 0).toISOString();
    expect(formatBucketFull(iso, 'WEEK')).toContain('Week of');
  });

  it('returns an empty string for an unparseable instant', () => {
    expect(formatBucketLabel('nonsense', 'DAY')).toBe('');
    expect(formatBucketFull('nonsense', 'DAY')).toBe('');
  });
});

describe('formatFreshness', () => {
  const now = new Date(2026, 7, 25, 14, 0, 0);

  it('reads a fresh figure as just now', () => {
    expect(formatFreshness(new Date(now.getTime() - 5_000).toISOString(), now)).toBe(
      'Updated just now',
    );
  });

  it('counts minutes while they are useful', () => {
    expect(formatFreshness(new Date(now.getTime() - 240_000).toISOString(), now)).toBe(
      'Updated 4 minutes ago',
    );
  });

  it('falls back to a clock time once it is hours old', () => {
    expect(formatFreshness(new Date(now.getTime() - 7_200_000).toISOString(), now)).toContain(
      'Updated at',
    );
  });
});

/* ========================================================================= */
/* Wire schemas                                                              */
/* ========================================================================= */

describe('wire schemas', () => {
  const SALES_KPI = {
    fulfilledOrders: 3,
    unitsSold: 10,
    salesSubtotalPaise: 600000,
    averageOrderValuePaise: 200000,
    returnedOrders: 1,
    returnedUnits: 4,
    returnedSubtotalPaise: 100000,
    salesAfterReturnsPaise: 500000,
    walkInOrders: 1,
  };

  it('accepts a NEGATIVE sales-after-returns figure', () => {
    // A period made mostly of returns against earlier sales legitimately goes
    // below zero. Rejecting it would turn a correct answer into a parse error.
    const parsed = salesKpiSchema.parse({ ...SALES_KPI, salesAfterReturnsPaise: -25000 });
    expect(parsed.salesAfterReturnsPaise).toBe(-25000);
  });

  it('rejects a negative gross subtotal, which cannot happen', () => {
    expect(salesKpiSchema.safeParse({ ...SALES_KPI, salesSubtotalPaise: -1 }).success).toBe(false);
  });

  it('accepts a dashboard with sections MISSING, which is a permission answer', () => {
    const parsed = dashboardSchema.parse({
      period: { from: 'a', to: 'b', tzOffsetMinutes: 330 },
      comparedTo: { from: 'c', to: 'd', tzOffsetMinutes: 330 },
      generatedAt: 'e',
      inventory: {
        positions: 4,
        totalUnits: 250,
        byLocation: [{ location: 'SHOP', positions: 2, units: 194, percentage: 77.6 }],
        zeroStockPositions: 0,
        variantsWithStock: 3,
      },
    });

    expect(parsed.sales).toBeUndefined();
    expect(parsed.purchases).toBeUndefined();
    expect(parsed.inventory).toBeDefined();
  });

  it('accepts a signed net on a movement row', () => {
    const parsed = movementSummaryRowSchema.parse({
      type: 'SALE',
      movements: 4,
      units: 10,
      netUnits: -10,
    });

    // Magnitude positive, effect negative. Both are needed and they differ.
    expect(parsed.units).toBe(10);
    expect(parsed.netUnits).toBe(-10);
  });

  it('accepts a product row whose returns exceed its sales', () => {
    const parsed = topProductRowSchema.parse({
      productId: 'p1',
      variantId: null,
      articleNo: 'AIR-1024',
      articleName: 'Nike Air Max',
      unitsSold: 2,
      salesSubtotalPaise: 1000,
      unitsReturned: 5,
      netUnits: -3,
    });

    expect(parsed.netUnits).toBe(-3);
  });

  it('accepts an activity entry with nothing to navigate to', () => {
    const parsed = activityEntrySchema.parse({
      id: 'movement:1',
      type: 'STOCK_ADJUSTED',
      at: '2026-08-25T09:00:00.000Z',
      title: 'Stock adjusted',
      description: 'Nike Air Max — 3 units at Shop',
      referenceType: 'INVENTORY_MOVEMENT',
      referenceId: null,
      performedBy: null,
      units: -3,
    });

    expect(parsed.referenceId).toBeNull();
    expect(parsed.performedBy).toBeNull();
  });

  it('rejects an activity type it has never heard of', () => {
    expect(
      activityEntrySchema.safeParse({
        id: 'x',
        type: 'SOMETHING_NEW',
        at: '2026-08-25T09:00:00.000Z',
        title: 't',
        description: 'd',
        referenceType: 'SALE',
        referenceId: null,
        performedBy: null,
        units: null,
      }).success,
    ).toBe(false);
  });
});

/* ========================================================================= */
/* Errors                                                                    */
/* ========================================================================= */

describe('getReportErrorMessage', () => {
  it("prefers the server's wording for a range refusal, which names the problem", () => {
    expect(
      getReportErrorMessage(
        new ApiError('The end of the range must be after the start.', {
          code: 'REPORT_INVALID_RANGE',
          status: 400,
        }),
      ),
    ).toBe('The end of the range must be after the start.');
  });

  it('says a report is not permitted rather than broken', () => {
    // "Something went wrong" would send somebody looking for a fault that does
    // not exist.
    expect(getReportErrorMessage(new ApiError('x', { code: 'PERMISSION_DENIED' }))).toBe(
      'You do not have access to this report.',
    );
  });

  it('has something to say about every failure', () => {
    for (const code of ['NETWORK_ERROR', 'TIMEOUT', 'INTERNAL_SERVER_ERROR', 'UNKNOWN'] as const) {
      expect(getReportErrorMessage(new ApiError('x', { code })).length).toBeGreaterThan(0);
    }
  });
});

describe('isRetryable', () => {
  it('offers no retry for a refusal that will refuse again', () => {
    expect(isRetryable(new ApiError('x', { code: 'PERMISSION_DENIED' }))).toBe(false);
    expect(isRetryable(new ApiError('x', { code: 'VALIDATION_ERROR' }))).toBe(false);
  });

  it('offers a retry for anything transient', () => {
    expect(isRetryable(new ApiError('x', { code: 'NETWORK_ERROR' }))).toBe(true);
    expect(isRetryable(new ApiError('x', { code: 'TIMEOUT' }))).toBe(true);
  });
});
