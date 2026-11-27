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
  toPurchaseOrderDetailView,
  toPurchaseOrderListItemView,
  toPurchaseReceiptView,
  toPurchaseReturnView,
  type ActorFields,
  type PurchaseOrderDetailView,
  type PurchaseOrderListItemView,
  type PurchaseReceiptView,
  type PurchaseReturnView,
  type VariantWithProduct,
} from './dto/purchasing-response.dto';
import type { PurchaseOrderDocument } from './schemas/purchase-order.schema';
import type { PurchaseReceiptDocument } from './schemas/purchase-receipt.schema';
import type { PurchaseReturnDocument } from './schemas/purchase-return.schema';
import { Supplier, type SupplierDocument } from './schemas/supplier.schema';

/**
 * Turns purchasing documents into the shapes clients see.
 *
 * SEPARATE FROM THE WRITE SERVICES on purpose. Those deal in documents so Phase
 * 7 can call them without going through a wire shape, and so a transaction is
 * never held open while labels are being looked up. Everything here is a read
 * that happens after the fact.
 *
 * Every loader is BATCHED. Rendering a page of orders resolves its suppliers in
 * one query and its variants in one more, rather than issuing a lookup per row —
 * the difference between two round trips and forty.
 *
 * Every loader is also COMPANY-SCOPED. A label is still data, and resolving one
 * without the tenant filter would be a cross-tenant read dressed up as
 * presentation.
 */
@Injectable()
export class PurchasingViewService {
  constructor(
    @InjectModel(Supplier.name)
    private readonly supplierModel: Model<SupplierDocument>,
    @InjectModel(ProductVariant.name)
    private readonly variantModel: Model<ProductVariantDocument>,
    @InjectModel(Product.name)
    private readonly productModel: Model<ProductDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
  ) {}

  async projectOrderList(
    context: CompanyContext,
    orders: readonly PurchaseOrderDocument[],
  ): Promise<PurchaseOrderListItemView[]> {
    const suppliers = await this.loadSuppliers(
      context,
      orders.map((order) => order.supplier),
    );

    return orders.map((order) =>
      toPurchaseOrderListItemView(order, suppliers.get(order.supplier.toString())),
    );
  }

  async projectOrderDetail(
    context: CompanyContext,
    order: PurchaseOrderDocument,
  ): Promise<PurchaseOrderDetailView> {
    const [suppliers, variants] = await Promise.all([
      this.loadSuppliers(context, [order.supplier]),
      this.loadVariants(
        context,
        order.items.map((item) => item.variant),
      ),
    ]);

    return toPurchaseOrderDetailView(order, suppliers.get(order.supplier.toString()), variants);
  }

  async projectReceipts(
    context: CompanyContext,
    receipts: readonly PurchaseReceiptDocument[],
  ): Promise<PurchaseReceiptView[]> {
    const [variants, actors] = await Promise.all([
      this.loadVariants(
        context,
        receipts.flatMap((receipt) => receipt.lines.map((line) => line.variant)),
      ),
      this.loadActors(receipts.map((receipt) => receipt.receivedBy)),
    ]);

    return receipts.map((receipt) =>
      toPurchaseReceiptView(receipt, variants, actors.get(receipt.receivedBy.toString())),
    );
  }

  async projectReturns(
    context: CompanyContext,
    purchaseReturns: readonly PurchaseReturnDocument[],
  ): Promise<PurchaseReturnView[]> {
    const [variants, actors] = await Promise.all([
      this.loadVariants(
        context,
        purchaseReturns.flatMap((entry) => entry.lines.map((line) => line.variant)),
      ),
      this.loadActors(purchaseReturns.map((entry) => entry.returnedBy)),
    ]);

    return purchaseReturns.map((entry) =>
      toPurchaseReturnView(entry, variants, actors.get(entry.returnedBy.toString())),
    );
  }

  /* ---------------------------------------------------------------------- */
  /* Batched loaders                                                        */
  /* ---------------------------------------------------------------------- */

  private async loadSuppliers(
    context: CompanyContext,
    ids: readonly Types.ObjectId[],
  ): Promise<Map<string, SupplierDocument>> {
    const unique = this.uniqueIds(ids);
    if (unique.length === 0) return new Map();

    const found = await this.supplierModel
      .find({ _id: { $in: unique }, company: new Types.ObjectId(context.id) })
      .exec();

    return new Map(found.map((supplier) => [supplier._id.toString(), supplier]));
  }

  /**
   * Resolves variants AND their products in two queries.
   *
   * The product is what carries the article number and the name a person reads,
   * so a variant without it would render as a bare SKU. It is loaded rather than
   * denormalised onto the order for the usual reason: a copied name is a second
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
        {
          variant,
          product: productsById.get(variant.product.toString()) ?? null,
        },
      ]),
    );
  }

  /**
   * Resolves the people named on receipts.
   *
   * NOT company-scoped, and deliberately: a user is a platform-level record, and
   * the ids being resolved here came off this company's own documents. Only the
   * id and the name are projected — never the email or anything else on the
   * user — so this cannot become a way to enumerate accounts.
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
