/**
 * Random tokens, from the best source the runtime offers.
 *
 * Two callers with different needs share one implementation: idempotency keys,
 * where a collision means a legitimate operation is refused, and request ids,
 * where a collision only means two log lines are harder to tell apart. Neither
 * needs cryptographic strength — but both are much better off close to it than
 * they are on `Math.random`, which on some JS engines is seeded per process and
 * repeats across a cold start.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

interface RandomSource {
  randomUUID?: () => string;
  getRandomValues?: <T extends ArrayBufferView>(array: T) => T;
}

function randomSource(): RandomSource | undefined {
  return (globalThis as { crypto?: RandomSource }).crypto;
}

/**
 * `length` characters drawn from `[A-Za-z0-9]`.
 *
 * Deliberately alphanumeric only: the two consumers both put the result into a
 * value that travels in an HTTP header or a server-side pattern of
 * `[A-Za-z0-9_-]`, so a character set that cannot need escaping removes a whole
 * class of question.
 */
export function randomToken(length: number): string {
  const source = randomSource();

  if (typeof source?.randomUUID === 'function') {
    let out = '';
    while (out.length < length) {
      out += source.randomUUID().replace(/-/g, '');
    }
    return out.slice(0, length);
  }

  if (typeof source?.getRandomValues === 'function') {
    const bytes = source.getRandomValues(new Uint8Array(length));
    let out = '';
    for (const byte of bytes) {
      out += ALPHABET[byte % ALPHABET.length];
    }
    return out;
  }

  let out = '';
  while (out.length < length) {
    out += Math.random().toString(36).slice(2);
  }
  return out.slice(0, length);
}
