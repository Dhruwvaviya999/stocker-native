/**
 * The audit feature's pure logic: grouping, ranges, tone, and what a detail
 * screen is allowed to render.
 *
 * These are the parts a screen test would only cover incidentally, and the
 * parts where being wrong is quiet — a date boundary off by a timezone, or a
 * metadata key rendered that nobody meant to publish.
 */

import {
  auditActorLabel,
  auditActorRoleLabel,
  auditDetailRows,
  auditIcon,
  auditTone,
  formatAuditTime,
  formatAuditTimestamp,
} from './audit-display';
import { groupAuditLogs } from './audit-grouping';
import { countActiveAuditFilters, EMPTY_AUDIT_FILTERS, type AuditLog } from './types';
import { auditRangeStart } from './use-audit';

function log(overrides: Partial<AuditLog> = {}): AuditLog {
  return {
    id: 'a1',
    action: 'SALE_FULFILLED',
    summary: 'Fulfilled sale SO-2026-000143 at SHOP',
    actor: { id: 'u1', name: 'Priya', role: 'MANAGER', type: 'USER' },
    targetType: 'SALE',
    targetId: 's1',
    requestId: 'a1b2c3d4e5f60718',
    metadata: null,
    createdAt: '2026-08-27T07:05:14.379Z',
    ...overrides,
  };
}

/** Local midnight on a given day, as an ISO instant the server would send. */
function localIso(year: number, month: number, day: number, hour = 12): string {
  return new Date(year, month - 1, day, hour, 0, 0, 0).toISOString();
}

describe('groupAuditLogs', () => {
  const now = new Date(2026, 7, 27, 14, 0, 0);

  it('files an event from this morning under Today', () => {
    const sections = groupAuditLogs([log({ createdAt: localIso(2026, 8, 27, 9) })], now);

    expect(sections).toHaveLength(1);
    expect(sections[0]?.title).toBe('Today');
  });

  it('files yesterday under Yesterday', () => {
    const sections = groupAuditLogs([log({ createdAt: localIso(2026, 8, 26, 23) })], now);

    expect(sections[0]?.title).toBe('Yesterday');
  });

  it('files anything older under its own date', () => {
    const sections = groupAuditLogs([log({ createdAt: localIso(2026, 8, 20) })], now);

    expect(sections[0]?.title).not.toBe('Today');
    expect(sections[0]?.title).not.toBe('Yesterday');
    expect(sections[0]?.title).toContain('20');
  });

  it('uses LOCAL midnight, not a rolling 24 hours', () => {
    /*
     * Half past midnight is Today even though it is thirteen and a half hours
     * ago. A rolling window would file it under Yesterday, which is not what
     * somebody at a counter means when they ask what happened today.
     */
    const sections = groupAuditLogs([log({ createdAt: localIso(2026, 8, 27, 0) })], now);

    expect(sections[0]?.title).toBe('Today');
  });

  it('keeps the server order rather than re-sorting', () => {
    /*
     * The server sorts newest first with a deterministic tiebreaker, and
     * pagination is built on that. A second sort here could disagree, and the
     * symptom would be rows appearing to move between pages.
     */
    const sections = groupAuditLogs(
      [
        log({ id: 'later', createdAt: localIso(2026, 8, 27, 11) }),
        log({ id: 'earlier', createdAt: localIso(2026, 8, 27, 9) }),
      ],
      now,
    );

    expect(sections[0]?.logs.map((entry) => entry.id)).toEqual(['later', 'earlier']);
  });

  it('opens a new section only when the day changes', () => {
    const sections = groupAuditLogs(
      [
        log({ id: '1', createdAt: localIso(2026, 8, 27, 11) }),
        log({ id: '2', createdAt: localIso(2026, 8, 27, 9) }),
        log({ id: '3', createdAt: localIso(2026, 8, 26, 18) }),
      ],
      now,
    );

    expect(sections).toHaveLength(2);
    expect(sections[0]?.logs).toHaveLength(2);
    expect(sections[1]?.logs).toHaveLength(1);
  });

  it('keeps an event whose timestamp will not parse', () => {
    // Dropping it would be the one thing an audit feed must never do: hide an
    // event because its metadata was awkward.
    const sections = groupAuditLogs([log({ id: 'odd', createdAt: 'not-a-date' })], now);

    expect(sections.flatMap((section) => section.logs).map((entry) => entry.id)).toEqual(['odd']);
  });

  it('returns nothing for an empty feed', () => {
    expect(groupAuditLogs([], now)).toEqual([]);
  });

  it('gives every section a stable key', () => {
    const sections = groupAuditLogs(
      [log({ id: '1', createdAt: localIso(2026, 8, 27) }), log({ id: '2', createdAt: localIso(2026, 8, 20) })],
      now,
    );

    const keys = sections.map((section) => section.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('auditRangeStart', () => {
  const now = new Date(2026, 7, 27, 14, 30, 0);

  it('sends nothing for "all"', () => {
    expect(auditRangeStart('all', now)).toBeNull();
  });

  it('starts "today" at LOCAL midnight', () => {
    const start = auditRangeStart('today', now);
    const parsed = new Date(start ?? '');

    expect(parsed.getHours()).toBe(0);
    expect(parsed.getMinutes()).toBe(0);
    expect(parsed.getDate()).toBe(27);
  });

  it('sends an instant, so the server compares UTC to UTC', () => {
    // One timezone implementation, at the edge, where the device's own clock is
    // the authority on what local midnight was.
    expect(auditRangeStart('today', now)).toMatch(/T.*Z$/);
  });

  it('counts back seven and thirty days', () => {
    const week = new Date(auditRangeStart('week', now) ?? '');
    const month = new Date(auditRangeStart('month', now) ?? '');

    expect(Math.round((now.getTime() - week.getTime()) / 86_400_000)).toBe(7);
    expect(Math.round((now.getTime() - month.getTime()) / 86_400_000)).toBe(30);
  });
});

describe('countActiveAuditFilters', () => {
  it('ignores search, which has its own visible input', () => {
    expect(countActiveAuditFilters({ ...EMPTY_AUDIT_FILTERS, search: 'nike' })).toBe(0);
  });

  it('counts a range that is not "all"', () => {
    expect(countActiveAuditFilters({ ...EMPTY_AUDIT_FILTERS, range: 'today' })).toBe(1);
  });

  it('counts each narrowing once', () => {
    expect(
      countActiveAuditFilters({
        ...EMPTY_AUDIT_FILTERS,
        action: 'SALE_FULFILLED',
        targetType: 'SALE',
        actorId: 'u1',
        range: 'week',
      }),
    ).toBe(4);
  });
});

describe('auditTone', () => {
  it('marks removals and cancellations as destructive', () => {
    for (const action of ['MEMBER_REMOVED', 'SALE_CANCELLED', 'PRODUCT_DEACTIVATED'] as const) {
      expect(auditTone(action)).toBe('destructive');
    }
  });

  it('marks corrections and reconfigurations as warnings', () => {
    for (const action of [
      'INVENTORY_ADJUSTMENT',
      'MEMBER_ROLE_CHANGED',
      'INVENTORY_REORDER_SETTINGS_UPDATED',
    ] as const) {
      expect(auditTone(action)).toBe('warning');
    }
  });

  it('leaves routine work plain', () => {
    // Deliberately NOT "success". An audit trail is not a list of good news,
    // and a wall of green would bury the rows that matter.
    for (const action of ['PRODUCT_CREATED', 'SALE_CONFIRMED', 'INVENTORY_STOCK_IN'] as const) {
      expect(auditTone(action)).toBe('default');
    }
  });
});

describe('auditIcon', () => {
  it('groups by family rather than by action', () => {
    expect(auditIcon('MEMBER_ADDED')).toBe(auditIcon('MEMBER_REMOVED'));
    expect(auditIcon('INVENTORY_STOCK_IN')).toBe(auditIcon('INVENTORY_ADJUSTMENT'));
    expect(auditIcon('SALE_CREATED')).not.toBe(auditIcon('INVENTORY_STOCK_IN'));
  });
});

describe('auditActorLabel', () => {
  it('names the person', () => {
    expect(auditActorLabel({ id: 'u1', name: 'Priya', role: 'MANAGER', type: 'USER' })).toBe('Priya');
  });

  it('says System for a system event rather than leaving a blank', () => {
    // "Nobody did this, the server did" and "we lost track of who did" are
    // different facts and a blank would make them look the same.
    expect(auditActorLabel({ id: null, name: null, role: null, type: 'SYSTEM' })).toBe('System');
  });

  it('falls back rather than rendering nothing for a user with no name', () => {
    expect(auditActorLabel({ id: 'u1', name: null, role: null, type: 'USER' })).toBe('Unknown');
  });

  it('reports the role held AT THE TIME, or nothing', () => {
    expect(auditActorRoleLabel({ id: 'u1', name: 'X', role: 'STAFF', type: 'USER' })).toBe('STAFF');
    expect(auditActorRoleLabel({ id: 'u1', name: 'X', role: null, type: 'USER' })).toBeNull();
  });
});

describe('time formatting', () => {
  it('renders a clock for a row and a full stamp for a detail', () => {
    const row = formatAuditTime('2026-08-27T07:05:14.379Z');
    const detail = formatAuditTimestamp('2026-08-27T07:05:14.379Z');

    expect(row).toMatch(/\d/);
    expect(detail.length).toBeGreaterThan(row.length);
  });

  it('returns the raw value rather than "Invalid Date"', () => {
    expect(formatAuditTime('not-a-date')).toBe('not-a-date');
    expect(formatAuditTimestamp('not-a-date')).toBe('not-a-date');
  });
});

describe('auditDetailRows', () => {
  it('returns nothing when there is no metadata', () => {
    expect(auditDetailRows(log({ metadata: null }))).toEqual([]);
  });

  it('labels the keys it knows', () => {
    const rows = auditDetailRows(
      log({ metadata: { quantity: 20, location: 'SHOP', sku: 'AIR-1024-9-BLACK' } }),
    );

    expect(rows.map((row) => row.label)).toEqual(
      expect.arrayContaining(['Quantity', 'Location', 'SKU']),
    );
  });

  it('ignores a key it has no label for', () => {
    /*
     * Section 45: only display metadata that was intentionally stored, and do
     * not render arbitrary object trees. An allow-list means a field a later
     * phase adds is invisible here until somebody decides how to present it —
     * including a field nobody meant to put in front of a reader.
     */
    const rows = auditDetailRows(log({ metadata: { quantity: 1, somethingNew: 'surprise' } }));

    expect(rows.map((row) => row.key)).toEqual(['quantity']);
    expect(JSON.stringify(rows)).not.toContain('surprise');
  });

  it('hides raw identifiers, which tell a reader nothing', () => {
    const rows = auditDetailRows(
      log({ metadata: { customerId: '68af1a2b3c4d5e6f70819001', unitCount: 3 } }),
    );

    expect(rows.map((row) => row.key)).toEqual(['unitCount']);
  });

  it('renders a signed delta, because the sign is the meaning', () => {
    expect(auditDetailRows(log({ metadata: { delta: 5 } }))[0]?.value).toBe('+5');
    expect(auditDetailRows(log({ metadata: { delta: -5 } }))[0]?.value).toBe('-5');
    expect(auditDetailRows(log({ metadata: { delta: 0 } }))[0]?.value).toBe('0');
  });

  it('formats money through the shared formatter, not a local conversion', () => {
    /*
     * This used to render `₹12500.00` while every other screen rendered
     * `₹12,500` for the same number — one amount, two spellings, in the one
     * collection whose whole job is to be believed. Off by a factor of a
     * hundred would be worse still, which is why it is converted at all.
     */
    expect(auditDetailRows(log({ metadata: { subtotalPaise: 1_250_000 } }))[0]?.value).toBe(
      '₹12,500',
    );
    expect(auditDetailRows(log({ metadata: { subtotalPaise: 19_950 } }))[0]?.value).toBe('₹199.50');
  });

  it('renders a boolean as On or Off', () => {
    // "Alerts: Off" is what somebody asking who silenced the low-stock warnings
    // needs to read.
    expect(auditDetailRows(log({ metadata: { alertsEnabled: false } }))[0]?.value).toBe('Off');
    expect(auditDetailRows(log({ metadata: { alertsEnabled: true } }))[0]?.value).toBe('On');
  });

  it('joins a list of changed field names', () => {
    expect(
      auditDetailRows(log({ metadata: { changed: ['baseSellingPricePaise', 'description'] } }))[0]
        ?.value,
    ).toBe('baseSellingPricePaise, description');
  });

  it('refuses to render a nested object', () => {
    const rows = auditDetailRows(
      log({ metadata: { quantity: 1, before: { articleName: 'Nike' } } }),
    );

    expect(rows.map((row) => row.key)).toEqual(['quantity']);
  });

  it('orders rows the same way every time, whatever the payload order', () => {
    const a = auditDetailRows(log({ metadata: { location: 'SHOP', quantity: 2 } }));
    const b = auditDetailRows(log({ metadata: { quantity: 2, location: 'SHOP' } }));

    expect(a.map((row) => row.key)).toEqual(b.map((row) => row.key));
  });

  it('shows a role change as two labelled rows', () => {
    const rows = auditDetailRows(
      log({
        action: 'MEMBER_ROLE_CHANGED',
        metadata: { previousRole: 'STAFF', newRole: 'MANAGER', userId: 'u9' },
      }),
    );

    expect(rows).toEqual([
      { key: 'previousRole', label: 'Previous role', value: 'STAFF' },
      { key: 'newRole', label: 'New role', value: 'MANAGER' },
    ]);
  });
});
