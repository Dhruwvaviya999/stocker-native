import { useEffect, useState } from 'react';

/** Long enough to skip the middle of a word, short enough to feel immediate. */
export const DEFAULT_DEBOUNCE_MS = 300;

/**
 * Trails a rapidly changing value, settling only once it stops changing.
 *
 * The search box updates its own state on every keystroke — the field must
 * never feel laggy — while the QUERY follows this value, so typing "sneaker"
 * is one request rather than seven.
 *
 * The cleanup is what makes it work: each render schedules a timer and cancels
 * the previous one, so only the last keystroke in a burst ever fires.
 */
export function useDebouncedValue<T>(value: T, delayMs: number = DEFAULT_DEBOUNCE_MS): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);

  return debounced;
}
