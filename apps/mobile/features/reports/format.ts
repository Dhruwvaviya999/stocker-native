/**
 * Turning report numbers into things that fit on a phone and read honestly.
 *
 * The full-precision formatters live in `features/catalog/money.ts` and are
 * still the right answer nearly everywhere. These exist for the one place they
 * are not: a KPI card, where "₹8,45,000" either overflows or shrinks to a size
 * nobody reads across a counter.
 */

import { formatCount, formatPaise } from '@/lib/format';

import type { Comparison } from './types';

const PAISE_PER_RUPEE = 100;
const THOUSAND = 1_000;
const LAKH = 100_000;
const CRORE = 10_000_000;

/**
 * Money, abbreviated on the Indian scale: `₹84.5K`, `₹12.4L`, `₹3.1Cr`.
 *
 * Lakhs and crores rather than millions, because that is the scale the people
 * using this app count in — a shop owner in Mumbai reads ₹12.4L instantly and
 * has to convert ₹1.24M.
 *
 * SMALL AMOUNTS ARE NOT ABBREVIATED. Under a thousand rupees, the exact figure
 * fits and is more useful: `₹840` says something `₹0.8K` does not.
 */
export function formatCompactPaise(paise: number): string {
  const negative = paise < 0;
  const rupees = Math.abs(paise) / PAISE_PER_RUPEE;
  const sign = negative ? '-' : '';

  if (rupees < THOUSAND) return formatPaise(paise);

  const [value, suffix] =
    rupees >= CRORE
      ? [rupees / CRORE, 'Cr']
      : rupees >= LAKH
        ? [rupees / LAKH, 'L']
        : [rupees / THOUSAND, 'K'];

  // One decimal, and only when it says something: ₹5K reads better than ₹5.0K.
  const rounded = Math.round(value * 10) / 10;
  const text = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);

  return `${sign}₹${text}${suffix}`;
}

/*
 * Re-exported, not reimplemented. Sixty-five call sites across the reports
 * screens use this name, and the grouping it applies is the same grouping every
 * quantity in the app uses — so it lives in the shared layer with them.
 */
export { formatCount };

/** `+12` / `-3` / `0`, for a signed unit change. */
export function formatSigned(value: number): string {
  return value > 0 ? `+${formatCount(value)}` : formatCount(value);
}

export type ChangeTone = 'success' | 'destructive' | 'muted';

export interface ChangeLabel {
  /** What to render. Never a number when there is nothing to compare against. */
  text: string;
  tone: ChangeTone;
  /** `null` when there is no direction to point in. */
  direction: 'up' | 'down' | null;
}

/**
 * A period-over-period change, or an honest statement that there isn't one.
 *
 * `changePercent` IS NULL WHEN THE PREVIOUS PERIOD WAS ZERO, and this is where
 * that null has to be respected rather than papered over. The tempting options
 * are all lies: `∞%` is not a number anybody can act on, `+100%` is invented,
 * and `0%` claims nothing changed when in fact trading began. A first week has
 * nothing to be up from, and saying so in words is the only honest rendering.
 *
 * DIRECTION IS NOT MORALITY. This returns "up" and "down", and the caller
 * decides what that means: more sales is good and more returns is not, and a
 * shared helper that painted every increase green would be wrong half the time.
 * `invertTone` is how a caller says which way round it is.
 */
export function formatChange(comparison: Comparison, invertTone = false): ChangeLabel {
  const { changePercent } = comparison;

  if (changePercent === null) {
    return { text: 'No previous-period baseline', tone: 'muted', direction: null };
  }

  if (changePercent === 0) {
    return { text: 'No change', tone: 'muted', direction: null };
  }

  const up = changePercent > 0;
  const good = invertTone ? !up : up;

  return {
    text: `${up ? '+' : ''}${changePercent.toFixed(1)}%`,
    tone: good ? 'success' : 'destructive',
    direction: up ? 'up' : 'down',
  };
}

/**
 * A bucket start, labelled for a chart axis.
 *
 * The bucket decides the format, because the useful part changes with it: an
 * hourly chart needs the hour and nothing else, a daily chart needs the date,
 * and a monthly chart needs the month. Repeating the year on every daily tick
 * would fill the axis with the one thing that is not varying.
 */
export function formatBucketLabel(iso: string, bucket: 'HOUR' | 'DAY' | 'WEEK' | 'MONTH'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  switch (bucket) {
    case 'HOUR':
      return date.toLocaleTimeString(undefined, { hour: 'numeric' });
    case 'DAY':
    case 'WEEK':
      return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    case 'MONTH':
      return date.toLocaleDateString(undefined, { month: 'short' });
  }
}

/** The full bucket, for a tooltip where there is room to be unambiguous. */
export function formatBucketFull(iso: string, bucket: 'HOUR' | 'DAY' | 'WEEK' | 'MONTH'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';

  if (bucket === 'HOUR') {
    return date.toLocaleString(undefined, {
      day: 'numeric',
      month: 'short',
      hour: 'numeric',
    });
  }

  if (bucket === 'MONTH') {
    return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  }

  const label = date.toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  // A weekly bucket is a range, and labelling it with its first day alone reads
  // as a single day's trading.
  return bucket === 'WEEK' ? `Week of ${label}` : label;
}

/** A server timestamp as "just now", "4 minutes ago", "14:32". */
export function formatFreshness(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';

  const seconds = Math.round((now.getTime() - at.getTime()) / 1000);

  if (seconds < 45) return 'Updated just now';
  if (seconds < 90) return 'Updated a minute ago';
  if (seconds < 3600) return `Updated ${String(Math.round(seconds / 60))} minutes ago`;

  return `Updated at ${at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
}
