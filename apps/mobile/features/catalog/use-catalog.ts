/**
 * React bindings for the catalog.
 *
 * ALL catalog data is React Query state. None of it goes into Zustand —
 * duplicating a server-owned list into a global store means two copies that
 * disagree the moment one of them is stale, and the product list is exactly the
 * kind of data that changes underneath you.
 *
 * Every hook is keyed by the active company, so a switch reads a different
 * cache entry rather than briefly showing the previous tenant's catalog.
 */

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useMemo } from 'react';

import { getUserMessage, normalizeError } from '@/lib/api';
import { catalogKeys } from '@/lib/query';
import { useActiveCompanyId } from '@/store/company-store';

import {
  addProductVariant,
  createBrand,
  createCategory,
  createProduct,
  deactivateProductVariant,
  fetchBrands,
  fetchCategories,
  fetchProduct,
  fetchProducts,
  setBrandStatus,
  setCategoryStatus,
  setProductStatus,
  updateBrand,
  updateCategory,
  updateProduct,
  updateProductVariant,
  type Page,
  type ProductInput,
  type VariantInput,
} from './api';
import type {
  Brand,
  Category,
  ProductDetail,
  ProductFilters,
  ProductListItem,
} from './types';

/** One screenful. Twenty rows fills a phone twice over without over-fetching. */
const PRODUCT_PAGE_SIZE = 20;

/** The taxonomy lists are small; one page is the whole thing in practice. */
const TAXONOMY_PAGE_SIZE = 100;

function toErrorMessage(error: Error | null): string | null {
  return error === null ? null : getUserMessage(normalizeError(error));
}

export type CatalogMutationResult<TVariables, TData> = UseMutationResult<
  TData,
  Error,
  TVariables
> & {
  readonly errorMessage: string | null;
};

function withErrorMessage<TVariables, TData>(
  mutation: UseMutationResult<TData, Error, TVariables>,
): CatalogMutationResult<TVariables, TData> {
  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

/**
 * Invalidates the product LISTS but not the details.
 *
 * Used after a create: the new product changes what every list contains, while
 * no already-loaded detail is affected. Blanket-invalidating the whole catalog
 * would also throw away the categories and brands, which have not changed.
 */
function invalidateProductLists(client: QueryClient, companyId: string): Promise<void> {
  return client.invalidateQueries({ queryKey: [...catalogKeys.products(companyId), 'list'] });
}

/* -------------------------------------------------------------------------- */
/* Categories and brands                                                      */
/* -------------------------------------------------------------------------- */

export function useCategories(search = ''): UseQueryResult<Page<Category>, Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: catalogKeys.categoryList(companyId ?? 'none', search),
    queryFn: ({ signal }) => fetchCategories({ search, limit: TAXONOMY_PAGE_SIZE }, { signal }),
    enabled: companyId !== null,
  });
}

export function useBrands(search = ''): UseQueryResult<Page<Brand>, Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: catalogKeys.brandList(companyId ?? 'none', search),
    queryFn: ({ signal }) => fetchBrands({ search, limit: TAXONOMY_PAGE_SIZE }, { signal }),
    enabled: companyId !== null,
  });
}

export interface TaxonomyInput {
  name: string;
  description?: string;
}

export interface TaxonomyUpdate extends Partial<TaxonomyInput> {
  id: string;
  isActive?: boolean;
}

export interface TaxonomyStatusInput {
  id: string;
  isActive: boolean;
}

export function useCreateCategory(): CatalogMutationResult<TaxonomyInput, Category> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<Category, Error, TaxonomyInput>({
      mutationFn: createCategory,
      // A new category changes the pickers AND what the product list can be
      // filtered by, so both are invalidated.
      onSuccess: async () => {
        await client.invalidateQueries({ queryKey: catalogKeys.categories(companyId) });
      },
    }),
  );
}

export function useUpdateCategory(): CatalogMutationResult<TaxonomyUpdate, Category> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<Category, Error, TaxonomyUpdate>({
      mutationFn: ({ id, ...input }) => updateCategory(id, input),
      onSuccess: async () => {
        await Promise.all([
          client.invalidateQueries({ queryKey: catalogKeys.categories(companyId) }),
          // A renamed category is embedded in every product row that carries it.
          invalidateProductLists(client, companyId),
        ]);
      },
    }),
  );
}

export function useSetCategoryStatus(): CatalogMutationResult<TaxonomyStatusInput, Category> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<Category, Error, TaxonomyStatusInput>({
      mutationFn: ({ id, isActive }) => setCategoryStatus(id, isActive),
      onSuccess: async () => {
        await client.invalidateQueries({ queryKey: catalogKeys.categories(companyId) });
      },
    }),
  );
}

export function useCreateBrand(): CatalogMutationResult<TaxonomyInput, Brand> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<Brand, Error, TaxonomyInput>({
      mutationFn: createBrand,
      onSuccess: async () => {
        await client.invalidateQueries({ queryKey: catalogKeys.brands(companyId) });
      },
    }),
  );
}

export function useUpdateBrand(): CatalogMutationResult<TaxonomyUpdate, Brand> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<Brand, Error, TaxonomyUpdate>({
      mutationFn: ({ id, ...input }) => updateBrand(id, input),
      onSuccess: async () => {
        await Promise.all([
          client.invalidateQueries({ queryKey: catalogKeys.brands(companyId) }),
          invalidateProductLists(client, companyId),
        ]);
      },
    }),
  );
}

export function useSetBrandStatus(): CatalogMutationResult<TaxonomyStatusInput, Brand> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<Brand, Error, TaxonomyStatusInput>({
      mutationFn: ({ id, isActive }) => setBrandStatus(id, isActive),
      onSuccess: async () => {
        await client.invalidateQueries({ queryKey: catalogKeys.brands(companyId) });
      },
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Products                                                                   */
/* -------------------------------------------------------------------------- */

export interface ProductListResult {
  products: ProductListItem[];
  total: number;
  query: UseInfiniteQueryResult<unknown, Error>;
}

/**
 * The product list, paginated server-side and appended as the user scrolls.
 *
 * Infinite rather than page-by-page because that is what a phone list is: you
 * scroll, more arrives. The server still returns discrete pages — the whole
 * catalog is never in memory, and `limit` is capped at 100 there regardless.
 *
 * The filter object is part of the query key, so changing a filter starts a new
 * cached list rather than refetching the old one, and returning to a previous
 * filter is instant.
 */
export function useProductList(filters: ProductFilters): ProductListResult {
  const companyId = useActiveCompanyId();

  const query = useInfiniteQuery({
    queryKey: catalogKeys.productList(companyId ?? 'none', filters),
    queryFn: ({ pageParam, signal }) =>
      fetchProducts({ ...filters, page: pageParam, limit: PRODUCT_PAGE_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage) =>
      lastPage.meta.hasMore ? lastPage.meta.page + 1 : undefined,
    enabled: companyId !== null,
  });

  // Flattened once per data change rather than on every render — a list of a
  // few hundred rows re-concatenated on each keystroke is wasted work and a new
  // array identity that would re-render the whole FlatList.
  const products = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );

  return {
    products,
    total: query.data?.pages[0]?.meta.total ?? 0,
    query: query as UseInfiniteQueryResult<unknown, Error>,
  };
}

export function useProduct(productId: string | undefined): UseQueryResult<ProductDetail, Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: catalogKeys.productDetail(companyId ?? 'none', productId ?? 'none'),
    queryFn: ({ signal }) => fetchProduct(productId ?? '', { signal }),
    enabled: companyId !== null && productId !== undefined && productId !== '',
  });
}

export function useCreateProduct(): CatalogMutationResult<ProductInput, ProductDetail> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<ProductDetail, Error, ProductInput>({
      mutationFn: createProduct,
      onSuccess: async (product) => {
        // Seed the detail cache from the response, so opening the product it
        // just created renders instantly instead of refetching what we hold.
        client.setQueryData(catalogKeys.productDetail(companyId, product.id), product);
        await invalidateProductLists(client, companyId);
      },
    }),
  );
}

export interface ProductUpdateInput extends Partial<Omit<ProductInput, 'variants'>> {
  id: string;
}

export function useUpdateProduct(): CatalogMutationResult<ProductUpdateInput, ProductDetail> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<ProductDetail, Error, ProductUpdateInput>({
      mutationFn: ({ id, ...input }) => updateProduct(id, input),
      onSuccess: async (product) => {
        client.setQueryData(catalogKeys.productDetail(companyId, product.id), product);
        await invalidateProductLists(client, companyId);
      },
    }),
  );
}

export interface ProductStatusInput {
  id: string;
  isActive: boolean;
}

export function useSetProductStatus(): CatalogMutationResult<ProductStatusInput, ProductDetail> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<ProductDetail, Error, ProductStatusInput>({
      mutationFn: ({ id, isActive }) => setProductStatus(id, isActive),
      onSuccess: async (product) => {
        client.setQueryData(catalogKeys.productDetail(companyId, product.id), product);
        await invalidateProductLists(client, companyId);
      },
    }),
  );
}

export interface VariantMutationInput extends VariantInput {
  productId: string;
  variantId?: string;
}

/**
 * Adds or edits one variant.
 *
 * Every variant route answers with the WHOLE product, so the detail cache is
 * written straight from the response — no refetch, and the screen updates in
 * the same tick the request resolves.
 */
export function useSaveVariant(): CatalogMutationResult<VariantMutationInput, ProductDetail> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<ProductDetail, Error, VariantMutationInput>({
      mutationFn: ({ productId, variantId, ...input }) =>
        variantId === undefined
          ? addProductVariant(productId, input)
          : updateProductVariant(productId, variantId, input),
      onSuccess: async (product) => {
        client.setQueryData(catalogKeys.productDetail(companyId, product.id), product);
        // The row shows a variant COUNT, so adding one changes the list too.
        await invalidateProductLists(client, companyId);
      },
    }),
  );
}

export interface DeactivateVariantInput {
  productId: string;
  variantId: string;
}

export function useDeactivateVariant(): CatalogMutationResult<
  DeactivateVariantInput,
  ProductDetail
> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<ProductDetail, Error, DeactivateVariantInput>({
      mutationFn: ({ productId, variantId }) => deactivateProductVariant(productId, variantId),
      onSuccess: (product) => {
        client.setQueryData(catalogKeys.productDetail(companyId, product.id), product);
      },
    }),
  );
}
