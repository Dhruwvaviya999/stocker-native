import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import type { CompanyContext } from '@/modules/authz/authz.types';
import {
  ProductVariant,
  type ProductVariantDocument,
} from '@/modules/catalog/schemas/product-variant.schema';
import { Product, type ProductDocument } from '@/modules/catalog/schemas/product.schema';
import { Inventory, type InventoryDocument } from '@/modules/inventory/schemas/inventory.schema';

import type { ProductKpiView } from './dto/reports-response.dto';
import { companyFilter, dateRange } from './report-aggregation';
import type { ReportPeriod } from './report-period';

/**
 * Catalog counts for the product report. Read-only.
 *
 * PRODUCTS AND VARIANTS ARE DIFFERENT DIMENSIONS and are never added together.
 * Two hundred articles in five sizes each is 200 products and 1,000 variants; a
 * single "1,200 items" would be a number about nothing. They are reported side
 * by side and separately labelled.
 *
 * "WITH STOCK" MEANS ACTIVE ON BOTH SIDES. A product counts as stocked when at
 * least one of its ACTIVE variants holds at least one unit somewhere, and only
 * ACTIVE products are counted at all. Restricting both halves is what makes the
 * subtraction below valid: mixing an unrestricted numerator with a restricted
 * denominator is how a report ends up claiming negative products.
 *
 * @see docs/reports.md
 */
@Injectable()
export class ProductReportService {
  constructor(
    @InjectModel(Product.name) private readonly productModel: Model<ProductDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(Inventory.name) private readonly inventoryModel: Model<InventoryDocument>,
  ) {}

  async kpi(context: CompanyContext, period: ReportPeriod): Promise<ProductKpiView> {
    const company = companyFilter(context.id);

    const [activeProducts, activeVariants, newProducts, stocked] = await Promise.all([
      // Served by {company, isActive, articleName} — a COUNT_SCAN, no documents read.
      this.productModel.countDocuments({ ...company, isActive: true }).exec(),
      // Served by {company, isActive}.
      this.variantModel.countDocuments({ ...company, isActive: true }).exec(),
      // Served by {company, createdAt}.
      this.productModel.countDocuments({ ...company, createdAt: dateRange(period) }).exec(),
      this.countProductsWithStock(context),
    ]);

    return {
      activeProducts,
      activeVariants,
      productsWithStock: stocked,
      // Clamped at zero as a guard rather than an expectation. The two figures
      // are computed by different pipelines against a live database, so a
      // concurrent deactivation between them could in principle make the
      // subtraction negative for one request — and "-1 products without stock"
      // is a worse answer than a momentarily stale zero.
      productsWithoutStock: Math.max(0, activeProducts - stocked),
      newProducts,
    };
  }

  /**
   * Active products with at least one active variant holding stock.
   *
   * THREE INDEXED QUERIES, NOT A JOIN — and the reason is measured rather than
   * assumed. The obvious pipeline walks inventory -> variant -> product with two
   * `$lookup` stages, which reads beautifully and costs one indexed lookup PER
   * DISTINCT VARIANT and then one per product. On a catalog of a thousand
   * articles in three sizes that is four thousand lookups, and it took 511 ms —
   * enough to make it the slowest thing on the home screen by an order of
   * magnitude, and it would grow with the catalog.
   *
   * Narrowing by set instead costs three round trips whose work is bounded by
   * index scans:
   *
   *   1. the variants holding stock          `{company, quantity}`
   *   2. their products, active ones only    `_id` + `{company, isActive}`
   *   3. how many of those are active        `_id` + `{company, isActive}`
   *
   * The same 511 ms became 24 ms.
   *
   * EVERY STEP IS COMPANY-SCOPED. That is not belt and braces: `$in` on `_id`
   * would happily match another tenant's document, so the tenant filter is what
   * makes steps 2 and 3 correct rather than merely fast.
   *
   * The cost this trades away is the size of the intermediate id lists, which
   * cross the wire. Three thousand ObjectIds is about 36 KB. A catalog large
   * enough for that to matter would want the count maintained incrementally
   * rather than either of these approaches.
   */
  private async countProductsWithStock(context: CompanyContext): Promise<number> {
    const company = companyFilter(context.id);

    const stockedVariantIds = await this.inventoryModel
      .distinct('variant', { ...company, quantity: { $gt: 0 } })
      .exec();

    if (stockedVariantIds.length === 0) return 0;

    const productIds = await this.variantModel
      .distinct('product', { ...company, isActive: true, _id: { $in: stockedVariantIds } })
      .exec();

    if (productIds.length === 0) return 0;

    return this.productModel
      .countDocuments({ ...company, isActive: true, _id: { $in: productIds } })
      .exec();
  }
}
