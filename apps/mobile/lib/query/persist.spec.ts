/**
 * The persisted query cache (sections 24-28, 82 and 83).
 *
 * Company isolation is the security-relevant part of this file and is tested
 * from both ends: what gets written, and what a DIFFERENT company is allowed to
 * read back.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { QueryClient, type Query } from '@tanstack/react-query';

import { catalogKeys, inventoryKeys, reportKeys, salesKeys, scannerKeys } from './keys';
import {
  clearPersistedCaches,
  PERSIST_VERSION,
  persistenceLimits,
  restorePersistedCache,
  shouldPersistQuery,
  startCachePersistence,
  writePersistedCache,
} from './persist';

const COMPANY_A = 'company-a';
const COMPANY_B = 'company-b';

function client(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
}

/** Seeds a successful query without going near the network. */
function seed(queryClient: QueryClient, key: readonly unknown[], data: unknown): void {
  queryClient.setQueryData(key, data);
}

function queryFor(queryClient: QueryClient, key: readonly unknown[]): Query {
  const found = queryClient.getQueryCache().find({ queryKey: key });
  if (found === undefined) throw new Error('query not seeded');
  return found as Query;
}

async function storedKeys(): Promise<string[]> {
  const keys = await AsyncStorage.getAllKeys();
  return [...keys];
}

/* -------------------------------------------------------------------------- */
/* What is eligible                                                           */
/* -------------------------------------------------------------------------- */

describe('shouldPersistQuery', () => {
  it('keeps the catalog, so a cold start offline still shows products', () => {
    const qc = client();
    const key = catalogKeys.productList(COMPANY_A, { status: 'ACTIVE' });
    seed(qc, key, { items: [], meta: {} });

    expect(shouldPersistQuery(queryFor(qc, key), COMPANY_A)).toBe(true);
  });

  it('refuses anything belonging to a different company', () => {
    // THE ONE THAT MATTERS. Two checks guard this — the storage key and this
    // predicate — because a leak here is a tenancy incident, not a bug.
    const qc = client();
    const key = catalogKeys.productList(COMPANY_B, {});
    seed(qc, key, { items: [], meta: {} });

    expect(shouldPersistQuery(queryFor(qc, key), COMPANY_A)).toBe(false);
  });

  it('refuses stock availability, which must never come from disk', () => {
    // This is the figure a stock operation form calls "available". Restoring it
    // is how somebody confidently ships stock that is not there.
    const qc = client();
    const key = inventoryKeys.positions(COMPANY_A, 'var-1');
    seed(qc, key, []);

    expect(shouldPersistQuery(queryFor(qc, key), COMPANY_A)).toBe(false);
  });

  it('refuses the movement feed, which grows without end', () => {
    const qc = client();
    const key = inventoryKeys.movementList(COMPANY_A, {});
    seed(qc, key, { items: [], meta: {} });

    expect(shouldPersistQuery(queryFor(qc, key), COMPANY_A)).toBe(false);
  });

  it('refuses search results, so keystrokes do not become permanent data', () => {
    // "nike", "nike a", "nike air" are three entries a user produces in two
    // seconds and never asks for again.
    const qc = client();
    const key = catalogKeys.productList(COMPANY_A, { search: 'nike air' });
    seed(qc, key, { items: [], meta: {} });

    expect(shouldPersistQuery(queryFor(qc, key), COMPANY_A)).toBe(false);
  });

  it('keeps an unfiltered list even though its key carries an empty search', () => {
    const qc = client();
    const key = catalogKeys.productList(COMPANY_A, { search: '' });
    seed(qc, key, { items: [], meta: {} });

    expect(shouldPersistQuery(queryFor(qc, key), COMPANY_A)).toBe(true);
  });

  it('refuses reports and barcode lookups', () => {
    const qc = client();
    const report = reportKeys.view(COMPANY_A, 'sales-summary', 'x');
    const scan = scannerKeys.barcode(COMPANY_A, '8901234567890');
    seed(qc, report, {});
    seed(qc, scan, {});

    expect(shouldPersistQuery(queryFor(qc, report), COMPANY_A)).toBe(false);
    expect(shouldPersistQuery(queryFor(qc, scan), COMPANY_A)).toBe(false);
  });

  it('refuses anything under a root nobody opted in', () => {
    // The allow-list is closed on purpose: a new feature has to think about
    // this rather than silently start writing itself to disk.
    const qc = client();
    const key = ['auth', COMPANY_A, 'me'] as const;
    seed(qc, key, { token: 'nope' });

    expect(shouldPersistQuery(queryFor(qc, key), COMPANY_A)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* Round trip                                                                 */
/* -------------------------------------------------------------------------- */

describe('writing and restoring', () => {
  it('restores what it wrote, for the same company', async () => {
    const source = client();
    const key = catalogKeys.productList(COMPANY_A, {});
    seed(source, key, { items: [{ id: 'p1' }], meta: { total: 1 } });

    await writePersistedCache(source, COMPANY_A);

    const target = client();
    const restored = await restorePersistedCache(target, COMPANY_A);

    expect(restored).toBe(true);
    expect(target.getQueryData(key)).toEqual({ items: [{ id: 'p1' }], meta: { total: 1 } });
  });

  it('gives company B nothing of company A, even from the same device', async () => {
    const source = client();
    seed(source, catalogKeys.productList(COMPANY_A, {}), { items: [{ id: 'secret' }] });
    await writePersistedCache(source, COMPANY_A);

    const target = client();
    const restored = await restorePersistedCache(target, COMPANY_B);

    expect(restored).toBe(false);
    expect(target.getQueryCache().getAll()).toHaveLength(0);
  });

  it('drops a record written by an older version rather than migrating it', async () => {
    // The cache is a copy of something the server still has: re-fetching costs
    // one request, while a migration bug renders wrong data confidently.
    const source = client();
    seed(source, catalogKeys.productList(COMPANY_A, {}), { items: [] });
    await writePersistedCache(source, COMPANY_A);

    const [key] = await storedKeys();
    const raw = JSON.parse(String(await AsyncStorage.getItem(String(key)))) as {
      version: number;
    };
    raw.version = PERSIST_VERSION + 1;
    await AsyncStorage.setItem(String(key), JSON.stringify(raw));

    const target = client();
    expect(await restorePersistedCache(target, COMPANY_A)).toBe(false);
    expect(await AsyncStorage.getItem(String(key))).toBeNull();
  });

  it('survives a corrupt record instead of crashing the app', async () => {
    const source = client();
    seed(source, catalogKeys.productList(COMPANY_A, {}), { items: [] });
    await writePersistedCache(source, COMPANY_A);

    const [key] = await storedKeys();
    await AsyncStorage.setItem(String(key), '{ this is not json');

    const target = client();
    expect(await restorePersistedCache(target, COMPANY_A)).toBe(false);
  });

  it('expires stock lists sooner than the catalog', async () => {
    // Section 52. One 24-hour ceiling for everything let a day-old stock
    // QUANTITY come back looking like a saved-but-usable figure. A product name
    // that old is fine; a quantity is not.
    const source = client();
    seed(source, catalogKeys.productList(COMPANY_A, {}), { items: [{ id: 'p1' }] });
    seed(source, inventoryKeys.list(COMPANY_A, {}), { items: [{ id: 'i1' }] });
    await writePersistedCache(source, COMPANY_A);

    const [key] = await storedKeys();
    const raw = JSON.parse(String(await AsyncStorage.getItem(String(key)))) as { savedAt: number };
    // Two hours old: past the inventory budget, well inside the catalog one.
    raw.savedAt = Date.now() - 2 * 60 * 60 * 1_000;
    await AsyncStorage.setItem(String(key), JSON.stringify(raw));

    const target = client();
    expect(await restorePersistedCache(target, COMPANY_A)).toBe(true);

    expect(target.getQueryData(catalogKeys.productList(COMPANY_A, {}))).toBeDefined();
    expect(target.getQueryData(inventoryKeys.list(COMPANY_A, {}))).toBeUndefined();
  });

  it('gives every persisted root a budget no longer than the record ceiling', () => {
    for (const budget of Object.values(persistenceLimits.MAX_AGE_BY_ROOT)) {
      expect(budget).toBeGreaterThan(0);
      expect(budget).toBeLessThanOrEqual(persistenceLimits.MAX_AGE_MS);
    }
  });

  it('drops a record that is older than the maximum age', async () => {
    const source = client();
    seed(source, catalogKeys.productList(COMPANY_A, {}), { items: [] });
    await writePersistedCache(source, COMPANY_A);

    const [key] = await storedKeys();
    const raw = JSON.parse(String(await AsyncStorage.getItem(String(key)))) as {
      savedAt: number;
    };
    raw.savedAt = Date.now() - persistenceLimits.MAX_AGE_MS - 1;
    await AsyncStorage.setItem(String(key), JSON.stringify(raw));

    expect(await restorePersistedCache(client(), COMPANY_A)).toBe(false);
  });

  it('returns false, quietly, when nothing has ever been written', async () => {
    expect(await restorePersistedCache(client(), COMPANY_A)).toBe(false);
  });

  it('never writes a mutation, so nothing can be replayed from disk', async () => {
    const source = client();
    seed(source, catalogKeys.productList(COMPANY_A, {}), { items: [] });
    await writePersistedCache(source, COMPANY_A);

    const [key] = await storedKeys();
    const raw = JSON.parse(String(await AsyncStorage.getItem(String(key)))) as {
      state: { mutations: unknown[] };
    };

    expect(raw.state.mutations).toEqual([]);
  });

  it('stays under the size ceiling by dropping the stalest entries', async () => {
    const source = client();

    // Each row is comfortably over 20KB, so twenty-five of them cannot fit in
    // the half-megabyte budget and the oldest have to go.
    const bulky = { items: Array.from({ length: 400 }, (_, i) => ({ id: `p${String(i)}`, note: 'x'.repeat(60) })) };
    for (let i = 0; i < 25; i += 1) {
      seed(source, catalogKeys.productList(COMPANY_A, { page: i }), bulky);
    }

    await writePersistedCache(source, COMPANY_A);

    const [key] = await storedKeys();
    const stored = String(await AsyncStorage.getItem(String(key)));
    expect(stored.length).toBeLessThanOrEqual(persistenceLimits.MAX_BYTES);

    const raw = JSON.parse(stored) as { state: { queries: unknown[] } };
    expect(raw.state.queries.length).toBeGreaterThan(0);
    expect(raw.state.queries.length).toBeLessThan(25);
  });
});

/* -------------------------------------------------------------------------- */
/* Lifetime                                                                   */
/* -------------------------------------------------------------------------- */

describe('lifetime', () => {
  it('clears every company on sign-out', async () => {
    // Not "the current company's": the next person to use this device may be a
    // different user with a different membership list.
    const a = client();
    seed(a, catalogKeys.productList(COMPANY_A, {}), { items: [] });
    await writePersistedCache(a, COMPANY_A);

    const b = client();
    seed(b, salesKeys.customerList(COMPANY_B, {}), { items: [] });
    await writePersistedCache(b, COMPANY_B);

    expect(await storedKeys()).toHaveLength(2);

    await clearPersistedCaches();

    expect(await storedKeys()).toHaveLength(0);
  });

  it('flushes on stop, so the last few seconds of work are not lost', async () => {
    const qc = client();
    const stop = startCachePersistence(qc, COMPANY_A);

    seed(qc, catalogKeys.productList(COMPANY_A, {}), { items: [{ id: 'p1' }] });
    // Stops before the throttle window elapses; the flush is what saves it.
    stop();
    await Promise.resolve();
    await Promise.resolve();

    const target = client();
    await restorePersistedCache(target, COMPANY_A);
    expect(target.getQueryData(catalogKeys.productList(COMPANY_A, {}))).toEqual({
      items: [{ id: 'p1' }],
    });
  });

  it('stops writing once it has been stopped', async () => {
    const qc = client();
    const stop = startCachePersistence(qc, COMPANY_A);
    stop();
    await Promise.resolve();

    await clearPersistedCaches();
    seed(qc, catalogKeys.productList(COMPANY_A, {}), { items: [{ id: 'late' }] });
    await new Promise((resolve) => setTimeout(resolve, persistenceLimits.WRITE_THROTTLE_MS + 50));

    expect(await storedKeys()).toHaveLength(0);
  });
});
