/**
 * The guard that stops a test suite dropping a real database.
 *
 * ============================ WHY THIS EXISTS ============================
 * Every e2e suite in this repository calls `connection.dropDatabase()` in
 * `afterAll`. Four of them resolve their connection string from an environment
 * variable — `INVENTORY_TEST_MONGODB_URI` and friends — so the database that
 * gets dropped is whatever that variable happens to name.
 *
 * Point one of those at the development or production cluster, by a typo or by
 * copying a URI out of a `.env`, and running the test suite destroys the real
 * data. There was no check of any kind: the suite would connect, seed, assert,
 * and then delete everything.
 *
 * Every suite now resolves its target through this file, which refuses any
 * database whose name does not look like a test database — before connecting,
 * and again before dropping.
 * =========================================================================
 *
 * EXCLUDED FROM THE BUILD. `tsconfig.build.json` emits only what the running
 * application needs; this file is imported by specs alone and never ships.
 */

/**
 * What a test database is allowed to be called.
 *
 * `stocker_test`, or `stocker_test_` plus a suffix. Deliberately narrow: the
 * development database is `stocker`, which does not match, and neither does
 * anything an operator would plausibly name a production database.
 */
export const TEST_DATABASE_PATTERN = /^stocker_test(_[a-z0-9_]+)?$/;

export class UnsafeTestDatabaseError extends Error {
  constructor(dbName: string) {
    super(
      [
        `Refusing to run against the database "${dbName}".`,
        '',
        'Test suites drop their database when they finish, so they will only run',
        `against a name matching ${String(TEST_DATABASE_PATTERN)} — for example`,
        '"stocker_test_inventory".',
        '',
        'If you set a *_TEST_MONGODB_URI override, check the database name in it.',
        // The URI is NOT printed: it routinely embeds a password.
      ].join('\n'),
    );
    this.name = 'UnsafeTestDatabaseError';
  }
}

/**
 * Reads the database name out of a MongoDB connection string.
 *
 * Returns `''` when there is none, which is itself unsafe — a URI with no path
 * segment silently means the `test` database, and the whole point here is that
 * nothing is silent.
 */
export function databaseNameFromUri(uri: string): string {
  // `mongodb+srv://` is not a URL scheme `new URL` handles specially, but it
  // parses well enough for the pathname, which is all that is needed.
  try {
    const parsed = new URL(uri);
    return decodeURIComponent(parsed.pathname.replace(/^\//, '')).split('?')[0] ?? '';
  } catch {
    return '';
  }
}

/** Throws unless `dbName` is a recognisable test database. */
export function assertTestDatabase(dbName: string): void {
  if (!TEST_DATABASE_PATTERN.test(dbName)) {
    throw new UnsafeTestDatabaseError(dbName === '' ? '<unnamed>' : dbName);
  }
}

export interface TestDatabaseTarget {
  readonly uri: string;
  readonly dbName: string;
}

/**
 * Resolves a suite's connection target and proves it is safe.
 *
 * @param defaultUri  the suite's own default, used when the override is unset.
 * @param overrideEnv name of the environment variable a developer may point
 *                    somewhere else — the thing this guard exists to police.
 */
export function resolveTestDatabase(defaultUri: string, overrideEnv?: string): TestDatabaseTarget {
  const override = overrideEnv === undefined ? undefined : process.env[overrideEnv];
  const uri = override !== undefined && override.trim() !== '' ? override.trim() : defaultUri;
  const dbName = databaseNameFromUri(uri);

  assertTestDatabase(dbName);

  return { uri, dbName };
}

interface DroppableConnection {
  readonly name?: string | undefined;
  dropDatabase: () => Promise<unknown>;
}

/**
 * Drops the database a suite was using, after checking AGAIN that it is a test
 * database.
 *
 * The second check is not redundant. `resolveTestDatabase` runs at module load,
 * before anything connects; this runs against the name the driver actually
 * ended up on, which is what would differ if a URI were rewritten, a `dbName`
 * option disagreed with the path, or a suite were copied and half-edited.
 * Deleting data is the one operation worth checking twice.
 */
export async function dropTestDatabase(connection: DroppableConnection): Promise<void> {
  const name = connection.name ?? '';
  assertTestDatabase(name);
  await connection.dropDatabase();
}
