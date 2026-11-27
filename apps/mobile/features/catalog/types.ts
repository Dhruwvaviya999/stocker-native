import { z } from 'zod';

import { sizeTypeSchema, type SizeType } from './variant-label';

/**
 * Wire shapes for `/api/v1/{categories,brands,products}`, as they arrive after
 * the response envelope has been unwrapped.
 *
 * Schema first, type second: the network is the one boundary where TypeScript's
 * guarantees stop, so every payload is parsed rather than asserted.
 *
 * EVERY PRICE IS AN INTEGER NUMBER OF PAISE. See `./money.ts` — the client
 * formats for display and converts back on input, and never sends rupees.
 */

/** Pagination metadata, mirrored from the server's `PaginationMeta`. */
export const paginationMetaSchema = z.object({
  page: z.number().int().positive(),
  limit: z.number().int().positive(),
  total: z.number().int().nonnegative(),
  totalPages: z.number().int().positive(),
  hasMore: z.boolean(),
});

/** `paginatedSchema(productSchema)` -> schema for one page of products. */
export function paginatedSchema<TSchema extends z.ZodType>(item: TSchema) {
  return z.object({ items: z.array(item), meta: paginationMetaSchema });
}

export type PaginationMeta = z.infer<typeof paginationMetaSchema>;

/**
 * How an article is counted. Mirrors the server's `ProductUnit` exactly — a
 * unit the app has never heard of must fail loudly here rather than render as
 * an empty label next to a quantity.
 */
export const productUnitSchema = z.enum([
  'PIECE',
  'PAIR',
  'SET',
  'PACK',
  'BOX',
  'DOZEN',
  'KILOGRAM',
  'GRAM',
  'LITRE',
  'MILLILITRE',
  'METRE',
]);

export type ProductUnit = z.infer<typeof productUnitSchema>;

/** Short forms, for the places a unit sits beside a number. */
export const PRODUCT_UNIT_LABEL: Readonly<Record<ProductUnit, string>> = {
  PIECE: 'piece',
  PAIR: 'pair',
  SET: 'set',
  PACK: 'pack',
  BOX: 'box',
  DOZEN: 'dozen',
  KILOGRAM: 'kg',
  GRAM: 'g',
  LITRE: 'L',
  MILLILITRE: 'ml',
  METRE: 'm',
};

/** Offered in the create/edit form, commonest first. */
export const PRODUCT_UNIT_OPTIONS: readonly ProductUnit[] = [
  'PIECE',
  'PAIR',
  'SET',
  'PACK',
  'BOX',
  'DOZEN',
  'KILOGRAM',
  'GRAM',
  'LITRE',
  'MILLILITRE',
  'METRE',
];

export const categorySchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  description: z.string().optional(),
  isActive: z.boolean(),
  createdAt: z.string(),
});

export const brandSchema = categorySchema;

/** A brand or category as it appears nested inside a product. */
export const catalogRefSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  isActive: z.boolean(),
});

export const productImageSchema = z.object({
  url: z.string(),
  alt: z.string().optional(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

/**
 * `POST /products/image-uploads`: a signed ticket to send ONE photo straight to
 * image storage. `fields` go in the multipart body verbatim; `storageKey` goes
 * back to the API with the photo's URL.
 */
export const imageUploadTicketSchema = z.object({
  uploadUrl: z.string().min(1),
  fileField: z.string().min(1),
  fields: z.record(z.string(), z.string()),
  storageKey: z.string().min(1),
});

/** What image storage answers an upload with. Only the fields the app uses. */
export const uploadedImageSchema = z.object({
  secure_url: z.string().min(1),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
});

export const productVariantSchema = z.object({
  id: z.string().min(1),
  sku: z.string(),
  barcode: z.string().optional(),
  size: z.string().optional(),
  color: z.string().optional(),
  sizeType: sizeTypeSchema,
  sellingPriceOverridePaise: z.number().int().nonnegative().optional(),
  purchasePriceOverridePaise: z.number().int().nonnegative().optional(),
  /**
   * Override already applied by the server. Always use these rather than
   * computing `override ?? base` — one forgotten `??` is a wrong price on a
   * receipt, and the server is the single place that answer is decided.
   */
  effectiveSellingPricePaise: z.number().int().nonnegative(),
  effectivePurchasePricePaise: z.number().int().nonnegative(),
  isActive: z.boolean(),
});

/** A row in the product list. Carries no variants — only how many there are. */
export const productListItemSchema = z.object({
  id: z.string().min(1),
  articleNo: z.string(),
  articleName: z.string(),
  brand: catalogRefSchema.nullable(),
  category: catalogRefSchema.nullable(),
  baseSellingPricePaise: z.number().int().nonnegative(),
  unit: productUnitSchema,
  primaryImage: productImageSchema.nullable(),
  variantCount: z.number().int().nonnegative(),
  isActive: z.boolean(),
  createdAt: z.string(),
});

export const productDetailSchema = z.object({
  id: z.string().min(1),
  articleNo: z.string(),
  articleName: z.string(),
  description: z.string().optional(),
  brand: catalogRefSchema.nullable(),
  category: catalogRefSchema.nullable(),
  basePurchasePricePaise: z.number().int().nonnegative(),
  baseSellingPricePaise: z.number().int().nonnegative(),
  unit: productUnitSchema,
  images: z.array(productImageSchema),
  variants: z.array(productVariantSchema),
  isActive: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export type Category = z.infer<typeof categorySchema>;
export type Brand = z.infer<typeof brandSchema>;
export type CatalogRef = z.infer<typeof catalogRefSchema>;
export type ProductImage = z.infer<typeof productImageSchema>;
export type ImageUploadTicket = z.infer<typeof imageUploadTicketSchema>;

/** An image as sent to the API. `storageKey` only for a photo uploaded in this session. */
export interface ProductImageInput extends ProductImage {
  storageKey?: string;
}
export type ProductVariant = z.infer<typeof productVariantSchema>;
export type ProductListItem = z.infer<typeof productListItemSchema>;
export type ProductDetail = z.infer<typeof productDetailSchema>;

/**
 * How the product list may be sorted. Mirrors the server's closed set — a value
 * outside it is rejected there, so offering one here would only produce a 400.
 */
export const PRODUCT_SORTS = [
  'newest',
  'oldest',
  'name_asc',
  'name_desc',
  'price_asc',
  'price_desc',
] as const;

export type ProductSort = (typeof PRODUCT_SORTS)[number];

export const PRODUCT_SORT_LABEL: Readonly<Record<ProductSort, string>> = {
  newest: 'Newest first',
  oldest: 'Oldest first',
  name_asc: 'Name (A-Z)',
  name_desc: 'Name (Z-A)',
  price_asc: 'Price (low to high)',
  price_desc: 'Price (high to low)',
};

export const DEFAULT_PRODUCT_SORT: ProductSort = 'newest';

/**
 * The filters the list screen can apply. Held in component state rather than a
 * store — they belong to one screen and mean nothing outside it.
 */
export interface ProductFilters {
  search: string;
  categoryId: string | null;
  brandId: string | null;
  /** `null` means "any status", which is the default. */
  isActive: boolean | null;
  minPricePaise: number | null;
  maxPricePaise: number | null;
  /** Products with at least one variant of this size type; `null` is any. */
  sizeType: SizeType | null;
  sort: ProductSort;
}

export const EMPTY_PRODUCT_FILTERS: ProductFilters = {
  search: '',
  categoryId: null,
  brandId: null,
  isActive: null,
  minPricePaise: null,
  maxPricePaise: null,
  sizeType: null,
  sort: DEFAULT_PRODUCT_SORT,
};

/**
 * How many filters are applied, ignoring search and sort.
 *
 * Search has its own visible input and sort always has a value, so counting
 * them would leave the filter button permanently showing a badge.
 */
export function countActiveFilters(filters: ProductFilters): number {
  return [
    filters.categoryId,
    filters.brandId,
    filters.isActive,
    filters.minPricePaise,
    filters.maxPricePaise,
    filters.sizeType,
  ].filter((value) => value !== null).length;
}
