import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import type { CompanyContext } from '@/modules/authz/authz.types';
import {
  ProductVariant,
  type ProductVariantDocument,
} from '@/modules/catalog/schemas/product-variant.schema';
import { Product, type ProductDocument } from '@/modules/catalog/schemas/product.schema';
import { User, type UserDocument } from '@/modules/users/schemas/user.schema';

import {
  toSaleDetailView,
  toSaleListItemView,
  type ActorFields,
  type SaleDetailView,
  type SaleListItemView,
  type VariantWithProduct,
} from './dto/sales-response.dto';
import { Customer, type CustomerDocument } from './schemas/customer.schema';
import type { SaleDocument } from './schemas/sale.schema';

/**
 * Turns sales documents into the shapes clients see.
 *
 * SEPARATE FROM THE WRITE SERVICES on purpose. Those deal in documents so the
 * fulfilment service can return them without going through a wire shape, and so
 * a transaction is never held open while labels are being looked up. Everything
 * here is a read that happens after the fact.
 *
 * Every loader is BATCHED. Rendering a page of sales resolves its customers in
 * one query and its variants in two more, rather than issuing a lookup per row —
 * the difference between three round trips and sixty.
 *
 * Every loader is also COMPANY-SCOPED. A label is still data, and resolving one
 * without the tenant filter would be a cross-tenant read dressed up as
 * presentation.
 */
@Injectable()
export class SalesViewService {
  constructor(
    @InjectModel(Customer.name)
    private readonly customerModel: Model<CustomerDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {}

  async projectList(
    context: CompanyContext,
    sales: readonly SaleDocument[],
  ): Promise<SaleListItemView[]> {
    const customers = await this.loadCustomers(
      context,
      sales.flatMap((sale) => (sale.customer === undefined ? [] : [sale.customer])),
    );

    return sales.map((sale) =>
      toSaleListItemView(
        sale,
        sale.customer === undefined ? undefined : customers.get(sale.customer.toString()),
      ),
    );
  }

  async projectDetail(context: CompanyContext, sale: SaleDocument): Promise<SaleDetailView> {
    const actorIds = [sale.fulfillment?.by, sale.returnRecord?.by].filter(
      (id): id is Types.ObjectId => id !== undefined && id !== null,
    );

    const [customers, variants, actors] = await Promise.all([
      this.loadCustomers(context, sale.customer === undefined ? [] : [sale.customer]),
      this.loadVariants(
        context,
        sale.items.map((item) => item.variant),
      ),
      this.loadActors(actorIds),
    ]);

    return toSaleDetailView(
      sale,
      sale.customer === undefined ? undefined : customers.get(sale.customer.toString()),
      variants,
      actors,
    );
  }

  /* ---------------------------------------------------------------------- */
  /* Batched loaders                                                        */
  /* ---------------------------------------------------------------------- */

  private async loadCustomers(
    context: CompanyContext,
    ids: readonly Types.ObjectId[],
  ): Promise<Map<string, CustomerDocument>> {
    const unique = this.uniqueIds(ids);
    if (unique.length === 0) return new Map();

    const found = await this.customerModel
      .find({ _id: { $in: unique }, company: new Types.ObjectId(context.id) })
      .exec();

    return new Map(found.map((customer) => [customer._id.toString(), customer]));
  }

  /**
   * Resolves variants AND their products in two queries.
   *
   * The product carries the article number and the name a person reads, so a
   * variant without it would render as a bare SKU. Loaded rather than
   * denormalised onto the sale for the usual reason: a copied name is a second
   * place for it to be wrong.
   */
  private async loadVariants(
    context: CompanyContext,
    ids: readonly Types.ObjectId[],
  ): Promise<Map<string, VariantWithProduct>> {
    const unique = this.uniqueIds(ids);
    if (unique.length === 0) return new Map();

    const company = new Types.ObjectId(context.id);

    const variants = await this.variantModel.find({ _id: { $in: unique }, company }).exec();
    if (variants.length === 0) return new Map();

    const products = await this.productModel
      .find({
        _id: { $in: this.uniqueIds(variants.map((variant) => variant.product)) },
        company,
      })
      .exec();

    const productsById = new Map(products.map((product) => [product._id.toString(), product]));

    return new Map(
      variants.map((variant) => [
        variant._id.toString(),
        { variant, product: productsById.get(variant.product.toString()) ?? null },
      ]),
    );
  }

  /**
   * Resolves the people named on a fulfilment or return.
   *
   * NOT company-scoped, and deliberately: a user is a platform-level record, and
   * the ids being resolved came off this company's own documents. Only the id
   * and the name are projected — never the email or anything else — so this
   * cannot become a way to enumerate accounts.
   */
  private async loadActors(ids: readonly Types.ObjectId[]): Promise<Map<string, ActorFields>> {
    const unique = this.uniqueIds(ids);
    if (unique.length === 0) return new Map();

    const users = await this.userModel
      .find({ _id: { $in: unique } })
      .select({ name: 1 })
      .exec();

    return new Map(
      users.map((user) => [user._id.toString(), { id: user._id.toString(), name: user.name }]),
    );
  }

  private uniqueIds(ids: readonly Types.ObjectId[]): Types.ObjectId[] {
    const seen = new Set<string>();
    const unique: Types.ObjectId[] = [];

    for (const id of ids) {
      const key = id.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(id);
    }

    return unique;
  }
}
