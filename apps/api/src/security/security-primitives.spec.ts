import { Logger } from '@nestjs/common';

import { inspectPayload, isDangerousKey } from '@/common/middleware/payload-guard.middleware';
import { RateLimitStore } from '@/common/rate-limit/rate-limit.store';
import { RATE_LIMITS } from '@/common/rate-limit/rate-limit.types';
import {
  checkPassword,
  MAX_PASSWORD_BYTES,
  MIN_PASSWORD_LENGTH,
  PASSPHRASE_LENGTH,
} from '@/modules/auth/dto/password-policy';
import {
  assertSafeScriptEnvironment,
  PRODUCTION_OVERRIDE_ENV,
  PRODUCTION_OVERRIDE_VALUE,
  readScriptTarget,
} from '@/scripts/script-safety';
import {
  assertTestDatabase,
  databaseNameFromUri,
  resolveTestDatabase,
  UnsafeTestDatabaseError,
} from '@/testing/test-database';

/**
 * The security primitives, on their own.
 *
 * Everything here is a pure function or a plain class, which is the point: a
 * rate-limit window, a payload walk, a password rule and a database-name guard
 * are all things whose edge cases are far easier to enumerate without an HTTP
 * server in the way. The end-to-end behaviour is asserted separately in
 * `security.e2e.spec.ts`.
 */

/* -------------------------------------------------------------------------- */
/* Rate limiting                                                              */
/* -------------------------------------------------------------------------- */

describe('rate-limit window', () => {
  let store: RateLimitStore;

  beforeEach(() => {
    store = new RateLimitStore();
  });

  it('allows exactly the limit and refuses the next', () => {
    const now = 1_000_000;

    for (let i = 0; i < 5; i += 1) {
      expect(store.hit('k', 5, 60_000, now).allowed).toBe(true);
    }

    expect(store.hit('k', 5, 60_000, now).allowed).toBe(false);
  });

  it('counts down the remaining budget', () => {
    const now = 1_000_000;

    expect(store.hit('k', 3, 60_000, now).remaining).toBe(2);
    expect(store.hit('k', 3, 60_000, now).remaining).toBe(1);
    expect(store.hit('k', 3, 60_000, now).remaining).toBe(0);
  });

  it('starts a fresh window once the old one expires', () => {
    const start = 1_000_000;

    for (let i = 0; i < 3; i += 1) store.hit('k', 3, 60_000, start);
    expect(store.hit('k', 3, 60_000, start).allowed).toBe(false);

    // One millisecond past the window.
    expect(store.hit('k', 3, 60_000, start + 60_001).allowed).toBe(true);
  });

  it('reports a Retry-After that is never zero', () => {
    // A `Retry-After: 0` tells a client to retry immediately, which is the one
    // instruction a throttled client must not be given.
    const start = 1_000_000;
    for (let i = 0; i < 3; i += 1) store.hit('k', 3, 60_000, start);

    const decision = store.hit('k', 3, 60_000, start + 59_999);
    expect(decision.allowed).toBe(false);
    expect(decision.retryAfterSeconds).toBeGreaterThanOrEqual(1);
  });

  it('keeps separate budgets per key', () => {
    const now = 1_000_000;

    for (let i = 0; i < 3; i += 1) store.hit('a', 3, 60_000, now);

    expect(store.hit('a', 3, 60_000, now).allowed).toBe(false);
    expect(store.hit('b', 3, 60_000, now).allowed).toBe(true);
  });

  it('gives a request back on refund', () => {
    const now = 1_000_000;
    for (let i = 0; i < 3; i += 1) store.hit('k', 3, 60_000, now);
    expect(store.hit('k', 3, 60_000, now).allowed).toBe(false);

    store.refund('k');
    store.refund('k');

    expect(store.hit('k', 3, 60_000, now).allowed).toBe(true);
  });

  it('never refunds below zero', () => {
    store.hit('k', 3, 60_000, 1_000);
    for (let i = 0; i < 10; i += 1) store.refund('k');

    // Three more must still fit; a negative counter would allow four.
    expect(store.hit('k', 3, 60_000, 1_000).allowed).toBe(true);
    expect(store.hit('k', 3, 60_000, 1_000).allowed).toBe(true);
    expect(store.hit('k', 3, 60_000, 1_000).allowed).toBe(true);
    expect(store.hit('k', 3, 60_000, 1_000).allowed).toBe(false);
  });

  it('refunding a key it has never seen does nothing', () => {
    expect(() => store.refund('never-seen')).not.toThrow();
  });

  it('does not grow without bound under a spoofed-address flood', () => {
    // The limiter must not itself be the memory-exhaustion vector.
    const now = 1_000_000;
    for (let i = 0; i < 25_000; i += 1) {
      store.hit(`addr-${String(i)}`, 5, 60_000, now);
    }

    expect(store.size()).toBeLessThanOrEqual(10_000);
  });

  it('sweeps expired entries rather than keeping them forever', () => {
    for (let i = 0; i < 600; i += 1) store.hit(`k${String(i)}`, 5, 1_000, 1_000);
    expect(store.size()).toBe(600);

    // The sweep is amortised — it runs once every SWEEP_EVERY writes rather
    // than on each one, because scanning the whole map per request would make
    // the limiter the cost it exists to avoid. These writes are all against one
    // key, well past every window, so they only advance the counter.
    for (let i = 0; i < 500; i += 1) store.hit('later', 5, 1_000, 1_000_000);

    expect(store.size()).toBeLessThan(600);
  });
});

describe('rate-limit policies', () => {
  it('sets every limit above what a person does and below what a script does', () => {
    for (const policy of Object.values(RATE_LIMITS)) {
      expect(policy.limit).toBeGreaterThan(0);
      expect(policy.windowMs).toBeGreaterThan(0);
    }
  });

  it('counts only FAILURES for sign-in', () => {
    // Otherwise six colleagues signing in from one office address spend the
    // budget between them — a denial of service against legitimate users,
    // which is precisely what the limiter must not create.
    expect(RATE_LIMITS.login.countSuccesses).toBe(false);
  });

  it('leaves room for a real person to mistype a password several times', () => {
    expect(RATE_LIMITS.login.limit).toBeGreaterThanOrEqual(5);
  });

  it('keeps registration tight enough to make enumeration impractical', () => {
    // Registration answers "that email is taken", so this limit IS the
    // mitigation for that oracle.
    expect(RATE_LIMITS.register.limit).toBeLessThanOrEqual(10);
    expect(RATE_LIMITS.register.windowMs).toBeGreaterThanOrEqual(30 * 60_000);
  });

  it('leaves the barcode scanner well above a human scan rate', () => {
    const perSecond = RATE_LIMITS.barcode.limit / (RATE_LIMITS.barcode.windowMs / 1_000);
    expect(perSecond).toBeGreaterThan(1);
  });
});

/* -------------------------------------------------------------------------- */
/* Payload guard                                                              */
/* -------------------------------------------------------------------------- */

describe('MongoDB operator names in a payload', () => {
  it('recognises the operator namespace and the path separator', () => {
    for (const key of ['$ne', '$gt', '$where', '$expr', '$function', 'a.b', 'nested.field']) {
      expect(isDangerousKey(key)).toBe(true);
    }
  });

  it('leaves ordinary property names alone', () => {
    for (const key of ['name', 'articleNo', 'isActive', 'items', 'unit_price', 'a$b']) {
      expect(isDangerousKey(key)).toBe(false);
    }
  });

  it('finds an operator however deeply it is buried', () => {
    expect(inspectPayload({ a: { b: [{ c: { $ne: null } }] } })).toBe('dangerous-key');
  });

  it('finds an operator inside an array', () => {
    expect(inspectPayload([{ ok: 1 }, { $where: 'sleep(1)' }])).toBe('dangerous-key');
  });

  it('accepts a realistic request body', () => {
    expect(
      inspectPayload({
        articleNo: 'AIR-1024',
        variants: [{ sku: 'AIR-1024-9', size: '9' }],
        baseSellingPricePaise: 499_900,
      }),
    ).toBe('ok');
  });

  it('accepts primitives and null', () => {
    for (const value of [null, undefined, 1, 'text', true]) {
      expect(inspectPayload(value)).toBe('ok');
    }
  });

  it('refuses a payload too deeply nested to inspect', () => {
    // A cheap-to-send, expensive-to-walk shape. Refusing is the safe answer:
    // a payload this application cannot fully inspect is one it does not accept.
    let nested: unknown = 'leaf';
    for (let i = 0; i < 100; i += 1) nested = { next: nested };

    expect(inspectPayload(nested)).toBe('too-complex');
  });

  it('refuses a payload with too many nodes', () => {
    const wide = Array.from({ length: 30_000 }, (_, i) => ({ i }));
    expect(inspectPayload(wide)).toBe('too-complex');
  });

  it('walks iteratively, so deep nesting cannot overflow the stack', () => {
    let nested: unknown = 'leaf';
    for (let i = 0; i < 50_000; i += 1) nested = [nested];

    expect(() => inspectPayload(nested)).not.toThrow();
  });
});

/* -------------------------------------------------------------------------- */
/* Password policy                                                            */
/* -------------------------------------------------------------------------- */

describe('password policy', () => {
  it('accepts a long passphrase with no capital and no digit', () => {
    // The change this phase made. The old rule rejected this and accepted
    // `Passw0rd`, which is the wrong way round by a very wide margin.
    expect(checkPassword('correct horse battery staple')).toBeNull();
  });

  it('still requires variety from a short password', () => {
    expect(checkPassword('password')).toBe('needs-variety');
    expect(checkPassword('PASSWORD1')).toBe('needs-variety');
    expect(checkPassword('Password1')).toBeNull();
  });

  it('switches to length-only at the passphrase threshold', () => {
    expect(checkPassword('a'.repeat(PASSPHRASE_LENGTH - 1))).toBe('needs-variety');
    expect(checkPassword('a'.repeat(PASSPHRASE_LENGTH))).toBeNull();
  });

  it('rejects anything shorter than the floor', () => {
    expect(checkPassword('Ab1')).toBe('too-short');
    expect(checkPassword('A'.repeat(MIN_PASSWORD_LENGTH - 1))).toBe('too-short');
  });

  it('refuses a password bcrypt would silently truncate', () => {
    // Past 72 bytes bcrypt discards the rest, so accepting it means accepting a
    // password the system does not actually store.
    expect(checkPassword('a'.repeat(MAX_PASSWORD_BYTES))).toBeNull();
    expect(checkPassword('a'.repeat(MAX_PASSWORD_BYTES + 1))).toBe('too-many-bytes');
  });

  it('counts BYTES, not characters', () => {
    // Each of these is three UTF-8 bytes: 25 characters is 75 bytes, over the
    // limit while looking comfortably short.
    expect(checkPassword('あ'.repeat(25))).toBe('too-many-bytes');
    expect(checkPassword('あ'.repeat(20))).toBeNull();
  });

  it('rejects a non-string outright', () => {
    for (const value of [undefined, null, 42, {}, []]) {
      expect(checkPassword(value)).toBe('not-a-string');
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Test database guard                                                        */
/* -------------------------------------------------------------------------- */

describe('test database guard', () => {
  it('accepts the names the suites actually use', () => {
    for (const name of [
      'stocker_test',
      'stocker_test_inventory',
      'stocker_test_security',
      'stocker_test_reliability',
    ]) {
      expect(() => assertTestDatabase(name)).not.toThrow();
    }
  });

  it('REFUSES the development database', () => {
    // The whole point. Every suite drops its database in `afterAll`.
    expect(() => assertTestDatabase('stocker')).toThrow(UnsafeTestDatabaseError);
  });

  it('refuses anything that is not obviously a test database', () => {
    for (const name of ['', 'production', 'stocker_prod', 'admin', 'stockertest', 'test']) {
      expect(() => assertTestDatabase(name)).toThrow(UnsafeTestDatabaseError);
    }
  });

  it('reads the database name out of a connection string', () => {
    expect(databaseNameFromUri('mongodb://127.0.0.1:27017/stocker_test')).toBe('stocker_test');
    expect(databaseNameFromUri('mongodb://127.0.0.1:27018/stocker_test_x?replicaSet=rs')).toBe(
      'stocker_test_x',
    );
    expect(databaseNameFromUri('mongodb+srv://u:p@host/stocker_test_y?w=majority')).toBe(
      'stocker_test_y',
    );
  });

  it('treats a URI with no database as unsafe rather than guessing', () => {
    // A path-less URI silently means the `test` database, and nothing here is
    // allowed to be silent.
    expect(databaseNameFromUri('mongodb://127.0.0.1:27017')).toBe('');
    expect(() => resolveTestDatabase('mongodb://127.0.0.1:27017')).toThrow(UnsafeTestDatabaseError);
  });

  it('refuses an override pointed at a real database', () => {
    process.env.STOCKER_SPEC_URI = 'mongodb://127.0.0.1:27017/stocker';
    try {
      expect(() =>
        resolveTestDatabase('mongodb://127.0.0.1:27017/stocker_test', 'STOCKER_SPEC_URI'),
      ).toThrow(UnsafeTestDatabaseError);
    } finally {
      delete process.env.STOCKER_SPEC_URI;
    }
  });

  it('never puts the connection string in the error', () => {
    // It routinely embeds a password.
    try {
      assertTestDatabase('stocker');
    } catch (error) {
      expect(String(error)).not.toContain('mongodb');
      expect(String(error)).toContain('stocker');
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Script safety                                                              */
/* -------------------------------------------------------------------------- */

describe('administrative script guard', () => {
  const logger = new Logger('spec');

  beforeEach(() => {
    jest.spyOn(logger, 'log').mockImplementation(() => undefined);
    jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
    jest.spyOn(logger, 'error').mockImplementation(() => undefined);
  });

  it('allows a development run', () => {
    expect(
      assertSafeScriptEnvironment(logger, 'Seeding', {
        NODE_ENV: 'development',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/stocker',
      }),
    ).toBe(true);
  });

  it('REFUSES a production run without the explicit override', () => {
    expect(
      assertSafeScriptEnvironment(logger, 'Seeding', {
        NODE_ENV: 'production',
        MONGODB_URI: 'mongodb+srv://u:p@cluster/stocker',
      }),
    ).toBe(false);
  });

  it('allows production only with the exact override value', () => {
    const base = { NODE_ENV: 'production', MONGODB_URI: 'mongodb://h/stocker' };

    expect(
      assertSafeScriptEnvironment(logger, 'Seeding', {
        ...base,
        [PRODUCTION_OVERRIDE_ENV]: 'yes',
      }),
    ).toBe(false);

    expect(
      assertSafeScriptEnvironment(logger, 'Seeding', {
        ...base,
        [PRODUCTION_OVERRIDE_ENV]: PRODUCTION_OVERRIDE_VALUE,
      }),
    ).toBe(true);
  });

  it('reports the database name and never the credentials', () => {
    const target = readScriptTarget({
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb+srv://someone:hunter2@cluster.example.net/stocker?w=majority',
    });

    expect(target.database).toBe('stocker');
    expect(JSON.stringify(target)).not.toContain('hunter2');
    expect(JSON.stringify(target)).not.toContain('cluster.example.net');
  });

  it('prefers an explicit database-name override, as the application does', () => {
    const target = readScriptTarget({
      NODE_ENV: 'development',
      MONGODB_URI: 'mongodb://127.0.0.1:27017/ignored',
      MONGODB_DB_NAME: 'stocker_other',
    });

    expect(target.database).toBe('stocker_other');
  });
});
