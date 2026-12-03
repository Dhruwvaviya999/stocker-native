/**
 * The period a report is asked for, computed on the device.
 *
 * THE DEVICE OWNS THE CALENDAR. "Today" is a question about where the person
 * holding the phone is standing, and the server has no way to know that. So the
 * app resolves a preset against the device's own clock and timezone, and sends
 * the server two absolute UTC instants — which mean exactly one thing wherever
 * they are read.
 *
 * The server can resolve presets too, and does, for callers with no date
 * arithmetic of their own. The app does not use that path: it knows something
 * the server does not.
 *
 * HALF-OPEN, `[from, to)`, matching the API. `from` is included, `to` is
 * excluded, so consecutive periods tile the timeline exactly and no instant
 * falls into both or neither.
 *
 * @see apps/api/docs/reports.md
 */

const MS_PER_DAY = 86_400_000;

export const RANGE_PRESETS = [
  'TODAY',
  'YESTERDAY',
  'LAST_7_DAYS',
  'LAST_30_DAYS',
  'THIS_MONTH',
  'LAST_MONTH',
  'CUSTOM',
] as const;

export type RangePreset = (typeof RANGE_PRESETS)[number];

/**
 * The presets offered as chips, in the order they appear.
 *
 * Typed to EXCLUDE `CUSTOM`, which is not a chip — it opens a sheet, and it
 * cannot be resolved without two dates. The exclusion is in the type so a chip
 * list cannot accidentally be handed to `resolvePreset`.
 */
export const PRESET_CHIPS: readonly Exclude<RangePreset, 'CUSTOM'>[] = [
  'TODAY',
  'YESTERDAY',
  'LAST_7_DAYS',
  'LAST_30_DAYS',
  'THIS_MONTH',
  'LAST_MONTH',
];

export const PRESET_LABEL: Readonly<Record<RangePreset, string>> = {
  TODAY: 'Today',
  YESTERDAY: 'Yesterday',
  LAST_7_DAYS: '7 days',
  LAST_30_DAYS: '30 days',
  THIS_MONTH: 'This month',
  LAST_MONTH: 'Last month',
  CUSTOM: 'Custom',
};

export interface ReportRange {
  preset: RangePreset;
  /** Inclusive. */
  from: Date;
  /** EXCLUSIVE. */
  to: Date;
}

/**
 * Minutes to ADD to UTC for the device's local time. IST is `+330`.
 *
 * NEGATED FROM `getTimezoneOffset()`, which returns the minutes to add to LOCAL
 * time to get UTC — `-330` for IST, the opposite sign. The API's contract is
 * stated in the direction people actually say it ("IST is UTC+5:30"), so the
 * conversion happens here, once.
 */
export function deviceOffsetMinutes(now: Date = new Date()): number {
  // `0 -` rather than unary minus: at UTC that gives 0, not -0.
  return 0 - now.getTimezoneOffset();
}

/** Local midnight at the start of the day `offsetDays` from the given date. */
function startOfDay(reference: Date, offsetDays = 0): Date {
  const date = new Date(reference);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() + offsetDays);
  return date;
}

/** Local midnight at the start of the month `offsetMonths` from the given date. */
function startOfMonth(reference: Date, offsetMonths = 0): Date {
  const date = new Date(reference);
  date.setHours(0, 0, 0, 0);
  date.setDate(1);
  date.setMonth(date.getMonth() + offsetMonths);
  return date;
}

/**
 * Turns a preset into two instants, using the DEVICE's calendar.
 *
 * `Date.prototype.setHours(0,0,0,0)` works in local time, which is exactly what
 * is wanted: it lands on the operator's midnight, and the resulting `Date` is
 * still an absolute instant that serialises to the right UTC string.
 *
 * Every preset ends at the exclusive end of its calendar period rather than at
 * `now`, matching the server. It costs nothing — no record has a future
 * timestamp — and it keeps `TODAY` and `YESTERDAY` the same shape.
 */
export function resolvePreset(preset: Exclude<RangePreset, 'CUSTOM'>, now = new Date()): ReportRange {
  switch (preset) {
    case 'TODAY':
      return { preset, from: startOfDay(now), to: startOfDay(now, 1) };

    case 'YESTERDAY':
      return { preset, from: startOfDay(now, -1), to: startOfDay(now) };

    // Inclusive of today: seven calendar days ending with this one, which is
    // what somebody means when they tap it at lunchtime.
    case 'LAST_7_DAYS':
      return { preset, from: startOfDay(now, -6), to: startOfDay(now, 1) };

    case 'LAST_30_DAYS':
      return { preset, from: startOfDay(now, -29), to: startOfDay(now, 1) };

    case 'THIS_MONTH':
      return { preset, from: startOfMonth(now), to: startOfMonth(now, 1) };

    case 'LAST_MONTH':
      return { preset, from: startOfMonth(now, -1), to: startOfMonth(now) };
  }
}

/** A custom range, normalised so it is always a whole number of local days. */
export function customRange(fromDay: Date, toDay: Date): ReportRange {
  const from = startOfDay(fromDay);
  // The day the user picked is INCLUDED, so the exclusive bound is the midnight
  // after it. Somebody choosing "1st to 3rd" means three days, not two.
  const to = startOfDay(toDay, 1);

  return from.getTime() < to.getTime()
    ? { preset: 'CUSTOM', from, to }
    : { preset: 'CUSTOM', from: startOfDay(toDay), to: startOfDay(fromDay, 1) };
}

/** The default a report opens on. A month is enough to show a shape. */
export function defaultRange(now = new Date()): ReportRange {
  return resolvePreset('LAST_30_DAYS', now);
}

/**
 * How the selected period reads under the picker.
 *
 * The EXCLUSIVE end is rendered as the last INCLUDED day, because "1 Aug – 31
 * Aug" is what a person means and "1 Aug – 1 Sep" is what the wire says. The
 * off-by-one is real and belongs here rather than in somebody's head.
 */
export function describeRange(range: ReportRange): string {
  if (range.preset !== 'CUSTOM') return PRESET_LABEL[range.preset];

  const lastDay = new Date(range.to.getTime() - MS_PER_DAY);
  const sameYear = lastDay.getFullYear() === range.from.getFullYear();

  const short = (date: Date, withYear: boolean): string =>
    date.toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      ...(withYear ? { year: 'numeric' } : {}),
    });

  return range.from.toDateString() === lastDay.toDateString()
    ? short(range.from, true)
    : `${short(range.from, !sameYear)} – ${short(lastDay, true)}`;
}

/** Query parameters for any report endpoint. The single place the wire shape is built. */
export function rangeParams(range: ReportRange): Record<string, string> {
  return {
    from: range.from.toISOString(),
    to: range.to.toISOString(),
    tzOffsetMinutes: String(deviceOffsetMinutes(range.from)),
  };
}

/**
 * A stable key for the cache, from the range alone.
 *
 * Built from the two instants rather than from the preset, because two presets
 * can resolve to the same period and should share a cache entry — and because a
 * preset resolved yesterday means something different today.
 */
export function rangeKey(range: ReportRange): string {
  return `${range.from.toISOString()}_${range.to.toISOString()}`;
}
