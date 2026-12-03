import type { ProductUnit } from '../enums/product-unit.enum';
import { SizeType } from '../enums/size-type.enum';
import type { BrandDocument } from '../schemas/brand.schema';
import type { CategoryDocument } from '../schemas/category.schema';
import type { ProductVariantDocument } from '../schemas/product-variant.schema';
import type { ProductDocument } from '../schemas/product.schema';

/**
 * Outbound shapes for the catalog.
 *
 * Type-only, and every projection is an explicit field-by-field copy rather
 * than a spread — a column added to a schema later is invisible to clients
 * until somebody deliberately lists it here. `company` is never among them:
 * a client already knows which company it is in, and echoing the id back only
 * invites treating it as an input.
 */

export interface CategoryView {
  id: string;
  name: string;
  description?: string;
  isActive: boolean;
  createdAt: string;
}

export interface BrandView {
  id: string;
  name: string;
  description?: string;
  isActive: boolean;
  createdAt: string;
}

export interface ProductImageView {
  url: string;
  alt?: string;
  width?: number;
  height?: number;
}

/**
 * `POST /products/image-uploads`: what a client needs to send ONE photo
 * straight to image storage.
 */
export interface ImageUploadTicketView {
  /** POST the photo here as multipart/form-data. */
  uploadUrl: string;
  /** The multipart field the file goes in. */
  fileField: string;
  /** Sent alongside the file, verbatim. Signed: altering any of them fails the upload. */
  fields: Record<string, string>;
  /** Send back as the image's `storageKey` when saving the product. */
  storageKey: string;
}

export interface ProductVariantView {
  id: string;
  sku: string;
  barcode?: string;
  size?: string;
  color?: string;
  /** BIG or SMALL. A legacy variant without one reads as BIG. */
  sizeType: SizeType;
  /** Absent means "inherits the product's base price". */
  sellingPriceOverridePaise?: number;
  purchasePriceOverridePaise?: number;
  /**
   * What this variant actually costs and sells for, override applied.
   *
   * Resolved server-side so every client agrees on the answer. A mobile app
   * computing `override ?? base` itself would be one forgotten `??` away from
   * showing the wrong price on a receipt.
   */
  effectiveSellingPricePaise: number;
  effectivePurchasePricePaise: number;
  isActive: boolean;
}

/** A brand or category as it appears nested inside a product. */
export interface CatalogRefView {
  id: string;
  name: string;
  isActive: boolean;
}

/**
 * A product in a LIST.
 *
 * Carries the first image and a variant count rather than the variants
 * themselves — a list of 20 products with 40 variants each is 800 rows the
 * screen never renders. The detail view fetches them.
 */
export interface ProductListItemView {
  id: string;
  articleNo: string;
  articleName: string;
  brand: CatalogRefView | null;
  category: CatalogRefView | null;
  baseSellingPricePaise: number;
  unit: ProductUnit;
  primaryImage: ProductImageView | null;
  variantCount: number;
  isActive: boolean;
  createdAt: string;
}

/** A product on its own screen: everything, variants included. */
export interface ProductDetailView {
  id: string;
  articleNo: string;
  articleName: string;
  description?: string;
  brand: CatalogRefView | null;
  category: CatalogRefView | null;
  basePurchasePricePaise: number;
  baseSellingPricePaise: number;
  unit: ProductUnit;
  images: ProductImageView[];
  variants: ProductVariantView[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export function toCategoryView(category: CategoryDocument): CategoryView {
  const view: CategoryView = {
    id: category._id.toString(),
    name: category.name,
    isActive: category.isActive,
    createdAt: category.createdAt.toISOString(),
  };
  if (category.description !== undefined) {
    view.description = category.description;
  }
  return view;
}

export function toBrandView(brand: BrandDocument): BrandView {
  const view: BrandView = {
    id: brand._id.toString(),
    name: brand.name,
    isActive: brand.isActive,
    createdAt: brand.createdAt.toISOString(),
  };
  if (brand.description !== undefined) {
    view.description = brand.description;
  }
  return view;
}

export function toCatalogRefView(
  entity: BrandDocument | CategoryDocument | null | undefined,
): CatalogRefView | null {
  if (entity === null || entity === undefined) {
    return null;
  }
  return { id: entity._id.toString(), name: entity.name, isActive: entity.isActive };
}

export interface ProductBasePrices {
  basePurchasePricePaise: number;
  baseSellingPricePaise: number;
}

export function toProductVariantView(
  variant: ProductVariantDocument,
  base: ProductBasePrices,
): ProductVariantView {
  const view: ProductVariantView = {
    id: variant._id.toString(),
    sku: variant.sku,
    sizeType: variant.sizeType ?? SizeType.BIG,
    effectiveSellingPricePaise:
      variant.sellingPriceOverridePaise ?? base.baseSellingPricePaise,
    effectivePurchasePricePaise:
      variant.purchasePriceOverridePaise ?? base.basePurchasePricePaise,
    isActive: variant.isActive,
  };

  if (variant.barcode !== undefined) view.barcode = variant.barcode;
  if (variant.size !== undefined) view.size = variant.size;
  if (variant.color !== undefined) view.color = variant.color;
  if (variant.sellingPriceOverridePaise !== undefined) {
    view.sellingPriceOverridePaise = variant.sellingPriceOverridePaise;
  }
  if (variant.purchasePriceOverridePaise !== undefined) {
    view.purchasePriceOverridePaise = variant.purchasePriceOverridePaise;
  }

  return view;
}

function toImageView(image: ProductDocument['images'][number]): ProductImageView {
  const view: ProductImageView = { url: image.url };
  if (image.alt !== undefined) view.alt = image.alt;
  if (image.width !== undefined) view.width = image.width;
  if (image.height !== undefined) view.height = image.height;
  // `storageKey` is deliberately not published — it is a provider-internal
  // handle, and a client that started using it would couple to the provider.
  return view;
}

export interface ProductListItemInput {
  product: ProductDocument;
  brand: BrandDocument | null;
  category: CategoryDocument | null;
  variantCount: number;
}

export function toProductListItemView({
  product,
  brand,
  category,
  variantCount,
}: ProductListItemInput): ProductListItemView {
  return {
    id: product._id.toString(),
    articleNo: product.articleNo,
    articleName: product.articleName,
    brand: toCatalogRefView(brand),
    category: toCatalogRefView(category),
    baseSellingPricePaise: product.baseSellingPricePaise,
    unit: product.unit,
    primaryImage: product.images.length > 0 ? toImageView(product.images[0]!) : null,
    variantCount,
    isActive: product.isActive,
    createdAt: product.createdAt.toISOString(),
  };
}

export interface ProductDetailInput {
  product: ProductDocument;
  brand: BrandDocument | null;
  category: CategoryDocument | null;
  variants: ProductVariantDocument[];
}

export function toProductDetailView({
  product,
  brand,
  category,
  variants,
}: ProductDetailInput): ProductDetailView {
  const base: ProductBasePrices = {
    basePurchasePricePaise: product.basePurchasePricePaise,
    baseSellingPricePaise: product.baseSellingPricePaise,
  };

  const view: ProductDetailView = {
    id: product._id.toString(),
    articleNo: product.articleNo,
    articleName: product.articleName,
    brand: toCatalogRefView(brand),
    category: toCatalogRefView(category),
    basePurchasePricePaise: product.basePurchasePricePaise,
    baseSellingPricePaise: product.baseSellingPricePaise,
    unit: product.unit,
    images: product.images.map(toImageView),
    variants: variants.map((variant) => toProductVariantView(variant, base)),
    isActive: product.isActive,
    createdAt: product.createdAt.toISOString(),
    updatedAt: product.updatedAt.toISOString(),
  };

  if (product.description !== undefined) {
    view.description = product.description;
  }

  return view;
}

/* -------------------------------------------------------------------------- */
/* Barcode lookup (Phase 9)                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The variant half of a barcode lookup.
 *
 * `barcode` is REQUIRED here alone, unlike {@link ProductVariantView} where it
 * is optional — a variant reached BY its barcode necessarily has one, and
 * making the client re-check for a field that cannot be absent would invite a
 * fallback branch that can never run.
 *
 * Deliberately carries the EFFECTIVE prices and not the overrides: a scanner
 * needs the number to put on a line, and `override ?? base` computed on a
 * phone is a second place for a price to be wrong. See the note on
 * {@link ProductVariantView.effectiveSellingPricePaise}.
 */
export interface BarcodeVariantView {
  id: string;
  sku: string;
  barcode: string;
  size?: string;
  color?: string;
  /** BIG or SMALL. A legacy variant without one reads as BIG. */
  sizeType: SizeType;
  effectiveSellingPricePaise: number;
  effectivePurchasePricePaise: number;
  isActive: boolean;
}

/**
 * The product half of a barcode lookup.
 *
 * SMALLER THAN {@link ProductDetailView} on purpose. Brand and category are
 * absent because resolving them is two more queries for two names nothing on
 * the scan screen acts on — the scanner exists to identify an item and move
 * stock, and a lookup that takes four round trips is a lookup somebody stops
 * using. `description` and the full image list are absent for the same reason.
 */
export interface BarcodeProductView {
  id: string;
  articleNo: string;
  articleName: string;
  unit: ProductUnit;
  primaryImage: ProductImageView | null;
  isActive: boolean;
}

/**
 * What `GET /products/barcode/:barcode` answers with.
 *
 * BOTH `isActive` FLAGS ARE PUBLISHED, and the lookup succeeds even when they
 * are false. A barcode that resolves to a retired variant is a real and useful
 * answer — "this is the discontinued black size 9" is what somebody holding
 * the box needs to hear, and reporting it as "not found" would send them
 * looking for a catalog entry that exists. The client disables the operational
 * actions; the server refuses them independently.
 *
 * There is no stock figure here. Availability belongs to the inventory module,
 * is gated by `inventory:read` rather than `product:read`, and must never be
 * served from a cache — the scan-result screen fetches it separately from
 * `GET /inventory/variants/:variantId/positions`.
 */
export interface BarcodeLookupView {
  variant: BarcodeVariantView;
  product: BarcodeProductView;
}

export interface BarcodeLookupInput {
  product: ProductDocument;
  variant: ProductVariantDocument;
}

export function toBarcodeLookupView({
  product,
  variant,
}: BarcodeLookupInput): BarcodeLookupView {
  const base: ProductBasePrices = {
    basePurchasePricePaise: product.basePurchasePricePaise,
    baseSellingPricePaise: product.baseSellingPricePaise,
  };

  const variantView: BarcodeVariantView = {
    id: variant._id.toString(),
    sku: variant.sku,
    sizeType: variant.sizeType ?? SizeType.BIG,
    // Non-null by construction: the query that found this document matched on
    // `barcode` being a string, so the field is present. The fallback keeps the
    // mapper total rather than asserting, and can only be reached by calling it
    // with a variant that was not found this way.
    barcode: variant.barcode ?? '',
    effectiveSellingPricePaise:
      variant.sellingPriceOverridePaise ?? base.baseSellingPricePaise,
    effectivePurchasePricePaise:
      variant.purchasePriceOverridePaise ?? base.basePurchasePricePaise,
    isActive: variant.isActive,
  };

  if (variant.size !== undefined) variantView.size = variant.size;
  if (variant.color !== undefined) variantView.color = variant.color;

  const firstImage = product.images[0];

  return {
    variant: variantView,
    product: {
      id: product._id.toString(),
      articleNo: product.articleNo,
      articleName: product.articleName,
      unit: product.unit,
      primaryImage: firstImage === undefined ? null : toImageView(firstImage),
      isActive: product.isActive,
    },
  };
}
