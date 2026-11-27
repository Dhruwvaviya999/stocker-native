import { HttpStatus, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type QueryFilter } from 'mongoose';

import {
  AppException,
  containsIgnoreCase,
  ErrorCode,
  paginate,
  type PaginatedResult,
} from '@/common';
import {
  AuditService,
  auditText,
  fieldsChanged,
  type AuditActor,
} from '@/modules/audit/audit.service';
import { AuditAction } from '@/modules/audit/enums/audit-action.enum';
import { AuditTargetType } from '@/modules/audit/enums/audit-target.enum';
import type { CompanyContext } from '@/modules/authz/authz.types';

import { BrandsService } from './brands.service';
import { CategoriesService } from './categories.service';
import {
  ProductSort,
  type CreateProductDto,
  type CreateVariantDto,
  type ProductImageDto,
  type ProductQueryDto,
  type UpdateProductDto,
  type UpdateVariantDto,
  type VariantInputDto,
} from './dto/catalog-request.dto';
import {
  toBarcodeLookupView,
  toProductDetailView,
  toProductListItemView,
  type BarcodeLookupView,
  type ProductDetailView,
  type ProductListItemView,
} from './dto/catalog-response.dto';
import { DEFAULT_SIZE_TYPE, SizeType } from './enums/size-type.enum';
import { Brand, type BrandDocument } from './schemas/brand.schema';
import { Category, type CategoryDocument } from './schemas/category.schema';
import {
  ProductVariant,
  type ProductVariantDocument,
} from './schemas/product-variant.schema';
import { Product, type ProductDocument, type ProductImage } from './schemas/product.schema';

const DUPLICATE_KEY_ERROR_CODE = 11000;

/**
 * Clients are never shown `storageKey`, so an edit that sends back the images
 * it was given would erase the storage handle of every image it kept. The
 * handle is carried over, by URL, from what is stored.
 */
function withStoredKeys(
  stored: readonly ProductImage[],
  incoming: readonly ProductImageDto[],
): ProductImage[] {
  const keys = new Map<string, string>();
  for (const image of stored) {
    if (image.storageKey !== undefined) keys.set(image.url, image.storageKey);
  }
  return incoming.map((image) => {
    const storageKey = image.storageKey ?? keys.get(image.url);
    return storageKey === undefined ? { ...image } : { ...image, storageKey };
  });
}

const PRODUCT_NOT_FOUND_MESSAGE = 'Product not found.';
const VARIANT_NOT_FOUND_MESSAGE = 'Variant not found on this product.';
const BARCODE_NOT_FOUND_MESSAGE = 'No product in this company carries that barcode.';
const ARTICLE_NO_EXISTS_MESSAGE = 'A product with this article number already exists.';
const SKU_EXISTS_MESSAGE = 'A variant with this SKU already exists.';
const BARCODE_EXISTS_MESSAGE = 'A variant with this barcode already exists.';
const VARIANT_EXISTS_MESSAGE =
  'This product already has a variant with that size, colour and size type.';
const VARIANT_IDENTITY_REQUIRED_MESSAGE = 'Size and colour are required for every variant.';
const PRICE_RANGE_MESSAGE = 'The minimum price cannot be greater than the maximum price.';

/**
 * Ceiling on how many ids a search may resolve on each side.
 *
 * These ids go into an `$in` on the product query, so an unbounded resolution
 * here is an unbounded query there — see `buildSearchClauses`. Two hundred is
 * far more than any page of results needs and far less than a one-letter search
 * across a large catalog would otherwise produce.
 */
const MAX_SEARCH_MATCHES = 200;

/**
 * Sort options, resolved through this map rather than interpolated.
 *
 * `_id` is the tiebreaker on every one of them. Without it, two products with
 * the same name or the same price can come back in a different order on each
 * request, and a paginated list will then show one of them twice and skip the
 * other. Deterministic ordering is a correctness requirement for pagination,
 * not a nicety.
 */
const SORT_SPECS: Readonly<Record<ProductSort, Record<string, 1 | -1>>> = {
  [ProductSort.NEWEST]: { createdAt: -1, _id: -1 },
  [ProductSort.OLDEST]: { createdAt: 1, _id: 1 },
  [ProductSort.NAME_ASC]: { articleName: 1, _id: 1 },
  [ProductSort.NAME_DESC]: { articleName: -1, _id: -1 },
  [ProductSort.PRICE_ASC]: { baseSellingPricePaise: 1, _id: 1 },
  [ProductSort.PRICE_DESC]: { baseSellingPricePaise: -1, _id: -1 },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isDuplicateKeyError(value: unknown): boolean {
  return isRecord(value) && value['code'] === DUPLICATE_KEY_ERROR_CODE;
}

/** Which unique index a duplicate-key error came from, so the message can say. */
function duplicateKeyFields(error: unknown): string[] {
  if (!isRecord(error)) return [];
  const pattern = error['keyPattern'];
  return isRecord(pattern) ? Object.keys(pattern) : [];
}

function variantExists(): AppException {
  return new AppException(
    ErrorCode.VARIANT_ALREADY_EXISTS,
    VARIANT_EXISTS_MESSAGE,
    HttpStatus.CONFLICT,
  );
}

/** The identity triple as one comparable key. Inputs are already normalised. */
function identityKey(size: string, color: string, sizeType: SizeType): string {
  return `${size}|${color}|${sizeType}`;
}

function productNotFound(): AppException {
  return new AppException(
    ErrorCode.PRODUCT_NOT_FOUND,
    PRODUCT_NOT_FOUND_MESSAGE,
    HttpStatus.NOT_FOUND,
  );
}

function variantNotFound(): AppException {
  return new AppException(
    ErrorCode.VARIANT_NOT_FOUND,
    VARIANT_NOT_FOUND_MESSAGE,
    HttpStatus.NOT_FOUND,
  );
}

/**
 * The single answer for "that barcode resolves to nothing here".
 *
 * ONE ERROR FOR TWO CAUSES, deliberately. A barcode that does not exist and a
 * barcode that belongs to another company produce the identical code, status
 * and message, because the lookup is company-scoped and a foreign barcode is
 * simply not found. Distinguishing them would turn the endpoint into an
 * existence oracle: anyone with a login could walk the GS1 space and learn
 * which codes some other tenant stocks.
 *
 * It reuses `VARIANT_NOT_FOUND` rather than adding a barcode-specific member.
 * The client already has a message for it, and the fact being reported really
 * is "no variant" — the barcode is only how it was asked for.
 */
function barcodeNotFound(): AppException {
  return new AppException(
    ErrorCode.VARIANT_NOT_FOUND,
    BARCODE_NOT_FOUND_MESSAGE,
    HttpStatus.NOT_FOUND,
  );
}

/**
 * Normalises free text into an SKU fragment: `"Dark Blue"` -> `"DARK-BLUE"`.
 * Empty once stripped means the fragment is skipped entirely.
 */
function skuFragment(value: string | undefined): string {
  if (value === undefined) return '';
  return value
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * The catalog: products and their variants, scoped to one company.
 *
 * EVERY method takes a verified {@link CompanyContext} and filters on it. There
 * is no method that accepts a bare company id, so a caller cannot reach another
 * tenant's catalog even by mistake — the only way to obtain a context is to
 * pass CompanyContextGuard. See `docs/tenancy.md`.
 */
@Injectable()
export class ProductsService {
  constructor(
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(Brand.name)
    private readonly brandModel: Model<BrandDocument>,
    @InjectModel(Category.name)
    private readonly categoryModel: Model<CategoryDocument>,
    private readonly audit: AuditService,
    private readonly categoriesService: CategoriesService,
    private readonly brandsService: BrandsService,
  ) {}

  /* ---------------------------------------------------------------------- */
  /* Create                                                                 */
  /* ---------------------------------------------------------------------- */

  /**
   * Creates a product and its variants.
   *
   * NOT TRANSACTIONAL — a standalone mongod has none, and requiring a replica
   * set to add a product would be a heavy dependency. Instead the variants are
   * validated for collisions BEFORE anything is written, and if a write still
   * fails (a concurrent request took the SKU in between) everything created so
   * far is removed again. The compensating delete is safe precisely because
   * nothing else can reference these documents yet.
   */
  async create(
    context: CompanyContext,
    actor: AuditActor,
    dto: CreateProductDto,
  ): Promise<ProductDetailView> {
    // Both references are re-read scoped to the caller's company. This is what
    // stops a product in company A pointing at company B's brand: the id is
    // simply not found in this tenant, whatever the client claimed.
    const [category, brand] = await Promise.all([
      this.categoriesService.findActiveOrThrow(context, dto.category),
      this.brandsService.findActiveOrThrow(context, dto.brand),
    ]);

    const company = new Types.ObjectId(context.id);
    const variantInputs = dto.variants ?? [];
    const skus = this.assignSkus(dto.articleNo, variantInputs);

    this.assertNoDuplicateIdentities(variantInputs);
    await this.assertVariantIdentifiersFree(company, skus, variantInputs);

    let product: ProductDocument;
    try {
      product = await this.productModel.create({
        company,
        articleNo: dto.articleNo,
        articleName: dto.articleName,
        ...(dto.description === undefined ? {} : { description: dto.description }),
        brand: brand._id,
        category: category._id,
        basePurchasePricePaise: dto.basePurchasePricePaise,
        baseSellingPricePaise: dto.baseSellingPricePaise,
        unit: dto.unit,
        images: dto.images ?? [],
        isActive: dto.isActive ?? true,
      });
    } catch (error: unknown) {
      throw this.translateProductWriteError(error);
    }

    let variants: ProductVariantDocument[] = [];
    try {
      variants = await this.createVariantDocuments(company, product._id, variantInputs, skus);
    } catch (error: unknown) {
      // Undo the product so a failed create leaves nothing behind. Its variants
      // are removed too, in case some landed before the collision.
      await this.variantModel.deleteMany({ product: product._id }).exec();
      await this.productModel.deleteOne({ _id: product._id }).exec();
      throw this.translateVariantWriteError(error);
    }

    /*
     * ONE record for the product, not one plus one per variant.
     *
     * Creating a product with three variants is a single act by a single person
     * — section 53's "one business event, one audit event". The variant count
     * is in the metadata for anyone who needs it, and the variants themselves
     * are on the product. `VARIANT_CREATED` is reserved for adding a variant to
     * a product that already existed, which is genuinely a separate decision.
     */
    await this.audit.record(context, actor, {
      action: AuditAction.PRODUCT_CREATED,
      targetType: AuditTargetType.PRODUCT,
      targetId: product._id,
      summary: `Created product ${auditText(product.articleName)} (${auditText(product.articleNo, 32)})`,
      metadata: {
        articleNo: product.articleNo,
        articleName: product.articleName,
        variantCount: variants.length,
      },
    });

    return toProductDetailView({ product, brand, category, variants });
  }

  /* ---------------------------------------------------------------------- */
  /* Read                                                                   */
  /* ---------------------------------------------------------------------- */

  async list(
    context: CompanyContext,
    query: ProductQueryDto,
  ): Promise<PaginatedResult<ProductListItemView>> {
    if (
      query.minPricePaise !== undefined &&
      query.maxPricePaise !== undefined &&
      query.minPricePaise > query.maxPricePaise
    ) {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        PRICE_RANGE_MESSAGE,
        HttpStatus.BAD_REQUEST,
      );
    }

    const filter = await this.buildProductFilter(context, query);
    const sort = SORT_SPECS[query.sort ?? ProductSort.NEWEST];

    const [products, total] = await Promise.all([
      this.productModel.find(filter).sort(sort).skip(query.skip).limit(query.limit).exec(),
      this.productModel.countDocuments(filter).exec(),
    ]);

    const items = await this.decorateListItems(products);
    return paginate(items, total, query);
  }

  async findDetail(context: CompanyContext, productId: string): Promise<ProductDetailView> {
    const product = await this.findProductOrThrow(context, productId);

    const [brand, category, variants] = await Promise.all([
      this.brandModel.findOne({ _id: product.brand, company: product.company }).exec(),
      this.categoryModel.findOne({ _id: product.category, company: product.company }).exec(),
      this.variantModel.find({ product: product._id }).sort({ createdAt: 1, _id: 1 }).exec(),
    ]);

    return toProductDetailView({ product, brand, category, variants });
  }

  /**
   * Resolves a scanned barcode to exactly one variant, in this company.
   *
   * TWO QUERIES, both indexed, and no aggregation. This is the one read in the
   * catalog that somebody stands still waiting for, with a phone held over a
   * box, so it is written to be the cheapest thing the module does.
   *
   * ── The `$type` clause is not decoration ────────────────────────────────
   *
   * The uniqueness index is PARTIAL:
   *
   *   { company: 1, barcode: 1 }  partialFilterExpression: { barcode: { $type: 'string' } }
   *
   * MongoDB will only use a partial index when it can prove the query matches
   * nothing outside it, and it does NOT infer that from an equality predicate
   * alone. Written the obvious way — `{ company, barcode }` — the planner
   * silently declines this index and falls back to `{ company: 1, sku: 1 }`,
   * scanning every variant in the company to find one document. Measured on a
   * 3,000-variant collection: 1,500 keys and 1,500 documents examined, versus
   * 1 and 1 with the clause below. Nothing errors; it is simply slow, and gets
   * slower as the catalog grows.
   *
   * Repeating the partial filter in the predicate is what makes the index
   * eligible. `{ $exists: true }` does NOT work — it was tried. An e2e test
   * asserts the winning plan, because this is the kind of regression that
   * passes every functional test.
   *
   * ── What it does not filter on ──────────────────────────────────────────
   *
   * NOT `isActive`. A barcode on a retired variant still identifies it, and
   * answering "not found" would send somebody looking for a catalog entry that
   * exists. The view reports both active flags and the caller decides; the
   * inventory and sales modules refuse the operations independently.
   */
  async findByBarcode(context: CompanyContext, barcode: string): Promise<BarcodeLookupView> {
    const variant = await this.variantModel
      .findOne({
        company: new Types.ObjectId(context.id),
        barcode: { $eq: barcode, $type: 'string' },
      })
      .exec();

    if (variant === null) {
      throw barcodeNotFound();
    }

    // Scoped to the variant's own company as well as its id. The variant was
    // already found in this tenant, so this cannot cross a boundary — it is
    // written this way so the pairing stays true if the parent lookup is ever
    // moved or reused.
    const product = await this.productModel
      .findOne({ _id: variant.product, company: variant.company })
      .exec();

    // A variant whose product has been removed is not a state the catalog can
    // reach — nothing deletes a product — so this is a corrupted-data guard
    // rather than a flow. It reads as "not found" because that is what the
    // person holding the box needs to be told.
    if (product === null) {
      throw barcodeNotFound();
    }

    return toBarcodeLookupView({ product, variant });
  }

  /* ---------------------------------------------------------------------- */
  /* Update                                                                 */
  /* ---------------------------------------------------------------------- */

  async update(
    context: CompanyContext,
    actor: AuditActor,
    productId: string,
    dto: UpdateProductDto,
  ): Promise<ProductDetailView> {
    const product = await this.findProductOrThrow(context, productId);

    /*
     * WHICH FIELDS CHANGED, by name — section 25.
     *
     * Not the values. A product carries a description, image URLs and two
     * prices, and copying every version of all of them into the audit trail
     * would make this collection a slow, duplicated copy of the catalog. The
     * question an audit answers is "who touched the price", and the field name
     * answers it; the price itself is on the product, with its own history of
     * who touched it here.
     *
     * Compared against the STORED values, so a PATCH that resends what is
     * already there records nothing.
     */
    const changed = fieldsChanged(dto, {
      articleNo: product.articleNo,
      articleName: product.articleName,
      description: product.description,
      basePurchasePricePaise: product.basePurchasePricePaise,
      baseSellingPricePaise: product.baseSellingPricePaise,
      unit: product.unit,
      category: product.category.toString(),
      brand: product.brand.toString(),
    });
    const previousActive = product.isActive;

    // Re-resolved in this company, so an update cannot repoint a product at
    // another tenant's brand any more than a create can.
    if (dto.category !== undefined) {
      const category = await this.categoriesService.findActiveOrThrow(context, dto.category);
      product.category = category._id;
    }
    if (dto.brand !== undefined) {
      const brand = await this.brandsService.findActiveOrThrow(context, dto.brand);
      product.brand = brand._id;
    }

    if (dto.articleNo !== undefined) product.articleNo = dto.articleNo;
    if (dto.articleName !== undefined) product.articleName = dto.articleName;
    if (dto.description !== undefined) product.description = dto.description;
    if (dto.basePurchasePricePaise !== undefined) {
      product.basePurchasePricePaise = dto.basePurchasePricePaise;
    }
    if (dto.baseSellingPricePaise !== undefined) {
      product.baseSellingPricePaise = dto.baseSellingPricePaise;
    }
    if (dto.unit !== undefined) product.unit = dto.unit;
    if (dto.images !== undefined) {
      // Compared by URL: `fieldsChanged` compares by identity, and an array
      // is never identical to the one it replaces.
      const incoming = dto.images;
      const sameUrls =
        incoming.length === product.images.length &&
        incoming.every((image, index) => image.url === product.images[index]?.url);
      if (!sameUrls) changed.push('images');
      product.images = withStoredKeys(product.images, dto.images);
    }
    if (dto.isActive !== undefined) product.isActive = dto.isActive;

    try {
      await product.save();
    } catch (error: unknown) {
      throw this.translateProductWriteError(error);
    }

    if (changed.length > 0) {
      await this.audit.record(context, actor, {
        action: AuditAction.PRODUCT_UPDATED,
        targetType: AuditTargetType.PRODUCT,
        targetId: product._id,
        summary: `Updated product ${auditText(product.articleName)}`,
        metadata: { changed, articleNo: product.articleNo },
      });
    }

    if (dto.isActive !== undefined && dto.isActive !== previousActive) {
      await this.recordProductStatus(context, actor, product, dto.isActive);
    }

    return this.findDetail(context, productId);
  }

  async setStatus(
    context: CompanyContext,
    actor: AuditActor,
    productId: string,
    isActive: boolean,
  ): Promise<ProductDetailView> {
    const product = await this.findProductOrThrow(context, productId);
    const previousActive = product.isActive;

    product.isActive = isActive;
    await product.save();

    if (isActive !== previousActive) {
      await this.recordProductStatus(context, actor, product, isActive);
    }

    return this.findDetail(context, productId);
  }

  private async recordProductStatus(
    context: CompanyContext,
    actor: AuditActor,
    product: ProductDocument,
    isActive: boolean,
  ): Promise<void> {
    await this.audit.record(context, actor, {
      action: isActive ? AuditAction.PRODUCT_REACTIVATED : AuditAction.PRODUCT_DEACTIVATED,
      targetType: AuditTargetType.PRODUCT,
      targetId: product._id,
      summary: `${isActive ? 'Reactivated' : 'Deactivated'} product ${auditText(product.articleName)}`,
      metadata: { articleNo: product.articleNo },
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Variants                                                               */
  /* ---------------------------------------------------------------------- */

  async addVariant(
    context: CompanyContext,
    actor: AuditActor,
    productId: string,
    dto: CreateVariantDto,
  ): Promise<ProductDetailView> {
    const product = await this.findProductOrThrow(context, productId);
    const company = new Types.ObjectId(context.id);
    await this.assertIdentityFree(product._id, dto.size, dto.color, dto.sizeType ?? DEFAULT_SIZE_TYPE);
    const [sku] = this.assignSkus(product.articleNo, [dto]);

    let created: ProductVariantDocument[];
    try {
      created = await this.createVariantDocuments(company, product._id, [dto], [sku!]);
    } catch (error: unknown) {
      throw this.translateVariantWriteError(error);
    }

    // The target is the VARIANT, not the product: "who added this SKU" is
    // answered by filtering on the variant's own id, and pointing every variant
    // event at its parent would make that impossible.
    await this.audit.record(context, actor, {
      action: AuditAction.VARIANT_CREATED,
      targetType: AuditTargetType.VARIANT,
      targetId: created[0]?._id ?? null,
      summary: `Added variant ${auditText(sku ?? '')} to ${auditText(product.articleName, 60)}`,
      metadata: { sku, productId: product._id.toString() },
    });

    return this.findDetail(context, productId);
  }

  async updateVariant(
    context: CompanyContext,
    actor: AuditActor,
    productId: string,
    variantId: string,
    dto: UpdateVariantDto,
  ): Promise<ProductDetailView> {
    const product = await this.findProductOrThrow(context, productId);
    const variant = await this.findVariantOrThrow(product, variantId);

    const changed = fieldsChanged(dto, {
      sku: variant.sku,
      size: variant.size,
      color: variant.color,
      sizeType: variant.sizeType,
      barcode: variant.barcode,
      sellingPriceOverridePaise: variant.sellingPriceOverridePaise,
      purchasePriceOverridePaise: variant.purchasePriceOverridePaise,
    });
    const previousActive = variant.isActive;

    const nextSize = dto.size ?? variant.size;
    const nextColor = dto.color ?? variant.color;
    const nextSizeType = dto.sizeType ?? variant.sizeType ?? DEFAULT_SIZE_TYPE;

    // A legacy variant without size or colour is completed on its first edit:
    // the edit is refused until both are present.
    if (nextSize === undefined || nextSize === '' || nextColor === undefined || nextColor === '') {
      throw new AppException(
        ErrorCode.VALIDATION_ERROR,
        VARIANT_IDENTITY_REQUIRED_MESSAGE,
        HttpStatus.BAD_REQUEST,
      );
    }

    const identityChanged =
      nextSize !== variant.size || nextColor !== variant.color || nextSizeType !== variant.sizeType;
    if (identityChanged) {
      await this.assertIdentityFree(product._id, nextSize, nextColor, nextSizeType, variant._id);
    }

    if (dto.sku !== undefined) variant.sku = dto.sku;
    variant.size = nextSize;
    variant.color = nextColor;
    variant.sizeType = nextSizeType;
    if (dto.isActive !== undefined) variant.isActive = dto.isActive;

    // `barcode` is cleared by ABSENCE, never by null — the partial unique index
    // depends on the field not existing rather than holding a null.
    if (dto.barcode !== undefined) {
      variant.barcode = dto.barcode;
    }
    if (dto.sellingPriceOverridePaise !== undefined) {
      variant.sellingPriceOverridePaise = dto.sellingPriceOverridePaise;
    }
    if (dto.purchasePriceOverridePaise !== undefined) {
      variant.purchasePriceOverridePaise = dto.purchasePriceOverridePaise;
    }

    try {
      await variant.save();
    } catch (error: unknown) {
      throw this.translateVariantWriteError(error);
    }

    if (changed.length > 0) {
      await this.audit.record(context, actor, {
        action: AuditAction.VARIANT_UPDATED,
        targetType: AuditTargetType.VARIANT,
        targetId: variant._id,
        summary: `Updated variant ${auditText(variant.sku)}`,
        metadata: { changed, sku: variant.sku, productId: product._id.toString() },
      });
    }

    if (dto.isActive !== undefined && dto.isActive !== previousActive) {
      await this.recordVariantStatus(context, actor, variant, dto.isActive);
    }

    return this.findDetail(context, productId);
  }

  /**
   * Deactivates a variant rather than deleting it.
   *
   * Its `_id` is what Phase 5's stock records will point at, and removing the
   * row would orphan them. See the delete policy in `docs/catalog.md`.
   */
  async setVariantStatus(
    context: CompanyContext,
    actor: AuditActor,
    productId: string,
    variantId: string,
    isActive: boolean,
  ): Promise<ProductDetailView> {
    const product = await this.findProductOrThrow(context, productId);
    const variant = await this.findVariantOrThrow(product, variantId);
    const previousActive = variant.isActive;

    variant.isActive = isActive;
    await variant.save();

    if (isActive !== previousActive) {
      await this.recordVariantStatus(context, actor, variant, isActive);
    }

    return this.findDetail(context, productId);
  }

  private async recordVariantStatus(
    context: CompanyContext,
    actor: AuditActor,
    variant: ProductVariantDocument,
    isActive: boolean,
  ): Promise<void> {
    await this.audit.record(context, actor, {
      action: isActive ? AuditAction.VARIANT_REACTIVATED : AuditAction.VARIANT_DEACTIVATED,
      targetType: AuditTargetType.VARIANT,
      targetId: variant._id,
      summary: `${isActive ? 'Reactivated' : 'Deactivated'} variant ${auditText(variant.sku)}`,
      metadata: { sku: variant.sku },
    });
  }

  /* ---------------------------------------------------------------------- */
  /* Internals                                                              */
  /* ---------------------------------------------------------------------- */

  /**
   * Loads a product SCOPED TO THE COMPANY IN CONTEXT.
   *
   * A product id from another tenant does not match and reads as "not found",
   * which is both correct and the answer that leaks least.
   */
  private async findProductOrThrow(
    context: CompanyContext,
    productId: string,
  ): Promise<ProductDocument> {
    if (!Types.ObjectId.isValid(productId)) {
      throw productNotFound();
    }

    const product = await this.productModel
      .findOne({ _id: new Types.ObjectId(productId), company: new Types.ObjectId(context.id) })
      .exec();

    if (product === null) {
      throw productNotFound();
    }
    return product;
  }

  /** Scoped to the PRODUCT, so a variant id from another product is not found. */
  private async findVariantOrThrow(
    product: ProductDocument,
    variantId: string,
  ): Promise<ProductVariantDocument> {
    if (!Types.ObjectId.isValid(variantId)) {
      throw variantNotFound();
    }

    const variant = await this.variantModel
      .findOne({
        _id: new Types.ObjectId(variantId),
        product: product._id,
        company: product.company,
      })
      .exec();

    if (variant === null) {
      throw variantNotFound();
    }
    return variant;
  }

  /**
   * Chooses an SKU for every variant that did not bring one.
   *
   * Derived from the article number plus size and colour, which is what a
   * person would have typed anyway. Uniqueness is still the database's job —
   * this only avoids making the user invent identifiers, and a collision
   * surfaces as VARIANT_SKU_EXISTS like any other.
   */
  private assignSkus(articleNo: string, variants: readonly VariantInputDto[]): string[] {
    return variants.map((variant, index) => {
      if (variant.sku !== undefined) {
        return variant.sku;
      }

      // SMALL is appended so "9 Black BIG" and "9 Black SMALL" do not generate
      // the same SKU; BIG adds nothing, which keeps every SKU generated before
      // size types existed unchanged.
      const parts = [
        articleNo,
        skuFragment(variant.size),
        skuFragment(variant.color),
        variant.sizeType === SizeType.SMALL ? SizeType.SMALL : '',
      ].filter((part) => part.length > 0);

      // A variant with neither size nor colour would collide with the product's
      // bare article number, so it falls back to its position in the request.
      return parts.length > 1 ? parts.join('-') : `${articleNo}-${String(index + 1)}`;
    });
  }

  /**
   * Rejects collisions before anything is written.
   *
   * Covers both directions: duplicates WITHIN the request (which no index can
   * catch, because the second insert is what fails and the first has already
   * landed) and clashes with variants already stored. The unique indexes remain
   * the actual guarantee for the concurrent case.
   */
  private async assertVariantIdentifiersFree(
    company: Types.ObjectId,
    skus: readonly string[],
    variants: readonly VariantInputDto[],
  ): Promise<void> {
    const seenSkus = new Set<string>();
    for (const sku of skus) {
      if (seenSkus.has(sku)) {
        throw new AppException(ErrorCode.VARIANT_SKU_EXISTS, SKU_EXISTS_MESSAGE, HttpStatus.CONFLICT);
      }
      seenSkus.add(sku);
    }

    const barcodes = variants
      .map((variant) => variant.barcode)
      .filter((barcode): barcode is string => barcode !== undefined);

    const seenBarcodes = new Set<string>();
    for (const barcode of barcodes) {
      if (seenBarcodes.has(barcode)) {
        throw new AppException(
          ErrorCode.VARIANT_BARCODE_EXISTS,
          BARCODE_EXISTS_MESSAGE,
          HttpStatus.CONFLICT,
        );
      }
      seenBarcodes.add(barcode);
    }

    if (skus.length === 0) {
      return;
    }

    const [skuClash, barcodeClash] = await Promise.all([
      this.variantModel.exists({ company, sku: { $in: [...seenSkus] } }).exec(),
      barcodes.length === 0
        ? Promise.resolve(null)
        : this.variantModel.exists({ company, barcode: { $in: [...seenBarcodes] } }).exec(),
    ]);

    if (skuClash !== null) {
      throw new AppException(ErrorCode.VARIANT_SKU_EXISTS, SKU_EXISTS_MESSAGE, HttpStatus.CONFLICT);
    }
    if (barcodeClash !== null) {
      throw new AppException(
        ErrorCode.VARIANT_BARCODE_EXISTS,
        BARCODE_EXISTS_MESSAGE,
        HttpStatus.CONFLICT,
      );
    }
  }

  /** Two variants in ONE request with the same size + colour + size type. */
  private assertNoDuplicateIdentities(variants: readonly VariantInputDto[]): void {
    const seen = new Set<string>();
    for (const variant of variants) {
      const key = identityKey(variant.size, variant.color, variant.sizeType ?? DEFAULT_SIZE_TYPE);
      if (seen.has(key)) throw variantExists();
      seen.add(key);
    }
  }

  /**
   * Refuses an identity another variant of the product already has.
   *
   * A readable early answer; the unique `variant_identity` index is the actual
   * guarantee for the concurrent case. A legacy variant without a stored
   * `sizeType` counts as BIG, which is what the migration backfills.
   */
  private async assertIdentityFree(
    productId: Types.ObjectId,
    size: string,
    color: string,
    sizeType: SizeType,
    excludeVariantId?: Types.ObjectId,
  ): Promise<void> {
    const filter: Record<string, unknown> = {
      product: productId,
      size,
      color,
      sizeType: sizeType === SizeType.BIG ? { $in: [SizeType.BIG, null] } : sizeType,
    };
    if (excludeVariantId !== undefined) {
      filter['_id'] = { $ne: excludeVariantId };
    }
    if ((await this.variantModel.exists(filter).exec()) !== null) {
      throw variantExists();
    }
  }

  private async createVariantDocuments(
    company: Types.ObjectId,
    productId: Types.ObjectId,
    variants: readonly VariantInputDto[],
    skus: readonly string[],
  ): Promise<ProductVariantDocument[]> {
    if (variants.length === 0) {
      return [];
    }

    const documents = variants.map((variant, index) => ({
      company,
      product: productId,
      sku: skus[index]!,
      // Spread conditionally so an unset optional is ABSENT rather than null —
      // the partial unique index on `barcode` depends on that distinction.
      ...(variant.barcode === undefined ? {} : { barcode: variant.barcode }),
      size: variant.size,
      color: variant.color,
      sizeType: variant.sizeType ?? DEFAULT_SIZE_TYPE,
      ...(variant.sellingPriceOverridePaise === undefined
        ? {}
        : { sellingPriceOverridePaise: variant.sellingPriceOverridePaise }),
      ...(variant.purchasePriceOverridePaise === undefined
        ? {}
        : { purchasePriceOverridePaise: variant.purchasePriceOverridePaise }),
      isActive: variant.isActive ?? true,
    }));

    return this.variantModel.create(documents);
  }

  /**
   * Builds the list filter FIELD BY FIELD from validated DTO properties.
   *
   * Never a spread of the request object — see `common/query-safety.ts` for why
   * that would be a tenant-isolation hole rather than merely untidy.
   */
  private async buildProductFilter(
    context: CompanyContext,
    query: ProductQueryDto,
  ): Promise<QueryFilter<ProductDocument>> {
    const company = new Types.ObjectId(context.id);
    const filter: Record<string, unknown> = { company };

    if (query.isActive !== undefined) {
      filter['isActive'] = query.isActive;
    }
    if (query.category !== undefined && Types.ObjectId.isValid(query.category)) {
      filter['category'] = new Types.ObjectId(query.category);
    }
    if (query.brand !== undefined && Types.ObjectId.isValid(query.brand)) {
      filter['brand'] = new Types.ObjectId(query.brand);
    }

    if (query.minPricePaise !== undefined || query.maxPricePaise !== undefined) {
      const range: Record<string, number> = {};
      if (query.minPricePaise !== undefined) range['$gte'] = query.minPricePaise;
      if (query.maxPricePaise !== undefined) range['$lte'] = query.maxPricePaise;
      filter['baseSellingPricePaise'] = range;
    }

    if (query.sizeType !== undefined) {
      // Variants written before size types existed have none stored and count
      // as BIG, which is what the migration backfills.
      const productIds = await this.variantModel
        .distinct('product', {
          company,
          sizeType: query.sizeType === SizeType.BIG ? { $in: [SizeType.BIG, null] } : query.sizeType,
        })
        .exec();
      filter['_id'] = { $in: productIds };
    }

    const search = containsIgnoreCase(query.search);
    if (search !== null) {
      filter['$or'] = await this.buildSearchClauses(company, search);
    }

    return filter as QueryFilter<ProductDocument>;
  }

  /**
   * Turns one search term into a set of clauses over the product collection.
   *
   * Brand and category names, and variant SKUs and barcodes, live in other
   * collections. Rather than an aggregation `$lookup` — which complicates the
   * paired count query and cannot use the product indexes as directly — the
   * term is resolved to ids against those collections first. They are small and
   * indexed, so this is three cheap queries feeding one indexed product query.
   *
   * NOTE: a regex `contains` is deliberate. A MongoDB text index would be
   * faster on a very large catalog but cannot match the middle of a word, and
   * search-as-you-type on an article number is exactly that. If a catalog ever
   * grows past what this handles, a text index alongside is the upgrade.
   */
  private async buildSearchClauses(
    company: Types.ObjectId,
    search: RegExp,
  ): Promise<Record<string, unknown>[]> {
    /*
     * EVERY ONE OF THESE IS BOUNDED.
     *
     * Each resolves ids that then travel into an `$in` on the product query, so
     * an unbounded result here is an unbounded query there: a one-letter search
     * across a large catalog would build an `$in` with thousands of ids and
     * make a cheap indexed lookup expensive. The cap costs nothing in practice
     * — nobody scrolls past the first page of a search that broad — and it puts
     * a ceiling on the worst case rather than trusting that it will not happen.
     */
    const [brands, categories, variants] = await Promise.all([
      this.brandModel
        .find({ company, name: search })
        .select('_id')
        .limit(MAX_SEARCH_MATCHES)
        .lean()
        .exec(),
      this.categoryModel
        .find({ company, name: search })
        .select('_id')
        .limit(MAX_SEARCH_MATCHES)
        .lean()
        .exec(),
      this.variantModel
        .find({ company, $or: [{ sku: search }, { barcode: search }] })
        .select('product')
        .limit(MAX_SEARCH_MATCHES)
        .lean()
        .exec(),
    ]);

    const clauses: Record<string, unknown>[] = [
      { articleNo: search },
      { articleName: search },
    ];

    if (brands.length > 0) {
      clauses.push({ brand: { $in: brands.map((brand) => brand._id) } });
    }
    if (categories.length > 0) {
      clauses.push({ category: { $in: categories.map((category) => category._id) } });
    }
    if (variants.length > 0) {
      clauses.push({ _id: { $in: variants.map((variant) => variant.product) } });
    }

    return clauses;
  }

  /**
   * Attaches brand, category and variant counts to a page of products.
   *
   * Three batched queries for the whole page rather than three per row — the
   * N+1 that would otherwise make a 20-item list 61 round trips.
   */
  private async decorateListItems(
    products: readonly ProductDocument[],
  ): Promise<ProductListItemView[]> {
    if (products.length === 0) {
      return [];
    }

    const brandIds = [...new Set(products.map((product) => product.brand.toString()))];
    const categoryIds = [...new Set(products.map((product) => product.category.toString()))];
    const productIds = products.map((product) => product._id);

    const [brands, categories, counts] = await Promise.all([
      this.brandModel.find({ _id: { $in: brandIds } }).exec(),
      this.categoryModel.find({ _id: { $in: categoryIds } }).exec(),
      this.variantModel.aggregate<{ _id: Types.ObjectId; count: number }>([
        { $match: { product: { $in: productIds } } },
        { $group: { _id: '$product', count: { $sum: 1 } } },
      ]),
    ]);

    const brandById = new Map(brands.map((brand) => [brand._id.toString(), brand]));
    const categoryById = new Map(
      categories.map((category) => [category._id.toString(), category]),
    );
    const countByProduct = new Map(counts.map((row) => [row._id.toString(), row.count]));

    return products.map((product) =>
      toProductListItemView({
        product,
        brand: brandById.get(product.brand.toString()) ?? null,
        category: categoryById.get(product.category.toString()) ?? null,
        variantCount: countByProduct.get(product._id.toString()) ?? 0,
      }),
    );
  }

  private translateProductWriteError(error: unknown): unknown {
    if (isDuplicateKeyError(error) && duplicateKeyFields(error).includes('articleNo')) {
      return new AppException(
        ErrorCode.PRODUCT_ALREADY_EXISTS,
        ARTICLE_NO_EXISTS_MESSAGE,
        HttpStatus.CONFLICT,
      );
    }
    return error;
  }

  private translateVariantWriteError(error: unknown): unknown {
    if (!isDuplicateKeyError(error)) {
      return error;
    }
    const fields = duplicateKeyFields(error);

    if (fields.includes('sizeType') || fields.includes('color')) {
      return variantExists();
    }
    if (fields.includes('barcode')) {
      return new AppException(
        ErrorCode.VARIANT_BARCODE_EXISTS,
        BARCODE_EXISTS_MESSAGE,
        HttpStatus.CONFLICT,
      );
    }
    return new AppException(ErrorCode.VARIANT_SKU_EXISTS, SKU_EXISTS_MESSAGE, HttpStatus.CONFLICT);
  }
}
