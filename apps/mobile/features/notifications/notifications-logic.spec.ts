/**
 * The decisions the notification feature makes without a screen.
 *
 * Pure functions, no rendering, no network. Everything here is something that
 * would be tedious to assert through a component and easy to get wrong: what a
 * push payload is allowed to make the app do, what a badge says when the number
 * gets silly, and how a reorder form reads a blank box.
 */

import {
  attentionSummary,
  parseReorderField,
  validateReorderPair,
} from '@/features/inventory';

import { formatBadgeCount } from './notification-bell';
import { formatRelativeTime } from './notification-row';
import { describeToken } from './push';
import { notificationInventoryId, type Notification } from './types';
import { inventoryIdFromPushData } from './use-push-lifecycle';

function notification(overrides: Partial<Notification> = {}): Notification {
  return {
    id: 'n-1',
    type: 'LOW_STOCK',
    title: 'Low stock: Nike Air Max · 9 / Black',
    body: 'Shop · 8 available · reorder at 10',
    isRead: false,
    referenceType: 'INVENTORY',
    referenceId: '507f1f77bcf86cd799439011',
    createdAt: '2026-08-24T09:00:00.000Z',
    ...overrides,
  };
}

describe('notificationInventoryId', () => {
  it('returns the referenced position', () => {
    expect(notificationInventoryId(notification())).toBe('507f1f77bcf86cd799439011');
  });

  it('returns null when there is no reference', () => {
    expect(
      notificationInventoryId(notification({ referenceType: undefined, referenceId: undefined })),
    ).toBeNull();
  });

  it('returns null for a reference with no id', () => {
    expect(notificationInventoryId(notification({ referenceId: undefined }))).toBeNull();
    expect(notificationInventoryId(notification({ referenceId: '' }))).toBeNull();
  });
});

describe('inventoryIdFromPushData', () => {
  /*
   * THE ONE INPUT THIS APP DOES NOT CONTROL. A push payload arrives from
   * outside, and it is used to navigate. Every case below is a way the app must
   * refuse to act on one, and the refusal is silent — an unrecognised payload
   * opens nothing rather than showing an error about a message the person never
   * asked to receive.
   */
  it('accepts a well-formed inventory reference', () => {
    expect(
      inventoryIdFromPushData({
        referenceType: 'INVENTORY',
        referenceId: '507f1f77bcf86cd799439011',
      }),
    ).toBe('507f1f77bcf86cd799439011');
  });

  it('refuses an id that is not an object id', () => {
    for (const id of [
      '../../admin',
      'not-hex-at-all-not-hex-24',
      '507f1f77bcf86cd7994390', // 22 characters
      '507f1f77bcf86cd799439011x',
      '',
    ]) {
      expect(
        inventoryIdFromPushData({ referenceType: 'INVENTORY', referenceId: id }),
      ).toBeNull();
    }
  });

  it('refuses a reference type it has no screen for', () => {
    expect(
      inventoryIdFromPushData({
        referenceType: 'SOMETHING_ELSE',
        referenceId: '507f1f77bcf86cd799439011',
      }),
    ).toBeNull();
  });

  it('refuses anything that is not an object', () => {
    for (const value of [null, undefined, 'a string', 42, []]) {
      expect(inventoryIdFromPushData(value)).toBeNull();
    }
  });

  it('refuses a non-string id, however plausible', () => {
    expect(
      inventoryIdFromPushData({ referenceType: 'INVENTORY', referenceId: 1234 }),
    ).toBeNull();
  });
});

describe('formatBadgeCount', () => {
  it('shows the number while it is a number a person reads', () => {
    expect(formatBadgeCount(1)).toBe('1');
    expect(formatBadgeCount(42)).toBe('42');
    expect(formatBadgeCount(99)).toBe('99');
  });

  it('caps past a hundred, where the exact figure changes no decision', () => {
    expect(formatBadgeCount(100)).toBe('99+');
    expect(formatBadgeCount(4321)).toBe('99+');
  });
});

describe('formatRelativeTime', () => {
  const now = Date.parse('2026-08-24T12:00:00.000Z');

  it('says "now" inside the first minute', () => {
    expect(formatRelativeTime('2026-08-24T11:59:30.000Z', now)).toBe('now');
  });

  it('counts minutes, then hours, then days', () => {
    expect(formatRelativeTime('2026-08-24T11:30:00.000Z', now)).toBe('30m');
    expect(formatRelativeTime('2026-08-24T09:00:00.000Z', now)).toBe('3h');
    expect(formatRelativeTime('2026-08-22T12:00:00.000Z', now)).toBe('2d');
  });

  it('switches to a date past a week, where counting days stops helping', () => {
    const result = formatRelativeTime('2026-08-01T12:00:00.000Z', now);
    expect(result).not.toMatch(/^\d+d$/);
    expect(result).not.toBe('');
  });

  it('never counts backwards for a clock that is slightly ahead', () => {
    // Server and device clocks disagree. "in 3 minutes" on a notification that
    // has already arrived reads as a bug.
    expect(formatRelativeTime('2026-08-24T12:03:00.000Z', now)).toBe('now');
  });

  it('returns an empty string rather than "NaN" for an unparseable date', () => {
    expect(formatRelativeTime('not a date', now)).toBe('');
  });
});

describe('describeToken', () => {
  it('keeps only the tail and the length', () => {
    const token = 'ExponentPushToken[abcdefghijklmnop]';
    const described = describeToken(token);

    // The whole point: a log line that helps correlate and cannot be replayed.
    expect(described).not.toContain('abcdefghij');
    expect(described).toContain('mnop]');
    expect(described).toContain(String(token.length));
  });
});

describe('parseReorderField', () => {
  it('reads a whole number', () => {
    expect(parseReorderField('12')).toEqual({ ok: true, value: 12 });
    expect(parseReorderField('  12  ')).toEqual({ ok: true, value: 12 });
  });

  it('reads a blank box as "clear it"', () => {
    // Blank has to mean one of "keep" or "clear", and it means clear —
    // otherwise a threshold could never be removed through the form.
    expect(parseReorderField('')).toEqual({ ok: true, value: null });
    expect(parseReorderField('   ')).toEqual({ ok: true, value: null });
  });

  it('accepts zero, which is a real policy', () => {
    // "Only tell me when it is actually empty" — different from no policy at
    // all, and the difference is visible on the detail screen.
    expect(parseReorderField('0')).toEqual({ ok: true, value: 0 });
  });

  it('refuses anything that is not a whole non-negative number', () => {
    for (const raw of ['-1', '2.5', '1e3', 'ten', '12a', '+4']) {
      expect(parseReorderField(raw).ok).toBe(false);
    }
  });

  it('refuses a figure beyond what a position can hold', () => {
    expect(parseReorderField('10000001').ok).toBe(false);
    expect(parseReorderField('10000000').ok).toBe(true);
  });
});

describe('validateReorderPair', () => {
  it('accepts a target at or above the point', () => {
    expect(validateReorderPair(10, 10)).toBeNull();
    expect(validateReorderPair(10, 40)).toBeNull();
  });

  it('refuses a target below the point', () => {
    expect(validateReorderPair(20, 10)).not.toBeNull();
  });

  it('has nothing to say when either is unset', () => {
    expect(validateReorderPair(null, 10)).toBeNull();
    expect(validateReorderPair(10, null)).toBeNull();
    expect(validateReorderPair(null, null)).toBeNull();
  });
});

describe('attentionSummary', () => {
  it('puts the urgent number first', () => {
    expect(attentionSummary(3, 2)).toBe('2 out of stock · 3 running low');
  });

  it('says only what is true', () => {
    expect(attentionSummary(3, 0)).toBe('3 running low');
    expect(attentionSummary(0, 2)).toBe('2 out of stock');
    expect(attentionSummary(0, 0)).toBe('');
  });
});
