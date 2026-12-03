/**
 * Stable row callbacks (section 44).
 *
 * The assertion that matters is IDENTITY. Every list row in this app is wrapped
 * in `React.memo`, and a memo comparison is only ever as good as the props it is
 * given — an `onPress` that is a new function each time makes the whole thing a
 * no-op, silently.
 */

import { act, renderHook } from '@testing-library/react-native';

import { perItemHandlerLimit, usePerItemHandler, type PerItemHandler } from './use-per-item-handler';

describe('usePerItemHandler', () => {
  it('returns the SAME function for the same id, render after render', async () => {
    const { result, rerender } = await renderHook<
      PerItemHandler,
      { handler: (id: string) => void }
    >(({ handler }) => usePerItemHandler(handler), {
      initialProps: { handler: () => undefined },
    });

    const first = result.current('row-1');
    await rerender({ handler: () => undefined });
    const second = result.current('row-1');

    expect(second).toBe(first);
  });

  it('returns different functions for different ids', async () => {
    const { result } = await renderHook(() => usePerItemHandler(() => undefined));

    expect(result.current('row-1')).not.toBe(result.current('row-2'));
  });

  it('calls the LATEST handler, not the one captured when the row first rendered', async () => {
    // A screen's `open` closure changes identity whenever the router does. The
    // cache must survive that without going stale.
    const first = jest.fn();
    const second = jest.fn();

    const { result, rerender } = await renderHook<
      PerItemHandler,
      { handler: (id: string) => void }
    >(({ handler }) => usePerItemHandler(handler), {
      initialProps: { handler: first },
    });

    const press = result.current('row-1');
    await rerender({ handler: second });

    await act(async () => {
      press();
    });

    expect(second).toHaveBeenCalledWith('row-1');
    expect(first).not.toHaveBeenCalled();
  });

  it('passes the row id through', async () => {
    const handler = jest.fn();
    const { result } = await renderHook(() => usePerItemHandler(handler));

    await act(async () => {
      result.current('row-42')();
    });

    expect(handler).toHaveBeenCalledWith('row-42');
  });

  it('does not grow without bound as somebody scrolls', async () => {
    // A cache keyed by every row a user has ever passed is a leak wearing a
    // helpful hat. Past the cap it is dropped and rebuilt from what is visible.
    const { result } = await renderHook(() => usePerItemHandler(() => undefined));

    const first = result.current('row-0');
    for (let i = 1; i <= perItemHandlerLimit; i += 1) {
      result.current(`row-${String(i)}`);
    }

    // The oldest entry is gone, so it is a fresh closure — which costs one
    // render of that row and nothing else.
    expect(result.current('row-0')).not.toBe(first);
  });
});
