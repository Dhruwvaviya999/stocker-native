/**
 * The one place a date or a time becomes text.
 *
 * ==================== WHY THIS MODULE EXISTS ====================
 * Before it, nine modules formatted timestamps independently — purchasing,
 * sales, inventory movements, notifications, audit, audit grouping, reports,
 * the activity list and the stale-data notice. `formatDate` and `formatDateTime`
 * were byte-identical copies in `purchase-status.ts` and `sale-status.ts`, and
 * the rest each picked their own `Intl` options.
 *
 * The result was that the same instant read differently depending on which
 * screen you were standing on: "28 Aug 2026" on an order, "Aug 28" on an
 * activity row, "28 Aug, 14:32" on a receipt. None of them was wrong; together
 * they made the app feel assembled rather than designed.
 *
 * ==================== THE RULES ====================
 * 1. THE DEVICE DECIDES. Every function passes `undefined` as the locale, so a
 *    phone set to en-GB gets 28 Aug and one set to en-US gets Aug 28. The API
 *    speaks UTC ISO-8601 and the conversion happens here, at the edge.
 *
 * 2. RELATIVE FOR RECENT, ABSOLUTE FOR THE RECORD. "2h ago" is what somebody
 *    wants on a feed they are scanning. It is NOT what belongs on a purchase
 *    order or a receipt — those are read against paperwork, and "3 days ago" is
 *    not what is printed on the document.
 *
 * 3. AN UNPARSEABLE VALUE RETURNS ITSELF, never "Invalid Date". A row with an
 *    odd timestamp is still a real record, and blanking it would hide the event
 *    rather than the defect.
 * ===================================================
 */

const DAY_MS = 24 * 60 * 60 * 1_000;

function parse(iso: string): Date | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Local midnight for the day an instant falls on, as a timestamp. */
function startOfLocalDay(date: Date): number {
  const midnight = new Date(date);
  midnight.setHours(0, 0, 0, 0);
  return midnight.getTime();
}

/**
 * "28 Aug 2026". For documents — orders, receipts, expected dates.
 *
 * The year is included deliberately: these are read months later against
 * paperwork, and a bare "28 Aug" on a document is ambiguous the moment a year
 * turns over.
 */
export function formatDate(iso: string | undefined): string {
  if (iso === undefined || iso === '') return '';

  const date = parse(iso);
  if (date === null) return iso;

  return date.toLocaleDateString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

/** "28 Aug, 14:32". For records where the hour is part of the fact. */
export function formatDateTime(iso: string): string {
  const date = parse(iso);
  if (date === null) return iso;

  return date.toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** "14:32". For a row whose date is already carried by a section heading. */
export function formatTime(iso: string): string {
  const date = parse(iso);
  if (date === null) return iso;

  return date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

/** "28 Aug". Compact, for a list row with its own column for the time. */
export function formatShortDate(iso: string): string {
  const date = parse(iso);
  if (date === null) return iso;

  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/**
 * "Today", "Yesterday", or "28 Aug 2026" — a heading for a group of rows.
 *
 * The boundaries are the DEVICE's, not UTC. Somebody at a counter in India
 * asking what happened today means since they opened this morning; a UTC
 * boundary would file the first five and a half hours of their day under
 * yesterday.
 *
 * `now` is injectable so this is testable without freezing a clock.
 */
export function formatDayHeading(iso: string, now: Date = new Date()): string {
  const date = parse(iso);
  if (date === null) return iso;

  const todayStart = startOfLocalDay(now);
  const dayStart = startOfLocalDay(date);

  if (dayStart === todayStart) return 'Today';
  if (dayStart === todayStart - DAY_MS) return 'Yesterday';

  return date.toLocaleDateString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

/**
 * "now", "5m", "3h", "2d", then an absolute date.
 *
 * For feeds somebody is SCANNING, where the question is "how fresh is this"
 * rather than "when exactly". A week is where a relative figure stops being
 * useful — nobody counts in days past that — so it hands over to a real date.
 *
 * Clamped at zero: a device clock a few seconds behind the server should read
 * "now", not "in 3 seconds".
 */
export function formatRelativeTime(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return '';

  const seconds = Math.max(0, Math.round((now - then) / 1_000));
  if (seconds < 60) return 'now';

  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${String(minutes)}m`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${String(hours)}h`;

  const days = Math.floor(hours / 24);
  if (days < 7) return `${String(days)}d`;

  return formatShortDate(iso);
}

/**
 * "Updated at 14:32" — how fresh the thing on screen is.
 *
 * A time rather than "2 minutes ago", because this line sits next to data a
 * person is deciding from, and a clock reading is something they can compare
 * against their own watch without doing arithmetic.
 */
export function formatUpdatedAt(at: Date | number): string {
  const date = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(date.getTime())) return '';

  return `Updated at ${date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
}
