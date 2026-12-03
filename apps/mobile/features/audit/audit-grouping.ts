import { formatDayHeading } from '@/lib/format';

import type { AuditLog } from './types';

/**
 * Groups a feed into Today / Yesterday / older days.
 *
 * ============ WHY THE FEED IS GROUPED AT ALL ============
 * An audit trail is read to answer "what happened, and when". An ungrouped list
 * of forty rows each carrying its own full timestamp makes the reader do the
 * date arithmetic on every line; a section header does it once and lets the
 * rows show only a clock.
 *
 * The boundaries are the DEVICE's, not the server's. "Today" starts at local
 * midnight, because somebody at a counter in India asking what happened today
 * means since they opened this morning — a UTC boundary would file the first
 * five and a half hours of their day under yesterday. The API stays UTC and the
 * conversion happens here, which is the same split `movement-range.ts` makes.
 * =======================================================
 */

export interface AuditSection {
  /** "Today", "Yesterday", or a date like "24 Aug 2026". */
  title: string;
  /** Stable across renders — used as a list key. */
  key: string;
  logs: AuditLog[];
}

const DAY_MS = 24 * 60 * 60 * 1_000;

function startOfLocalDay(date: Date): number {
  const midnight = new Date(date);
  midnight.setHours(0, 0, 0, 0);
  return midnight.getTime();
}

function headingFor(timestamp: number, now: Date): { title: string; key: string } {
  const dayStart = startOfLocalDay(new Date(timestamp));
  const todayStart = startOfLocalDay(now);

  // The WORDS come from the shared layer, so "Today" here and "Today" on any
  // future grouped feed are decided in one place. The KEY stays the day's
  // timestamp — a list key has to be stable and locale-independent, which a
  // translated heading is not.
  return {
    title: formatDayHeading(new Date(timestamp).toISOString(), now),
    key:
      dayStart === todayStart
        ? 'today'
        : dayStart === todayStart - DAY_MS
          ? 'yesterday'
          : String(dayStart),
  };
}

/**
 * Sections, in the order the logs arrived.
 *
 * The server already sorts newest first with a deterministic tiebreaker, so
 * this preserves that order rather than re-sorting: a second sort here could
 * disagree with the one the pagination is built on, and the symptom would be
 * rows appearing to move between pages.
 *
 * A row whose timestamp will not parse is kept, in its arrival position, under
 * whatever heading it lands in. Dropping it would be the one thing an audit
 * feed must never do — hide an event because its metadata was awkward.
 *
 * `now` is injectable so the boundaries are testable without freezing a clock.
 */
export function groupAuditLogs(logs: readonly AuditLog[], now: Date = new Date()): AuditSection[] {
  const sections: AuditSection[] = [];
  let current: AuditSection | null = null;

  for (const log of logs) {
    const parsed = Date.parse(log.createdAt);
    const timestamp = Number.isNaN(parsed) ? now.getTime() : parsed;
    const heading = headingFor(timestamp, now);

    if (current === null || current.key !== heading.key) {
      current = { title: heading.title, key: heading.key, logs: [] };
      sections.push(current);
    }

    current.logs.push(log);
  }

  return sections;
}
