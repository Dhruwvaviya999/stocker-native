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

const companyRoot = ['companies'] as const;

/**
 * Company-scoped keys carry the company id.
 *
 * Not decoration — it is what stops a switch from briefly rendering the
 * previous tenant's people under the new company's name. A different company is
 * a different cache entry, so there is nothing stale to show.
 */
export const companyKeys = {
  all: companyRoot,
  members: (companyId: string) => [...companyRoot, companyId, 'members'] as const,
} as const;

const catalogRoot = ['catalog'] as const;

/**
 * Catalog keys, all scoped by company id.
 *
 * The company is part of every key for the same reason it is part of every
 * server-side filter: switching company must read a different cache entry, not
 * briefly render the previous tenant's products under the new company's name.
 * `useSelectCompany` also clears the cache, so this is belt and braces — but a
 * key that cannot collide is the cheaper of the two guarantees.
 *
 * The `products.list` key carries the filter object, so changing a filter is a
 * new entry rather than a refetch of the old one, and going back to a previous
 * filter is instant.
 */
export const catalogKeys = {
  all: catalogRoot,
  categories: (companyId: string) => [...catalogRoot, companyId, 'categories'] as const,
  categoryList: (companyId: string, search: string) =>
    [...catalogRoot, companyId, 'categories', { search }] as const,
  brands: (companyId: string) => [...catalogRoot, companyId, 'brands'] as const,
  brandList: (companyId: string, search: string) =>
    [...catalogRoot, companyId, 'brands', { search }] as const,
  products: (companyId: string) => [...catalogRoot, companyId, 'products'] as const,
  productList: (companyId: string, filters: unknown) =>
    [...catalogRoot, companyId, 'products', 'list', filters] as const,
  productDetail: (companyId: string, productId: string) =>
    [...catalogRoot, companyId, 'products', 'detail', productId] as const,
} as const;

const healthRoot = ['health'] as const;

export const healthKeys = {
  all: healthRoot,
  status: () => [...healthRoot, 'status'] as const,
} as const;

export const queryKeys = {
  auth: authKeys,
  companies: companyKeys,
  catalog: catalogKeys,
  health: healthKeys,
} as const;

export type AuthKeys = typeof authKeys;
export type AuthMeKey = ReturnType<typeof authKeys.me>;

export type CatalogKeys = typeof catalogKeys;

export type CompanyKeys = typeof companyKeys;
export type CompanyMembersKey = ReturnType<typeof companyKeys.members>;

export type HealthKeys = typeof healthKeys;
export type HealthStatusKey = ReturnType<typeof healthKeys.status>;
