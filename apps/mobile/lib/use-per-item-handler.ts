/**
 * Stable per-row callbacks, so `React.memo` on a list row actually does
 * something.
 *
 * THE PROBLEM IT SOLVES. Every card in this app is wrapped in `React.memo`, and
 * every list renders them like this:
 *
 *     <ProductCard product={item} onPress={() => open(item.id)} />
 *
 * That arrow is a NEW function on every call, so the memo comparison fails on
 * every render and each of the ten or so visible rows re-renders whenever the
 * screen does — on every keystroke in the search box, on every filter chip, on
 * every page appended. The memo was there; it just never got a chance to work.
 *
 * Handing out one cached closure per id fixes it without changing a single
 * component's props: the row sees the same `onPress` it saw last time, and the
 * memo short-circuits.
 *
 * BOUNDED, because a cache that grows with every row a user scrolls past is a
 * memory leak wearing a helpful hat. Past the cap the whole map is dropped and
 * rebuilt from what is on screen, which costs one render of the visible rows.
 */

import { useCallback, useEffect, useRef } from 'react';

/**
 * How many closures to keep.
 *
 * Comfortably more than any screenful, and small enough that the map is
 * irrelevant next to the rows themselves. A user who has scrolled past a
 * thousand items is not going back to tap the first one from memory.
 */
const MAX_CACHED = 500;

export type PerItemHandler<TId extends string = string> = (id: TId) => () => void;

export function usePerItemHandler<TId extends string = string>(
  handler: (id: TId) => void,
): PerItemHandler<TId> {
  const cache = useRef(new Map<TId, () => void>());
  const latest = useRef(handler);

  // The cached closures call through this ref, so a handler that changes
  // identity every render — one closing over a router, say — does not
  // invalidate the cache and undo the whole point of the hook.
  useEffect(() => {
    latest.current = handler;
  }, [handler]);

  return useCallback((id: TId): (() => void) => {
    const existing = cache.current.get(id);
    if (existing !== undefined) return existing;

    if (cache.current.size >= MAX_CACHED) cache.current.clear();

    const next = (): void => {
      latest.current(id);
    };
    cache.current.set(id, next);
    return next;
  }, []);
}

/** Exposed for the list-performance test. */
export const perItemHandlerLimit = MAX_CACHED;
