/**
 * The shared presentation layer.
 *
 * Nine modules used to format timestamps independently and four built "N units"
 * by hand. These tests exist to keep that from happening again: they assert the
 * BEHAVIOUR each caller depends on, so the next person who needs a date on
 * screen finds a function that already does what they want.
 */

import {
  formatCount,
  formatDate,
  formatDateTime,
  formatDayHeading,
  formatPaise,
  formatProgress,
  formatQuantity,
  formatRelativeTime,
  formatShortDate,
  formatTime,
  formatUpdatedAt,
  inputToPaise,
  paiseToInput,
  plural,
} from './index';

/** A local instant, the way the device experiences one. */
function localIso(year: number, month: number, day: number, hour = 12, minute = 0): string {
  return new Date(year, month - 1, day, hour, minute, 0, 0).toISOString();
}

describe('dates and times', () => {
  it('renders a document date with its year', () => {
    // Orders and receipts are read months later against paperwork, where a
    // bare "28 Aug" stops being unambiguous the moment a year turns over.
    const text = formatDate(localIso(2026, 8, 28));

    expect(text).toContain('2026');
    expect(text).toContain('28');
  });

  it('treats an absent date as empty rather than as an error', () => {
    // A purchase order with no expected date is ordinary, not broken.
    expect(formatDate(undefined)).toBe('');
    expect(formatDate('')).toBe('');
  });

  it('keeps the hour when the hour is part of the fact', () => {
    const text = formatDateTime(localIso(2026, 8, 28, 14, 32));

    expect(text).toMatch(/\d{1,2}[:.]\d{2}/);
    expect(text).toContain('28');
  });

  it('renders a bare clock for a row under a dated heading', () => {
    const text = formatTime(localIso(2026, 8, 28, 14, 32));

    expect(text).toMatch(/\d{1,2}[:.]\d{2}/);
    // No date: the section heading above the row already carries it.
    expect(text).not.toContain('2026');
  });

  it('renders a compact date with no year', () => {
    expect(formatShortDate(localIso(2026, 8, 28))).not.toContain('2026');
  });

  it('returns the raw value rather than "Invalid Date"', () => {
    /*
     * A row with an odd timestamp is still a real record. Every one of these
     * hands the value back untouched, so the row renders and the defect is
     * visible instead of the row disappearing.
     */
    for (const format of [formatDate, formatDateTime, formatTime, formatShortDate]) {
      expect(format('not-a-date')).toBe('not-a-date');
    }
    expect(formatDayHeading('not-a-date')).toBe('not-a-date');
    expect(formatRelativeTime('not-a-date')).toBe('');
  });
});

describe('formatDayHeading', () => {
  const now = new Date(2026, 7, 28, 14, 0, 0);

  it('says Today and Yesterday', () => {
    expect(formatDayHeading(localIso(2026, 8, 28, 9), now)).toBe('Today');
    expect(formatDayHeading(localIso(2026, 8, 27, 23), now)).toBe('Yesterday');
  });

  it('uses LOCAL midnight rather than a rolling day', () => {
    /*
     * Half past midnight is Today even though it is thirteen and a half hours
     * ago. Somebody at a counter asking what happened today means since they
     * opened this morning — a UTC boundary would file the first five and a half
     * hours of an Indian working day under yesterday.
     */
    expect(formatDayHeading(localIso(2026, 8, 28, 0, 30), now)).toBe('Today');
    expect(formatDayHeading(localIso(2026, 8, 27, 23, 59), now)).toBe('Yesterday');
  });

  it('falls back to a full date further back', () => {
    const text = formatDayHeading(localIso(2026, 8, 20), now);

    expect(text).not.toBe('Today');
    expect(text).not.toBe('Yesterday');
    expect(text).toContain('2026');
  });
});

describe('formatRelativeTime', () => {
  const now = Date.parse('2026-08-28T12:00:00.000Z');

  it('counts up through the units a person thinks in', () => {
    expect(formatRelativeTime('2026-08-28T11:59:30.000Z', now)).toBe('now');
    expect(formatRelativeTime('2026-08-28T11:30:00.000Z', now)).toBe('30m');
    expect(formatRelativeTime('2026-08-28T09:00:00.000Z', now)).toBe('3h');
    expect(formatRelativeTime('2026-08-26T12:00:00.000Z', now)).toBe('2d');
  });

  it('hands over to a real date after a week', () => {
    // Nobody counts in days past that, so "9d" says less than "19 Aug".
    const text = formatRelativeTime('2026-08-19T12:00:00.000Z', now);

    expect(text).not.toMatch(/^\d+d$/);
    expect(text).toContain('19');
  });

  it('reads a clock a little ahead of the server as "now"', () => {
    // Clamped at zero: a device three seconds fast must not say "in 3 seconds".
    expect(formatRelativeTime('2026-08-28T12:00:03.000Z', now)).toBe('now');
  });
});

describe('formatUpdatedAt', () => {
  it('gives a clock reading, not an elapsed time', () => {
    // It sits next to data somebody is deciding from, and a clock is something
    // they can compare against their own watch without doing arithmetic.
    const text = formatUpdatedAt(new Date(2026, 7, 28, 14, 32));

    expect(text).toContain('Updated at');
    expect(text).toMatch(/\d{1,2}[:.]\d{2}/);
  });
});

describe('quantities', () => {
  it('agrees the noun with the count', () => {
    // "1 units" was reachable in four places before this existed.
    expect(formatQuantity(1)).toBe('1 unit');
    expect(formatQuantity(0)).toBe('0 units');
    expect(formatQuantity(2)).toBe('2 units');
  });

  it('takes an irregular plural rather than guessing', () => {
    // English has no rule an "add an s" heuristic can follow.
    expect(plural(1, 'box', 'boxes')).toBe('box');
    expect(plural(3, 'box', 'boxes')).toBe('boxes');
    expect(plural(3, 'sale')).toBe('sales');
  });

  it('groups on the Indian scale, like every other number here', () => {
    expect(formatCount(124_000)).toBe('1,24,000');
    expect(formatQuantity(1_240, 'sale')).toBe('1,240 sales');
  });

  it('rounds a fractional count rather than printing decimals', () => {
    expect(formatCount(12.4)).toBe('12');
  });

  it('agrees a progress noun with the TOTAL', () => {
    // "1 of 10 units" is right; the noun belongs to the ten.
    expect(formatProgress(1, 10)).toBe('1 of 10 units');
    expect(formatProgress(0, 1)).toBe('0 of 1 unit');
  });
});

describe('money', () => {
  it('drops the decimals on whole rupees and keeps both otherwise', () => {
    expect(formatPaise(499_900)).toBe('₹4,999');
    expect(formatPaise(19_950)).toBe('₹199.50');
  });

  it('groups on the Indian scale', () => {
    expect(formatPaise(100_000_000)).toBe('₹10,00,000');
  });

  it('round-trips through an input field without drift', () => {
    /*
     * `19.99 * 100` is 1998.9999999999998 in IEEE-754. The parser splits the
     * string instead, so a price a person typed comes back as the paise they
     * meant.
     */
    for (const paise of [0, 1, 50, 1_999, 19_990, 499_900]) {
      expect(inputToPaise(paiseToInput(paise))).toBe(paise);
    }
  });

  it('is the ONE money formatter, reachable from one import', () => {
    // The audit detail screen used to render `₹12500.00` for a number every
    // other screen rendered as `₹12,500`.
    expect(formatPaise(1_250_000)).toBe('₹12,500');
  });
});
