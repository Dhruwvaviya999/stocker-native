/**
 * Transport for the catalog endpoints — no state, no storage, no navigation.
 *
 * The active company travels on every request as `X-Company-Id`, attached
 * centrally by the axios interceptor. No function here takes a company id, and
 * the server verifies membership independently — a client cannot reach another
 * tenant's catalog by passing a different value.
 */

import { apiDelete, apiGet, apiPatch, apiPost, type RequestOptions } from '@/lib/api';

import {
  brandSchema,
  categorySchema,
  imageUploadTicketSchema,
  paginatedSchema,
  productDetailSchema,
  productListItemSchema,
  type Brand,
  type Category,
  type ImageUploadTicket,
  type PaginationMeta,
  type ProductDetail,
  type ProductFilters,
  type ProductImageInput,
  type ProductListItem,
  type ProductUnit,
} from './types';
import { toVariantBody, type VariantInput } from './variant-body';

const CATEGORIES_BASE = '/api/v1/categories';
const BRANDS_BASE = '/api/v1/brands';
const PRODUCTS_BASE = '/api/v1/products';

export interface Page<T> {
  items: T[];
  meta: PaginationMeta;
}

/**
 * Builds a query string from defined values only.
 *
 * An `undefined` or `null` filter must be ABSENT rather than sent as the string
 * `"null"`, which the server would reject as a malformed id.
 */
function queryString(params: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded === '' ? '' : `?${encoded}`;
}

/* -------------------------------------------------------------------------- */
/* Categories                                                                 */
/* -------------------------------------------------------------------------- */

export interface TaxonomyQuery {
  search?: string;
  isActive?: boolean;
  page?: number;
  limit?: number;
}

export async function fetchCategories(query: TaxonomyQuery = {}, options?: RequestOptions): Promise<Page<Category>> {
  const payload: unknown = await apiGet(`${CATEGORIES_BASE}${queryString({ ...query })}`, options);
  return paginatedSchema(categorySchema).parse(payload);
}

export async function createCategory(input: {
  name: string;
  description?: string;
}): Promise<Category> {
  const payload: unknown = await apiPost(CATEGORIES_BASE, input);
  return categorySchema.parse(payload);
}

export async function updateCategory(
  id: string,
  input: { name?: string; description?: string; isActive?: boolean },
): Promise<Category> {
  const payload: unknown = await apiPatch(`${CATEGORIES_BASE}/${id}`, input);
  return categorySchema.parse(payload);
}

export async function setCategoryStatus(id: string, isActive: boolean): Promise<Category> {
  const payload: unknown = await apiPatch(`${CATEGORIES_BASE}/${id}/status`, { isActive });
  return categorySchema.parse(payload);
}

/* -------------------------------------------------------------------------- */
/* Brands                                                                     */
/* -------------------------------------------------------------------------- */

export async function fetchBrands(query: TaxonomyQuery = {}, options?: RequestOptions): Promise<Page<Brand>> {
  const payload: unknown = await apiGet(`${BRANDS_BASE}${queryString({ ...query })}`, options);
  return paginatedSchema(brandSchema).parse(payload);
}

export async function createBrand(input: {
  name: string;
  description?: string;
}): Promise<Brand> {
  const payload: unknown = await apiPost(BRANDS_BASE, input);
  return brandSchema.parse(payload);
}

export async function updateBrand(
  id: string,
  input: { name?: string; description?: string; isActive?: boolean },
): Promise<Brand> {
  const payload: unknown = await apiPatch(`${BRANDS_BASE}/${id}`, input);
  return brandSchema.parse(payload);
}

export async function setBrandStatus(id: string, isActive: boolean): Promise<Brand> {
  const payload: unknown = await apiPatch(`${BRANDS_BASE}/${id}/status`, { isActive });
  return brandSchema.parse(payload);
}

/* -------------------------------------------------------------------------- */
/* Products                                                                   */
/* -------------------------------------------------------------------------- */

export interface ProductPageQuery extends ProductFilters {
  page: number;
  limit: number;
}

export async function fetchProducts(query: ProductPageQuery, options?: RequestOptions): Promise<Page<ProductListItem>> {
  const payload: unknown = await apiGet(
    `${PRODUCTS_BASE}${queryString({
      page: query.page,
      limit: query.limit,
      search: query.search,
      category: query.categoryId,
      brand: query.brandId,
      isActive: query.isActive,
      minPricePaise: query.minPricePaise,
      maxPricePaise: query.maxPricePaise,
      sizeType: query.sizeType,
      sort: query.sort,
    })}`,
    options,
  );
  return paginatedSchema(productListItemSchema).parse(payload);
}

export async function fetchProduct(id: string, options?: RequestOptions): Promise<ProductDetail> {
  const payload: unknown = await apiGet(`${PRODUCTS_BASE}/${id}`, options);
  return productDetailSchema.parse(payload);
}

export { toVariantBody, type VariantInput } from './variant-body';

export interface ProductInput {
  articleNo: string;
  articleName: string;
  description?: string;
  brand: string;
  category: string;
  basePurchasePricePaise: number;
  baseSellingPricePaise: number;
  unit: ProductUnit;
  /** Replaces the product's images, in order. The first is the thumbnail. */
  images?: ProductImageInput[];
  variants?: VariantInput[];
  isActive?: boolean;
}

export async function createProduct(input: ProductInput): Promise<ProductDetail> {
  const payload: unknown = await apiPost(PRODUCTS_BASE, input);
  return productDetailSchema.parse(payload);
}

/**
 * Variants are deliberately NOT accepted here — the server rejects them.
 * Sending an array would mean "replace them all", and a partial list would
 * destroy the stable ids future stock records point at. Variants are managed
 * one at a time through the routes below.
 */
export async function updateProduct(
  id: string,
  input: Partial<Omit<ProductInput, 'variants'>>,
): Promise<ProductDetail> {
  const payload: unknown = await apiPatch(`${PRODUCTS_BASE}/${id}`, input);
  return productDetailSchema.parse(payload);
}

export async function setProductStatus(id: string, isActive: boolean): Promise<ProductDetail> {
  const payload: unknown = await apiPatch(`${PRODUCTS_BASE}/${id}/status`, { isActive });
  return productDetailSchema.parse(payload);
}

export async function addProductVariant(
  productId: string,
  input: VariantInput,
): Promise<ProductDetail> {
  const payload: unknown = await apiPost(
    `${PRODUCTS_BASE}/${productId}/variants`,
    toVariantBody(input),
  );
  return productDetailSchema.parse(payload);
}

export async function updateProductVariant(
  productId: string,
  variantId: string,
  input: VariantInput,
): Promise<ProductDetail> {
  const payload: unknown = await apiPatch(
    `${PRODUCTS_BASE}/${productId}/variants/${variantId}`,
    toVariantBody(input),
  );
  return productDetailSchema.parse(payload);
}

/** Deactivates the variant — the server never removes it. */
export async function deactivateProductVariant(
  productId: string,
  variantId: string,
): Promise<ProductDetail> {
  const payload: unknown = await apiDelete(
    `${PRODUCTS_BASE}/${productId}/variants/${variantId}`,
  );
  return productDetailSchema.parse(payload);
}

/**
 * A signed ticket for uploading ONE product photo. Asked for per photo: each
 * carries its own storage key, and storage refuses a ticket after an hour.
 */
export async function requestImageUpload(): Promise<ImageUploadTicket> {
  const payload: unknown = await apiPost(`${PRODUCTS_BASE}/image-uploads`, {});
  return imageUploadTicketSchema.parse(payload);
}
