import { Transform, Type, type TransformFnParams } from 'class-transformer';
import {
  ArrayMaxSize,
  IsBoolean,
  IsEnum,
  IsInt,
  IsMongoId,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { MAX_PRICE_PAISE, MIN_PRICE_PAISE } from '@/common/money';
import { PageQueryDto, PaginationQueryDto } from '@/common/dto/pagination-query.dto';

import { ProductUnit } from '../enums/product-unit.enum';
import { SizeType } from '../enums/size-type.enum';
import {
  BRAND_DESCRIPTION_MAX_LENGTH,
  BRAND_NAME_MAX_LENGTH,
} from '../schemas/brand.schema';
import {
  CATEGORY_DESCRIPTION_MAX_LENGTH,
  CATEGORY_NAME_MAX_LENGTH,
} from '../schemas/category.schema';
import {
  BARCODE_MAX_LENGTH,
  BARCODE_PATTERN,
  SKU_MAX_LENGTH,
  normalizeVariantColor,
  normalizeVariantSize,
  SKU_PATTERN,
  VARIANT_ATTRIBUTE_MAX_LENGTH,
} from '../schemas/product-variant.schema';
import {
  ARTICLE_NAME_MAX_LENGTH,
  ARTICLE_NO_MAX_LENGTH,
  ARTICLE_NO_PATTERN,
  IMAGE_ALT_MAX_LENGTH,
  IMAGE_URL_MAX_LENGTH,
  MAX_PRODUCT_IMAGES,
  PRODUCT_DESCRIPTION_MAX_LENGTH,
} from '../schemas/product.schema';
import { BooleanQueryParam } from '@/common';

const MIN_NAME_LENGTH = 1;
const MAX_VARIANTS_PER_REQUEST = 100;
const MAX_SEARCH_LENGTH = 120;

const ARTICLE_NO_MESSAGE =
  'Article number must start with a letter or digit and contain only letters, digits, . _ / -';
const SKU_MESSAGE = 'SKU must start with a letter or digit and contain only letters, digits, . _ / -';
const BARCODE_MESSAGE = 'Barcode must be 6 to 64 digits.';

function trimmed({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/** Trims and uppercases — the normalisation identifiers are stored under. */
function identifier({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim().toUpperCase() : value;
}

/**
 * Maps an empty string to `undefined`.
 *
 * A cleared optional field on the client arrives as `''`, and storing that
 * would create a "present but blank" state distinct from absent — which for
 * `barcode` in particular would defeat the partial unique index.
 */
function optionalText({ value }: TransformFnParams): unknown {
  if (typeof value !== 'string') return value;
  const trimmedValue = value.trim();
  return trimmedValue === '' ? undefined : trimmedValue;
}

/** Size: canonical form, so validation and storage see the same value. */
function variantSize({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? normalizeVariantSize(value) : value;
}

function variantColor({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? normalizeVariantColor(value) : value;
}

function optionalIdentifier({ value }: TransformFnParams): unknown {
  if (typeof value !== 'string') return value;
  const trimmedValue = value.trim().toUpperCase();
  return trimmedValue === '' ? undefined : trimmedValue;
}


/* -------------------------------------------------------------------------- */
/* Categories and brands                                                      */
/* -------------------------------------------------------------------------- */

export class CreateCategoryDto {
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MinLength(MIN_NAME_LENGTH)
  @MaxLength(CATEGORY_NAME_MAX_LENGTH)
  name: string;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(CATEGORY_DESCRIPTION_MAX_LENGTH)
  description?: string;
}

/**
 * `isActive` is editable here rather than only through `PATCH /:id/status`.
 * The status route exists for the list screen's quick toggle; the edit form
 * naturally carries the field too, and refusing it there would be arbitrary.
 */
export class UpdateCategoryDto {
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(CATEGORY_NAME_MAX_LENGTH)
  name?: string;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(CATEGORY_DESCRIPTION_MAX_LENGTH)
  description?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateBrandDto {
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MinLength(MIN_NAME_LENGTH)
  @MaxLength(BRAND_NAME_MAX_LENGTH)
  name: string;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(BRAND_DESCRIPTION_MAX_LENGTH)
  description?: string;
}

export class UpdateBrandDto {
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(BRAND_NAME_MAX_LENGTH)
  name?: string;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(BRAND_DESCRIPTION_MAX_LENGTH)
  description?: string;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

/** Shared by the category and brand list endpoints — both are small, flat lists. */
export class CatalogTaxonomyQueryDto extends PaginationQueryDto {
  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(MAX_SEARCH_LENGTH)
  search?: string;

  @BooleanQueryParam()
  isActive?: boolean;
}

/** Body for every `PATCH /:id/status` route in the catalog. */
export class SetStatusDto {
  @IsBoolean()
  isActive: boolean;
}

/* -------------------------------------------------------------------------- */
/* Products                                                                   */
/* -------------------------------------------------------------------------- */

export class ProductImageDto {
  /**
   * `require_tld: false` so a development host like `http://192.168.0.58:3000`
   * is accepted. The production storage provider will hand back a real domain.
   */
  @Transform(trimmed)
  @IsUrl({ require_tld: false, protocols: ['http', 'https'] })
  @MaxLength(IMAGE_URL_MAX_LENGTH)
  url: string;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(IMAGE_ALT_MAX_LENGTH)
  alt?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  width?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  height?: number;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(IMAGE_URL_MAX_LENGTH)
  storageKey?: string;
}

/**
 * Fields every variant payload shares, all optional. Create and update differ
 * only in which of the identity fields are required.
 */
abstract class VariantFieldsDto {
  @IsOptional()
  @Transform(optionalIdentifier)
  @IsString()
  @MaxLength(SKU_MAX_LENGTH)
  @Matches(SKU_PATTERN, { message: SKU_MESSAGE })
  sku?: string;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(BARCODE_MAX_LENGTH)
  @Matches(BARCODE_PATTERN, { message: BARCODE_MESSAGE })
  barcode?: string;

  /** BIG (default) or SMALL. Part of the variant's identity with size and colour. */
  @IsOptional()
  @IsEnum(SizeType)
  sizeType?: SizeType;

  /** INTEGER PAISE. Absent means "inherit the product's base price". */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_PRICE_PAISE)
  @Max(MAX_PRICE_PAISE)
  sellingPriceOverridePaise?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_PRICE_PAISE)
  @Max(MAX_PRICE_PAISE)
  purchasePriceOverridePaise?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

/**
 * A NEW variant — supplied with its product, or added to one later.
 *
 * `size` and `color` are required: for footwear they are what a variant IS, and
 * `size + color + sizeType` is unique per product. Both are normalised before
 * validation (size UPPERCASE, colour Title Case), so "black " and "Black" are
 * the same colour.
 *
 * `sku` is optional even though the stored field is required: the service
 * generates one from the article number and attributes when it is omitted.
 */
export class VariantInputDto extends VariantFieldsDto {
  @Transform(variantSize)
  @IsString()
  @IsNotEmpty({ message: 'Size is required.' })
  @MaxLength(VARIANT_ATTRIBUTE_MAX_LENGTH)
  size: string;

  @Transform(variantColor)
  @IsString()
  @IsNotEmpty({ message: 'Colour is required.' })
  @MaxLength(VARIANT_ATTRIBUTE_MAX_LENGTH)
  color: string;
}

export class CreateProductDto {
  @Transform(identifier)
  @IsString()
  @IsNotEmpty()
  @MaxLength(ARTICLE_NO_MAX_LENGTH)
  @Matches(ARTICLE_NO_PATTERN, { message: ARTICLE_NO_MESSAGE })
  articleNo: string;

  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(ARTICLE_NAME_MAX_LENGTH)
  articleName: string;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(PRODUCT_DESCRIPTION_MAX_LENGTH)
  description?: string;

  /**
   * An id from the CALLER'S company or nothing. `@IsMongoId` only proves the
   * shape — ProductsService re-reads both references scoped to the active
   * company, which is what actually stops a product pointing at another
   * tenant's brand.
   */
  @IsMongoId()
  brand: string;

  @IsMongoId()
  category: string;

  /** INTEGER PAISE. See `common/money.ts`. */
  @Type(() => Number)
  @IsInt()
  @Min(MIN_PRICE_PAISE)
  @Max(MAX_PRICE_PAISE)
  basePurchasePricePaise: number;

  @Type(() => Number)
  @IsInt()
  @Min(MIN_PRICE_PAISE)
  @Max(MAX_PRICE_PAISE)
  baseSellingPricePaise: number;

  @IsEnum(ProductUnit)
  unit: ProductUnit;

  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => ProductImageDto)
  @ArrayMaxSize(MAX_PRODUCT_IMAGES)
  images?: ProductImageDto[];

  /**
   * Created with the product, in one request. A product whose variants had to
   * be added afterwards would be briefly unsellable, and the mobile form builds
   * the whole thing before saving.
   */
  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => VariantInputDto)
  @ArrayMaxSize(MAX_VARIANTS_PER_REQUEST)
  variants?: VariantInputDto[];

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

/**
 * Editing a product. Variants are deliberately ABSENT.
 *
 * Accepting a variant array here would make the field mean "replace them all",
 * and a client that sent a partial list would silently destroy the rest —
 * along with the stable ids Phase 5's stock records point at. Variants are
 * managed one at a time through their own routes.
 */
export class UpdateProductDto {
  @IsOptional()
  @Transform(identifier)
  @IsString()
  @IsNotEmpty()
  @MaxLength(ARTICLE_NO_MAX_LENGTH)
  @Matches(ARTICLE_NO_PATTERN, { message: ARTICLE_NO_MESSAGE })
  articleNo?: string;

  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(ARTICLE_NAME_MAX_LENGTH)
  articleName?: string;

  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(PRODUCT_DESCRIPTION_MAX_LENGTH)
  description?: string;

  @IsOptional()
  @IsMongoId()
  brand?: string;

  @IsOptional()
  @IsMongoId()
  category?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_PRICE_PAISE)
  @Max(MAX_PRICE_PAISE)
  basePurchasePricePaise?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_PRICE_PAISE)
  @Max(MAX_PRICE_PAISE)
  baseSellingPricePaise?: number;

  @IsOptional()
  @IsEnum(ProductUnit)
  unit?: ProductUnit;

  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => ProductImageDto)
  @ArrayMaxSize(MAX_PRODUCT_IMAGES)
  images?: ProductImageDto[];

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

/** Adding or editing one variant of an existing product. */
export class CreateVariantDto extends VariantInputDto {}

/**
 * Editing a variant: every field optional. The service still refuses an edit
 * that leaves the variant without a size or colour, which is how a legacy
 * variant gets completed the first time somebody touches it.
 */
export class UpdateVariantDto extends VariantFieldsDto {
  @IsOptional()
  @Transform(variantSize)
  @IsString()
  @IsNotEmpty({ message: 'Size cannot be blank.' })
  @MaxLength(VARIANT_ATTRIBUTE_MAX_LENGTH)
  size?: string;

  @IsOptional()
  @Transform(variantColor)
  @IsString()
  @IsNotEmpty({ message: 'Colour cannot be blank.' })
  @MaxLength(VARIANT_ATTRIBUTE_MAX_LENGTH)
  color?: string;
}

/**
 * The barcode in `GET /products/barcode/:barcode` (Phase 9).
 *
 * A CLASS RATHER THAN A BARE `@Param('barcode') barcode: string`, because a
 * bare string param is not validated by anything. The global ValidationPipe
 * runs on a parameter whose declared type is a class, so declaring one here is
 * what puts the scanner's input through the SAME rules as a barcode typed into
 * the variant form — `BARCODE_PATTERN`, one definition, imported from the
 * schema. A second regex written into a controller would be a second thing to
 * keep in step.
 *
 * That matters more than usual for this route. The value arrives from a camera
 * pointed at whatever somebody put in front of it, so it is untrusted input in
 * the strongest sense, and it is interpolated into a database query. The
 * pattern admits digits only, which is what makes a rejection here cheap and a
 * query operator unrepresentable: `$ne` cannot survive `^\d{6,64}$`, and an
 * Express path segment is a string in the first place. The length ceiling
 * bounds the work before any of it reaches Mongo.
 *
 * `@Transform(trimmed)` and NOT `optionalText` — the parameter is required, so
 * collapsing a blank one to `undefined` would produce "barcode must be a
 * string" instead of the message that names the real rule.
 */
export class BarcodeParamDto {
  @Transform(trimmed)
  @IsString()
  @IsNotEmpty()
  @MaxLength(BARCODE_MAX_LENGTH)
  @Matches(BARCODE_PATTERN, { message: BARCODE_MESSAGE })
  barcode: string;
}

/**
 * How the product list may be sorted.
 *
 * An enum rather than a free string: the value is looked up in an allowlist
 * before it reaches the database, so a caller can neither sort by an unexposed
 * field nor smuggle an operator into the sort specification.
 */
export enum ProductSort {
  NEWEST = 'newest',
  OLDEST = 'oldest',
  NAME_ASC = 'name_asc',
  NAME_DESC = 'name_desc',
  PRICE_ASC = 'price_asc',
  PRICE_DESC = 'price_desc',
}

export class ProductQueryDto extends PageQueryDto {
  /**
   * Matched against article number, article name, and the SKUs and barcodes of
   * the company's variants. See `ProductsService.list`.
   */
  @IsOptional()
  @Transform(optionalText)
  @IsString()
  @MaxLength(MAX_SEARCH_LENGTH)
  search?: string;

  @IsOptional()
  @IsMongoId()
  category?: string;

  @IsOptional()
  @IsMongoId()
  brand?: string;

  @BooleanQueryParam()
  isActive?: boolean;

  /** Products with at least one variant of this size type. */
  @IsOptional()
  @IsEnum(SizeType)
  sizeType?: SizeType;

  /** INTEGER PAISE, inclusive, against the base selling price. */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_PRICE_PAISE)
  @Max(MAX_PRICE_PAISE)
  minPricePaise?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_PRICE_PAISE)
  @Max(MAX_PRICE_PAISE)
  maxPricePaise?: number;

  /**
   * Extends PageQueryDto rather than PaginationQueryDto so this closed set
   * REPLACES the generic free-text sort instead of shadowing it. There is no
   * separate `order`: each option already encodes its direction, which avoids
   * the contradiction of `sort=newest&order=asc`.
   */
  @IsOptional()
  @IsEnum(ProductSort)
  sort?: ProductSort;
}
