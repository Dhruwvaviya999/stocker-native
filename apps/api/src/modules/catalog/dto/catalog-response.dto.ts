import type { ProductUnit } from '../enums/product-unit.enum';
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

export interface ProductVariantView {
  id: string;
  sku: string;
  barcode?: string;
  size?: string;
  color?: string;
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
