/**
 * The last answer `/auth/me` gave, kept on the device.
 *
 * WHY: opening the app in a stockroom with no signal must not mean signing in
 * again — there is a valid session in the keychain, and refusing to use it
 * because a network call failed punishes the user for the network. The snapshot
 * is what lets the app render something real while it waits to confirm.
 *
 * WHAT THIS IS NOT: authority. Nothing here grants anything. The permission
 * list is used to decide which buttons to DRAW, exactly as the in-memory copy
 * is, and the server recomputes and enforces the real set on every request. A
 * device with a hand-edited snapshot gets a 403, not access.
 *
 * WHY NOT SecureStore: this is not a credential, and it is too big for it —
 * SecureStore warns above 2KB on Android and a multi-company membership list
 * goes past that easily. Tokens stay in the keychain; this does not.
 *
 * WHAT IS NEVER WRITTEN HERE: tokens, of either kind. The type makes that
 * structural rather than a promise.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { z } from 'zod';

import { createLogger } from '@/lib/logger';

const log = createLogger('session-snapshot');

const STORAGE_KEY = 'stocker.session.v1';

/**
 * Bumped when the shape changes. A mismatch DISCARDS: the snapshot is a copy of
 * something the server will happily send again.
 */
const SNAPSHOT_VERSION = 1;

/**
 * How old a snapshot may be and still be shown.
 *
 * Seven days. Well past a weekend, well short of "this person left the company
 * a month ago and their phone still lists the warehouse". Any use of it is
 * followed by a real `/auth/me` as soon as there is a network.
 */
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1_000;

/**
 * Parsed rather than asserted, like every other boundary in this app — a
 * snapshot written by an older build must fail cleanly here rather than turn
 * into an `undefined` two screens later.
 *
 * The inner shapes are intentionally loose (`unknown` for the membership list):
 * this module must not import the companies feature, and the caller re-parses
 * with the real schema before anything reaches a store.
 */
const snapshotSchema = z.object({
  version: z.number().int(),
  savedAt: z.number().int(),
  userId: z.string().min(1),
  payload: z.unknown(),
});

export interface SessionSnapshot {
  /** Whatever `/auth/me` returned, unparsed. */
  readonly payload: unknown;
  /** When it was captured, epoch milliseconds. */
  readonly savedAt: number;
  readonly userId: string;
}

export async function saveSessionSnapshot(userId: string, payload: unknown): Promise<void> {
  try {
    await AsyncStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: SNAPSHOT_VERSION, savedAt: Date.now(), userId, payload }),
    );
  } catch (error) {
    // Losing the snapshot costs an offline start, not a session.
    log.warn('could not save', { error });
  }
}

/** Returns the stored snapshot, or `null` if there is none, or it is unusable. */
export async function loadSessionSnapshot(): Promise<SessionSnapshot | null> {
  let raw: string | null;
  try {
    raw = await AsyncStorage.getItem(STORAGE_KEY);
  } catch (error) {
    log.warn('could not read', { error });
    return null;
  }

  if (raw === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    await clearSessionSnapshot();
    return null;
  }

  const result = snapshotSchema.safeParse(parsed);
  if (!result.success || result.data.version !== SNAPSHOT_VERSION) {
    await clearSessionSnapshot();
    return null;
  }

  if (Date.now() - result.data.savedAt > MAX_AGE_MS) {
    await clearSessionSnapshot();
    return null;
  }

  return {
    payload: result.data.payload,
    savedAt: result.data.savedAt,
    userId: result.data.userId,
  };
}

export async function clearSessionSnapshot(): Promise<void> {
  try {
    await AsyncStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    log.warn('could not clear', { error });
  }
}

/** Exposed for the session-resilience tests. */
export const sessionSnapshotLimits = { MAX_AGE_MS, SNAPSHOT_VERSION, STORAGE_KEY } as const;
