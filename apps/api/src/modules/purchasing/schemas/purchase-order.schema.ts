import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { MAX_PRICE_PAISE, MIN_PRICE_PAISE } from '@/common/money';

import { PurchaseOrderStatus } from '../enums/purchase-order-status.enum';

export const PO_NUMBER_MAX_LENGTH = 32;
export const PO_NOTES_MAX_LENGTH = 1000;
export const PO_SUPPLIER_REFERENCE_MAX_LENGTH = 80;

/** One line cannot order more than this. A guard against a fat-fingered zero. */
export const MAX_ORDER_QUANTITY = 1_000_000;

/**
 * How many distinct lines one order may carry.
 *
 * Items are EMBEDDED (see the class comment), so this is what keeps the document
 * far away from MongoDB's 16 MB ceiling — 200 lines is roughly 40 KB. It is also
 * a realistic ceiling for an order somebody receives against on a phone; a
 * thousand-line order is a spreadsheet import, which is a different feature.
 */
export const MAX_ORDER_ITEMS = 200;

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * One line of a purchase order: this variant, this many, at this price.
 *
 * HAS ITS OWN `_id`. Unlike SupplierContact, these are entities — receiving
 * targets a specific line, and an array index would be the wrong handle for it
 * (indexes shift, ids do not). The receiving API takes these ids.
 */
@Schema({ _id: true })
export class PurchaseOrderItem {
  _id: Types.ObjectId;

  /**
   * THE STABLE IDENTITY OF WHAT WAS ORDERED, and the only one stored.
   *
   * Not the SKU, not the article number, not size/colour. Phase 4 made variants
   * their own collection precisely so there would be one durable handle, and a
   * SKU string is editable — an order that recorded one would silently start
   * describing something else the day somebody corrected a typo.
   *
   * Nothing else from the catalog is copied here. The variant is authoritative,
   * and a denormalised name would be a second copy to go stale.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'ProductVariant', required: true })
  variant: Types.ObjectId;

  @Prop({
    type: Number,
    required: true,
    min: 1,
    max: MAX_ORDER_QUANTITY,
    validate: { validator: Number.isInteger, message: 'orderedQuantity must be an integer' },
  })
  orderedQuantity: number;

  /**
   * How much has actually arrived. Starts at zero and only ever increases,
   * through the receiving transaction.
   *
   * `remainingQuantity` is deliberately NOT stored. It is `orderedQuantity -
   * receivedQuantity` and nothing else, so storing it would create a third
   * number that can disagree with the two it is derived from. It is computed on
   * read — see `toPurchaseOrderItemView`.
   */
  @Prop({
    type: Number,
    required: true,
    default: 0,
    min: 0,
    max: MAX_ORDER_QUANTITY,
    validate: { validator: Number.isInteger, message: 'receivedQuantity must be an integer' },
  })
  receivedQuantity: number;

  /**
   * Units of this line sent BACK to the supplier (purchase returns).
   *
   * A counter of real events, like `receivedQuantity`, never more than it.
   * Kept separate rather than subtracted from `receivedQuantity` so the order
   * still says what arrived, the pending quantity (`ordered - received`) is
   * unaffected, and a return never reopens a received order. The returnable
   * quantity (`received - returned`) is computed on read, never stored.
   */
  @Prop({
    type: Number,
    required: true,
    default: 0,
    min: 0,
    max: MAX_ORDER_QUANTITY,
    validate: { validator: Number.isInteger, message: 'returnedQuantity must be an integer' },
  })
  returnedQuantity: number;

  /**
   * INTEGER PAISE. The price agreed for THIS purchase.
   *
   * A historical commercial fact, not a pointer at the catalog. The product's
   * `basePurchasePricePaise` may be used to PREFILL this on the form, but once
   * the order exists the two are independent: the catalog price can change
   * without rewriting what was agreed, and receiving deliberately does not write
   * this value back to the catalog.
   */
  @Prop({
    type: Number,
    required: true,
    min: MIN_PRICE_PAISE,
    max: MAX_PRICE_PAISE,
    validate: {
      validator: Number.isInteger,
      message: 'unitPurchasePricePaise must be an integer',
    },
  })
  unitPurchasePricePaise: number;
}

export const PurchaseOrderItemSchema = SchemaFactory.createForClass(PurchaseOrderItem);

/**
 * An order placed with a supplier.
 *
 * ITEMS ARE EMBEDDED rather than a separate collection, and that is the central
 * modelling decision here. Receiving increments received quantities and re-derives
 * the order's status from ALL of its lines; embedding makes that one document —
 * so the quantities and the status they imply are updated in a single write and
 * cannot disagree. A separate collection would spread one logical change across
 * N+1 documents, which is more moving parts inside a transaction that already
 * has to reach into the inventory engine.
 *
 * It is bounded, too: `MAX_ORDER_ITEMS` keeps the document small, and nothing
 * queries lines independently of their order — "what is on this order" and
 * "receive against this order" both start from the order.
 *
 * The cost is real and worth naming: a query like "every order containing this
 * variant" needs an index into the array rather than a plain lookup, and if
 * amendments or per-line workflow ever arrive, lines may need to become their
 * own documents. See `docs/purchasing.md`.
 *
 * STATUS IS SERVER-OWNED. No client can set it; it changes only through submit,
 * cancel and receive. See `PurchaseOrderStatus`.
 *
 * @see docs/purchasing.md
 */
@Schema({
  timestamps: true,
  collection: 'purchase_orders',
  toJSON: { transform: toClientJson },
})
export class PurchaseOrder {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'Supplier', required: true })
  supplier: Types.ObjectId;

  /**
   * The human-readable identifier: `PO-2026-000124`.
   *
   * Assigned by the server from a per-company atomic counter and NEVER changed
   * afterwards — it is what people say to each other and write on paperwork, so
   * a mutable one would be worse than none. Unique within the company; two
   * tenants may both hold PO-2026-000001.
   */
  @Prop({ type: String, required: true, trim: true, maxlength: PO_NUMBER_MAX_LENGTH })
  purchaseOrderNumber: string;

  @Prop({
    type: String,
    required: true,
    enum: Object.values(PurchaseOrderStatus),
    default: PurchaseOrderStatus.DRAFT,
  })
  status: PurchaseOrderStatus;

  /** The date the order is placed, as the business means it. Server-normalised. */
  @Prop({ type: Date, required: true })
  orderDate: Date;

  /** When the supplier said it would arrive. Optional — plenty never say. */
  @Prop({ type: Date })
  expectedDate?: Date;

  @Prop({ type: [PurchaseOrderItemSchema], required: true, default: [] })
  items: PurchaseOrderItem[];

  /**
   * The order's value in INTEGER PAISE: the sum of `orderedQuantity ×
   * unitPurchasePricePaise` across the items.
   *
   * STORED, but only ever written by the server, and recomputed from the items
   * on every mutation that can change them. It is stored rather than computed on
   * read so the list screen can show an order's value without loading and
   * summing its lines.
   *
   * It is derived from `orderedQuantity`, NOT from received quantities: this is
   * what the order committed to, and receiving less than was ordered does not
   * retrospectively change what was ordered.
   */
  @Prop({
    type: Number,
    required: true,
    default: 0,
    min: 0,
    validate: { validator: Number.isInteger, message: 'subtotalPaise must be an integer' },
  })
  subtotalPaise: number;

  /** The supplier's own order number, so the two sides can reconcile. */
  @Prop({ type: String, trim: true, maxlength: PO_SUPPLIER_REFERENCE_MAX_LENGTH })
  supplierReference?: string;

  @Prop({ type: String, trim: true, maxlength: PO_NOTES_MAX_LENGTH })
  notes?: string;

  /** Taken from the authenticated request, never from the body. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true })
  createdBy: Types.ObjectId;

  /** Set when the order moves out of DRAFT. Absent while it is still a draft. */
  @Prop({ type: Date })
  submittedAt?: Date;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' })
  submittedBy?: Types.ObjectId;

  @Prop({ type: Date })
  cancelledAt?: Date;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' })
  cancelledBy?: Types.ObjectId;

  createdAt: Date;
  updatedAt: Date;
}

export type PurchaseOrderDocument = HydratedDocument<PurchaseOrder>;

export const PurchaseOrderSchema = SchemaFactory.createForClass(PurchaseOrder);

/* -------------------------------------------------------------------------- */
/* Indexes                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The identity guard. Unique PER COMPANY — PO-2026-000001 exists in every
 * tenant that has placed an order this year, and that is correct.
 *
 * Also the lookup behind searching by order number, which is how somebody with
 * a printed order in their hand finds it.
 *
 * NOTE: `DatabaseModule` sets `autoIndex: false` in production. Run
 * `pnpm --filter @stocker/api sync:indexes` after deploying.
 */
PurchaseOrderSchema.index({ company: 1, purchaseOrderNumber: 1 }, { unique: true });

/** The default list: this company's orders, newest first, optionally by status. */
PurchaseOrderSchema.index({ company: 1, status: 1, createdAt: -1 });

/** The list with no status filter, and the supplier detail screen's history. */
PurchaseOrderSchema.index({ company: 1, createdAt: -1 });

/** "Everything we have ordered from this supplier." */
PurchaseOrderSchema.index({ company: 1, supplier: 1, createdAt: -1 });

/** Sorting and filtering by the commercial dates rather than by row age. */
PurchaseOrderSchema.index({ company: 1, orderDate: -1 });

/**
 * "What is due to arrive?" — sparse because most orders in a mature system are
 * closed, and many never carry an expected date at all. Indexing the absent
 * ones would cost writes for entries no query wants.
 */
PurchaseOrderSchema.index({ company: 1, expectedDate: 1 }, { sparse: true });

/**
 * "Which orders have this variant on them?" — the multikey index that pays for
 * embedding. Without it that question is a collection scan.
 */
PurchaseOrderSchema.index({ company: 1, 'items.variant': 1 });
