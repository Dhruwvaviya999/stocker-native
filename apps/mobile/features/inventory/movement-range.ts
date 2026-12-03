/**
 * Date filtering for the movement ledger, as a small set of presets.
 *
 * ============ WHY PRESETS AND NOT A DATE PICKER ============
 * Two calendar pickers is four taps before anybody sees a result, on a screen
 * people open to answer "what happened to this recently?". The questions that
 * actually get asked have three answers — today, this week, this month — and a
 * chip row answers all of them in one tap.
 *
 * The server already accepts arbitrary `from`/`to` bounds and refuses an
 * inverted range, so nothing here forecloses a full picker later. This is the
 * fast path, not the only path.
 * ==========================================================
 */

export const MOVEMENT_RANGES = ['all', 'today', 'week', 'month'] as const;

export type MovementRange = (typeof MOVEMENT_RANGES)[number];

export const MOVEMENT_RANGE_LABEL: Readonly<Record<MovementRange, string>> = {
  all: 'All time',
  today: 'Today',
  week: '7 days',
  month: '30 days',
};

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The `from` bound for a preset, as an ISO-8601 instant, or null for "all".
 *
 * ============ TODAY MEANS THE DEVICE'S TODAY ============
 * `today` starts at local midnight, not at "24 hours ago" and not at UTC
 * midnight. Somebody at a counter in India asking what moved today means since
 * they opened the shop this morning — a UTC boundary would put the first five
 * and a half hours of their day in "yesterday".
 *
 * The bound is then sent as an INSTANT, which the server compares against UTC
 * timestamps. One timezone implementation, at the edge, exactly where the
 * device's own clock is the authority on what "local midnight" was.
 *
 * `now` is injectable so this is testable without freezing the clock.
 */
export function rangeStart(range: MovementRange, now: Date = new Date()): string | null {
  if (range === 'all') return null;

  if (range === 'today') {
    const midnight = new Date(now);
    midnight.setHours(0, 0, 0, 0);
    return midnight.toISOString();
  }

  const days = range === 'week' ? 7 : 30;
  return new Date(now.getTime() - days * DAY_MS).toISOString();
}
