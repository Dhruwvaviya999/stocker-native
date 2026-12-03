/**
 * The small pieces the reliability work is built out of (sections 44, 48, 50,
 * 51, 58 and 76).
 *
 * Everything here is testable without React, which is the point: a debounce, a
 * listener registry, a redactor and a closure cache are the four things most
 * likely to leak, and none of them should need a rendered screen to prove it.
 */

import {
  appStateSubscriberCount,
  getAppStateStatus,
  isAppStateListenerOpen,
  subscribeToAppState,
} from './app-state';
import { createLogger, minLogLevel, redact } from './logger';
import { randomToken } from './random';

/* -------------------------------------------------------------------------- */
/* AppState                                                                   */
/* -------------------------------------------------------------------------- */

describe('the single AppState subscription', () => {
  it('fans three subscribers out from one open listener', () => {
    expect(isAppStateListenerOpen()).toBe(false);

    const first = subscribeToAppState(() => undefined);
    const second = subscribeToAppState(() => undefined);
    const third = subscribeToAppState(() => undefined);

    expect(isAppStateListenerOpen()).toBe(true);
    expect(appStateSubscriberCount()).toBe(3);

    // Two of the three going away leaves the listener open for the last one.
    first();
    second();
    expect(isAppStateListenerOpen()).toBe(true);

    third();
    expect(isAppStateListenerOpen()).toBe(false);
  });

  it('closes the native listener when the last subscriber leaves', () => {
    const release = subscribeToAppState(() => undefined);
    expect(isAppStateListenerOpen()).toBe(true);

    release();

    expect(isAppStateListenerOpen()).toBe(false);
    expect(appStateSubscriberCount()).toBe(0);
  });

  it('survives being released twice, which StrictMode does on every mount', () => {
    const release = subscribeToAppState(() => undefined);
    const other = subscribeToAppState(() => undefined);

    release();
    release();

    // The second release must not have removed somebody else's subscription.
    expect(appStateSubscriberCount()).toBe(1);
    other();
  });

  it('releases every subscriber independently', () => {
    const bad = subscribeToAppState(() => {
      throw new Error('boom');
    });
    const good = subscribeToAppState(() => undefined);

    expect(appStateSubscriberCount()).toBe(2);
    bad();
    expect(appStateSubscriberCount()).toBe(1);
    good();
    expect(appStateSubscriberCount()).toBe(0);
  });

  it('reports a status even before the OS has said anything', () => {
    expect(typeof getAppStateStatus()).toBe('string');
  });
});

/* -------------------------------------------------------------------------- */
/* Logging                                                                    */
/* -------------------------------------------------------------------------- */

describe('log redaction', () => {
  it('never prints anything that looks like a credential', () => {
    const redacted = redact({
      accessToken: 'super-secret',
      refresh_token: 'also-secret',
      Authorization: 'Bearer abc',
      password: 'hunter2',
      MONGODB_URI: 'mongodb://user:pw@host/db',
      idempotencyKey: 'stock-out-abc',
      safe: 'visible',
    }) as Record<string, unknown>;

    expect(redacted.accessToken).toBe('[redacted]');
    expect(redacted.refresh_token).toBe('[redacted]');
    expect(redacted.Authorization).toBe('[redacted]');
    expect(redacted.password).toBe('[redacted]');
    expect(redacted.MONGODB_URI).toBe('[redacted]');
    expect(redacted.idempotencyKey).toBe('[redacted]');
    expect(redacted.safe).toBe('visible');
  });

  it('redacts nested secrets too', () => {
    const redacted = redact({ config: { headers: { authorization: 'Bearer abc' } } });

    expect(JSON.stringify(redacted)).not.toContain('Bearer abc');
  });

  it('summarises an Error instead of walking its cause chain', () => {
    // An ApiError carries the originating axios request — refresh token and all
    // — on its `cause`. Printing the object whole is how that reaches a log.
    const cause = { config: { data: { refreshToken: 'leak-me' } } };
    const error = Object.assign(new Error('failed'), { cause });

    const redacted = redact({ error });

    expect(JSON.stringify(redacted)).not.toContain('leak-me');
    expect(String((redacted as { error: unknown }).error)).toContain('failed');
  });

  it('stops at a depth limit rather than following a cycle forever', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;

    expect(() => JSON.stringify(redact(cyclic))).not.toThrow();
  });

  it('prints debug lines in development and would not in a release build', () => {
    // `env.isDev` is true under Jest, so this asserts the development end of the
    // rule; the production end is the one line of `logger.ts` that reads it.
    expect(minLogLevel).toBe('debug');
  });

  it('emits through the console at the level it was asked for', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    createLogger('test').warn('careful', { token: 'nope' });

    expect(warn).toHaveBeenCalledWith('[test] careful', { token: '[redacted]' });
    warn.mockRestore();
  });
});

/* -------------------------------------------------------------------------- */
/* Random                                                                     */
/* -------------------------------------------------------------------------- */

describe('randomToken', () => {
  it('returns exactly the requested length, alphanumeric only', () => {
    for (const length of [8, 16, 22, 40]) {
      const token = randomToken(length);
      expect(token).toHaveLength(length);
      expect(token).toMatch(/^[A-Za-z0-9]+$/);
    }
  });

  it('does not repeat itself across a realistic number of draws', () => {
    const tokens = new Set(Array.from({ length: 1_000 }, () => randomToken(16)));
    expect(tokens.size).toBe(1_000);
  });
});
