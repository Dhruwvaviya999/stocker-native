/**
 * Query-key factory.
 *
 * Phase 1 only has a health probe, but the shape is the contract every feature
 * module follows: a `all` root tuple that invalidates the whole domain, then
 * progressively narrower tuples built from it. Feature modules add their own
 * file and re-export through `queryKeys`, e.g.
 *
 *   const root = ['products'] as const;
 *   export const productKeys = {
 *     all: root,
 *     lists: () => [...root, 'list'] as const,
 *     list: (filters: ProductFilters) => [...root, 'list', filters] as const,
 *     details: () => [...root, 'detail'] as const,
 *     detail: (id: string) => [...root, 'detail', id] as const,
 *   } as const;
 *
 * Keys are declared outside the object literal so the tuple types stay
 * inferable — a factory that references itself in its own initializer falls
 * back to `any`.
 */

const authRoot = ['auth'] as const;

export const authKeys = {
  all: authRoot,
  me: () => [...authRoot, 'me'] as const,
} as const;

const healthRoot = ['health'] as const;

export const healthKeys = {
  all: healthRoot,
  status: () => [...healthRoot, 'status'] as const,
} as const;

export const queryKeys = {
  auth: authKeys,
  health: healthKeys,
} as const;

export type AuthKeys = typeof authKeys;
export type AuthMeKey = ReturnType<typeof authKeys.me>;

export type HealthKeys = typeof healthKeys;
export type HealthStatusKey = ReturnType<typeof healthKeys.status>;
