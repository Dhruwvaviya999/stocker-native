/**
 * Idempotency keys for stock operations.
 *
 * Every mutation carries one, and the server uses it to make a retry harmless:
 * the same key with the same inputs replays the original result instead of
 * moving stock a second time.
 *
 * THE WHOLE POINT IS THAT THE KEY OUTLIVES THE REQUEST. A key generated inside
 * the mutation function would be new on every attempt, which is exactly the bug
 * idempotency exists to prevent — the retry after a timeout would book the
 * stock again. So a key is minted once per USER INTENT (when the form opens,
 * and again only after a committed operation) and held in a ref across every
 * attempt. See `useIdempotencyKey`.
 */

import { randomToken } from '@/lib/random';

/** Matches the server's `IDEMPOTENCY_KEY_PATTERN`: 8-128 of [A-Za-z0-9_-]. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * 22 characters of randomness, from the best source the runtime offers.
 *
 * Uniqueness here does not need to be cryptographic — the key is scoped to one
 * company and only has to not collide with that company's other operations. It
 * IS worth getting close, though: a collision between two different operations
 * would be refused by the server as a fingerprint mismatch, so the failure mode
 * is a visible 409 rather than lost stock, but a refused legitimate operation is
 * still a bad day for whoever is holding the phone.
 *
 * The source selection itself lives in `@/lib/random`, shared with request ids.
 */
const RANDOM_LENGTH = 22;

/**
 * A fresh key, prefixed with the operation so a support conversation about
 * "movement stock-out-lz4h..." says what it was without a lookup.
 *
 * The timestamp is part of the key rather than the whole of it: two taps in the
 * same millisecond are entirely possible on a fast device, and a key that is
 * only a clock reading would make them collide.
 */
export function createIdempotencyKey(operation: string): string {
  const prefix = operation.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
  const key = `${prefix}-${Date.now().toString(36)}-${randomToken(RANDOM_LENGTH)}`;

  // Truncation cannot produce something the server would reject: the prefix is
  // capped at 24, the timestamp is ~8 and the suffix 22, so the total stays
  // inside 128 and cannot fall under 8.
  return key.slice(0, 128);
}
