/**
 * Selective, company-scoped persistence of the React Query cache.
 *
 * WHY AT ALL: without it, "offline" only works for as long as the process
 * lives. A picker who force-quits the app in a steel-walled stockroom and
 * reopens it comes back to an empty product list, which is the exact moment the
 * app most needed to be useful.
 *
 * WHAT IS NOT DONE HERE, and deliberately:
 *
 *   - No mutations are persisted. Nothing in this file can cause a request to
 *     be replayed later. Stock movements are server-authoritative and are never
 *     queued — see the reliability documentation.
 *   - No credentials. Tokens live in SecureStore and never enter the query
 *     cache in the first place; the allow-list below could not reach them even
 *     if they did.
 *   - No search results, no reports, no barcode lookups, no stock availability.
 *     Each is excluded for its own reason, given at the exclusion.
 *
 * COMPANY ISOLATION is enforced twice, because it is the one failure here that
 * would be a data-protection incident rather than an inconvenience:
 *
 *   1. the storage KEY contains the company id, so company B physically reads a
 *      different record than company A wrote;
 *   2. every entry is re-checked on restore and dropped unless its query key
 *      names the company being restored.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { dehydrate, hydrate, type Query, type QueryClient } from '@tanstack/react-query';

import { createLogger } from '@/lib/logger';

const log = createLogger('query-cache');

/**
 * Bumped whenever the shape of what is stored changes.
 *
 * A version mismatch DISCARDS rather than migrates: the cache is a copy of data
 * the server still has, so re-fetching costs one request, while a migration bug
 * would render wrong data confidently.
 */
export const PERSIST_VERSION = 2;

const KEY_PREFIX = 'stocker.query-cache.';

function storageKey(companyId: string): string {
  return `${KEY_PREFIX}v${String(PERSIST_VERSION)}.${companyId}`;
}

const HOUR_MS = 60 * 60 * 1_000;

/**
 * How old a persisted entry may be and still be restored — PER ROOT.
 *
 * One number for everything was wrong, and the reason is what the data means
 * rather than how big it is. A product's name and price a day old is a slightly
 * out-of-date catalog, which is exactly what a catalog cache is for. A stock
 * QUANTITY a day old, restored into a list a person is reading to decide
 * whether they can sell something, is a different kind of object: it looks
 * current, it is labelled "saved", and it is wrong by a whole day of trading.
 *
 * So the operational roots expire sooner than the reference ones. Nothing here
 * is trusted — every restored entry is refetched as soon as there is a network,
 * and the stale line says how old it is — but the ceiling should match how fast
 * the underlying fact actually moves.
 */
const MAX_AGE_BY_ROOT: Readonly<Record<string, number>> = {
  /**
   * A day. Products, categories and brands change when somebody edits them,
   * which is rarely, and an out-of-date price is visible as a price.
   */
  catalog: 24 * HOUR_MS,
  /**
   * One hour. These rows carry a quantity. Availability is already excluded
   * from persistence entirely (see EXCLUDED_SUBTREES), and this is the second
   * bound: a stock list restored from a device that has been in a drawer since
   * yesterday should not come back at all.
   */
  inventory: 1 * HOUR_MS,
  /**
   * Six hours — one working shift. Sales and purchase orders are commercial
   * documents whose STATUS changes during a day; a stale one is misleading in a
   * way a stale product name is not, but it is not a live number either.
   */
  sales: 6 * HOUR_MS,
  purchasing: 6 * HOUR_MS,
};

/**
 * Applied to the record as a whole, and to any root not named above.
 *
 * The longest of the per-root values: the file is written once for all roots,
 * so this bounds the file, and each entry is then filtered on its own root.
 */
const MAX_AGE_MS = 24 * HOUR_MS;

/**
 * Ceiling on the serialised payload.
 *
 * AsyncStorage on Android is a SQLite table, and a multi-megabyte blob written
 * every few seconds is a real cost on a cheap device. Half a megabyte holds a
 * few hundred product rows comfortably, which is the working set this is for —
 * it is a cache, not a local database.
 */
const MAX_BYTES = 512 * 1_024;

/** How often the cache may be written, at most. */
const WRITE_THROTTLE_MS = 3_000;

/* -------------------------------------------------------------------------- */
/* What is eligible                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Query-key roots whose data survives a restart.
 *
 * Everything absent from this list is excluded by default, which is the safe
 * direction: a new feature has to opt in, having thought about it, rather than
 * silently start writing itself to disk.
 */
const PERSISTED_ROOTS: ReadonlySet<string> = new Set(['catalog', 'inventory', 'sales', 'purchasing']);

/**
 * Sub-trees excluded even under a persisted root, each for its own reason.
 *
 *   inventory/positions   what a stock operation form calls "available". A
 *                         figure restored from disk is how somebody confidently
 *                         ships stock that is not there. It is fetched fresh
 *                         every time on purpose; persisting it would undo that.
 *   inventory/movements   an append-only feed with no natural end. Caching the
 *                         first page of it buys nothing and it grows forever.
 *   reports               already excluded by the root list, and named here so
 *                         nobody adds the root without reading this.
 */
const EXCLUDED_SUBTREES: readonly (readonly [string, string])[] = [
  ['inventory', 'positions'],
  ['inventory', 'movements'],
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * Whether a key belongs to a search.
 *
 * "nike", "nike a", "nike air" are three cache entries a user produces in two
 * seconds and will never ask for again. Persisting them would fill the budget
 * with keystrokes and evict the product list they were searching within.
 */
function isSearchKey(queryKey: readonly unknown[]): boolean {
  return queryKey.some((segment) => {
    if (!isRecord(segment)) return false;
    const search = segment['search'];
    return typeof search === 'string' && search.trim() !== '';
  });
}

/**
 * Whether one entry has outlived its root's budget.
 *
 * Reads the age from the RECORD's `savedAt` rather than the entry's own
 * `dataUpdatedAt`: the record is what was written, and an entry that was
 * already stale when it was written is not made fresher by being saved.
 */
export function isTooOldForRoot(
  queryKey: readonly unknown[],
  savedAt: number,
  now: number,
): boolean {
  const root = queryKey[0];
  const budget = typeof root === 'string' ? (MAX_AGE_BY_ROOT[root] ?? MAX_AGE_MS) : MAX_AGE_MS;
  return now - savedAt > budget;
}

function matchesExcludedSubtree(queryKey: readonly unknown[]): boolean {
  const root = queryKey[0];
  return EXCLUDED_SUBTREES.some(
    ([excludedRoot, segment]) => root === excludedRoot && queryKey.includes(segment),
  );
}

/**
 * The single predicate. Exported because it is the security-relevant part of
 * this file and is tested directly rather than through a round trip.
 */
export function shouldPersistQuery(query: Query, companyId: string): boolean {
  if (query.state.status !== 'success') return false;
  if (query.state.data === undefined) return false;

  const queryKey = query.queryKey;
  const root = queryKey[0];
  if (typeof root !== 'string' || !PERSISTED_ROOTS.has(root)) return false;

  // Every persisted root scopes by company at index 1. An entry that does not
  // is either a bug or a key from another tenant; both are dropped.
  if (queryKey[1] !== companyId) return false;

  if (matchesExcludedSubtree(queryKey)) return false;
  if (isSearchKey(queryKey)) return false;

  return true;
}

/* -------------------------------------------------------------------------- */
/* Persisted shape                                                            */
/* -------------------------------------------------------------------------- */

interface PersistedCache {
  version: number;
  companyId: string;
  savedAt: number;
  /** A `DehydratedState`, kept as `unknown` so a corrupt file cannot be typed. */
  state: unknown;
}

interface DehydratedLike {
  queries: {
    queryKey: readonly unknown[];
    state: { dataUpdatedAt?: number };
  }[];
  mutations: unknown[];
}

function isDehydratedLike(value: unknown): value is DehydratedLike {
  return isRecord(value) && Array.isArray(value['queries']);
}

/**
 * Trims a dehydrated state until it serialises under the byte ceiling.
 *
 * Oldest first, so the entries a user is actively working with are the last to
 * go. Returns the JSON, or `null` if even one entry will not fit — which cannot
 * happen with real data but is not worth crashing over if it ever does.
 */
function serialiseWithinBudget(payload: PersistedCache): string | null {
  const state = payload.state;
  if (!isDehydratedLike(state)) return null;

  // Newest last, so `pop`-ing from the front drops the stalest entry.
  const queries = [...state.queries].sort(
    (a, b) => (a.state.dataUpdatedAt ?? 0) - (b.state.dataUpdatedAt ?? 0),
  );

  while (queries.length > 0) {
    const candidate: PersistedCache = {
      ...payload,
      state: { ...state, queries, mutations: [] },
    };
    const json = JSON.stringify(candidate);
    if (json.length <= MAX_BYTES) {
      if (queries.length < state.queries.length) {
        log.debug('trimmed to fit budget', {
          kept: queries.length,
          dropped: state.queries.length - queries.length,
        });
      }
      return json;
    }
    queries.shift();
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* Read and write                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Hydrates whatever survives the version, age and company checks.
 *
 * Never throws. A cache that cannot be read is deleted and the app starts cold,
 * which is a slower first screen and nothing worse.
 */
export async function restorePersistedCache(
  client: QueryClient,
  companyId: string,
): Promise<boolean> {
  const key = storageKey(companyId);

  let raw: string | null;
  try {
    raw = await AsyncStorage.getItem(key);
  } catch (error) {
    log.warn('could not read persisted cache', { error });
    return false;
  }

  if (raw === null) return false;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    log.warn('persisted cache was corrupt; discarding', { error });
    await removeKey(key);
    return false;
  }

  if (!isRecord(parsed)) {
    await removeKey(key);
    return false;
  }

  const payload = parsed as Partial<PersistedCache>;

  if (payload.version !== PERSIST_VERSION || payload.companyId !== companyId) {
    await removeKey(key);
    return false;
  }

  const savedAt = typeof payload.savedAt === 'number' ? payload.savedAt : 0;
  if (Date.now() - savedAt > MAX_AGE_MS) {
    await removeKey(key);
    return false;
  }

  const state = payload.state;
  if (!isDehydratedLike(state)) {
    await removeKey(key);
    return false;
  }

  // TWO filters, both per entry.
  //
  //   1. The second company check. The key already scoped the record; this
  //      refuses any individual entry that does not name the company being
  //      restored, so a record hand-edited or written by an older build cannot
  //      leak across.
  //   2. The per-root age. The file has one `savedAt`, but a stock list and a
  //      product list written at the same moment do not stay useful for the
  //      same length of time — see MAX_AGE_BY_ROOT.
  const now = Date.now();
  const queries = state.queries.filter(
    (entry) => entry.queryKey[1] === companyId && !isTooOldForRoot(entry.queryKey, savedAt, now),
  );

  try {
    hydrate(client, { queries, mutations: [] });
  } catch (error) {
    log.warn('could not hydrate persisted cache', { error });
    await removeKey(key);
    return false;
  }

  log.debug('restored', { entries: queries.length });
  return true;
}

async function removeKey(key: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(key);
  } catch (error) {
    log.warn('could not remove persisted cache', { error });
  }
}

/** Writes the eligible slice of the cache. Never throws. */
export async function writePersistedCache(
  client: QueryClient,
  companyId: string,
): Promise<void> {
  const state = dehydrate(client, {
    shouldDehydrateQuery: (query) => shouldPersistQuery(query, companyId),
    // Belt and braces with `mutations: []` below: nothing about a mutation is
    // ever written, so nothing can ever be replayed from disk.
    shouldDehydrateMutation: () => false,
  });

  const payload: PersistedCache = {
    version: PERSIST_VERSION,
    companyId,
    savedAt: Date.now(),
    state,
  };

  const json = serialiseWithinBudget(payload);
  if (json === null) {
    await removeKey(storageKey(companyId));
    return;
  }

  try {
    await AsyncStorage.setItem(storageKey(companyId), json);
  } catch (error) {
    log.warn('could not write persisted cache', { error });
  }
}

/**
 * Deletes every persisted cache, for every company.
 *
 * Called on sign-out. Not "the current company's" — the next person to use this
 * device may be a different user with a different membership list, and the only
 * safe assumption is that none of it is theirs.
 */
export async function clearPersistedCaches(): Promise<void> {
  try {
    const keys = await AsyncStorage.getAllKeys();
    const ours = keys.filter((key) => key.startsWith(KEY_PREFIX));
    if (ours.length > 0) await AsyncStorage.multiRemove(ours);
  } catch (error) {
    log.warn('could not clear persisted caches', { error });
  }
}

/* -------------------------------------------------------------------------- */
/* Subscription                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Mirrors the cache to storage while it changes, at most once per
 * {@link WRITE_THROTTLE_MS}.
 *
 * Returns a stop function that clears the timer and flushes once, so switching
 * company or unmounting does not lose the last few seconds of work.
 */
export function startCachePersistence(client: QueryClient, companyId: string): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const flush = (): void => {
    timer = null;
    if (stopped) return;
    void writePersistedCache(client, companyId);
  };

  const unsubscribe = client.getQueryCache().subscribe(() => {
    if (stopped || timer !== null) return;
    timer = setTimeout(flush, WRITE_THROTTLE_MS);
  });

  return () => {
    if (stopped) return;
    stopped = true;
    unsubscribe();
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    // One last write with `stopped` already set, so the throttle cannot
    // schedule another after it.
    void writePersistedCache(client, companyId);
  };
}

/** Exposed for the persistence tests. */
export const persistenceLimits = {
  MAX_AGE_MS,
  MAX_AGE_BY_ROOT,
  MAX_BYTES,
  WRITE_THROTTLE_MS,
} as const;
