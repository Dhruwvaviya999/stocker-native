import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { MAX_PRICE_PAISE, MIN_PRICE_PAISE } from '@/common/money';
import { InventoryLocation } from '@/modules/inventory/enums/inventory-location.enum';
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  MOVEMENT_REASON_MAX_LENGTH,
} from '@/modules/inventory/schemas/inventory-movement.schema';

import { SaleStatus } from '../enums/sale-status.enum';

export const SALE_NUMBER_MAX_LENGTH = 32;
export const SALE_NOTES_MAX_LENGTH = 1000;
export const SALE_EVENT_NOTES_MAX_LENGTH = MOVEMENT_REASON_MAX_LENGTH;

/** One line cannot sell more than this. A guard against a fat-fingered zero. */
export const MAX_SALE_QUANTITY = 1_000_000;

/**
 * How many distinct lines one sale may carry.
 *
 * Items are EMBEDDED (see the class comment), so this keeps the document far
 * from MongoDB's 16 MB ceiling. It is also a realistic ceiling for a sale
 * somebody rings up on a phone.
 */
export const MAX_SALE_ITEMS = 200;

/** Server-owned namespaces for the ledger keys a sale mints. See `saleMovementKey`. */
export const SALE_FULFIL_KEY_PREFIX = 'sof_';
export const SALE_RETURN_KEY_PREFIX = 'sor_';

/**
 * The movement idempotency key for one line of a fulfilment or a return.
 *
 * PER LINE, NOT PER SALE, and that is not a detail. Every line of a fulfilment
 * writes a movement of type SALE, and the ledger's unique index is
 * `(company, idempotencyKey, type)` — so if all lines shared one key the second
 * line of every multi-line sale would violate it. Phase 6 proved this against a
 * real replica set; the same trap applies here.
 *
 * Derived from the SALE id rather than a fulfilment id, which is safe ONLY
 * because a sale is fulfilled at most once — `Sale.fulfillment` exists or it
 * does not, and there is no partial fulfilment. THAT COUPLING IS LOAD-BEARING:
 * if partial fulfilment is ever added, these keys must gain a per-fulfilment
 * component or the second shipment will collide with the first.
 *
 * Fulfilment and return use different prefixes, so the two can never collide
 * even though they share a sale — and each lands under a different movement
 * type besides.
 */
export function saleMovementKey(
  kind: 'fulfil' | 'return',
  saleId: Types.ObjectId,
  lineId: Types.ObjectId,
): string {
  const prefix = kind === 'fulfil' ? SALE_FULFIL_KEY_PREFIX : SALE_RETURN_KEY_PREFIX;
  return `${prefix}${saleId.toHexString()}_${lineId.toHexString()}`;
}

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * One line of a sale: this variant, this many, at this price.
 *
 * HAS ITS OWN `_id`. These are entities — a movement key is derived from one,
 * and an array index would be the wrong handle (indexes shift, ids do not).
 */
@Schema({ _id: true })
export class SaleItem {
  _id: Types.ObjectId;

  /**
   * THE STABLE IDENTITY OF WHAT WAS SOLD, and the only one stored.
   *
   * Not the SKU, not size and colour. Phase 4 made variants their own collection
   * precisely so there would be one durable handle, and a SKU is editable — a
   * sale recording one would silently start describing something else the day
   * somebody corrected a typo.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'ProductVariant', required: true })
  variant: Types.ObjectId;

  @Prop({
    type: Number,
    required: true,
    min: 1,
    max: MAX_SALE_QUANTITY,
    validate: { validator: Number.isInteger, message: 'quantity must be an integer' },
  })
  quantity: number;

  /**
   * INTEGER PAISE. The price this sale was actually made at.
   *
   * A HISTORICAL TRANSACTION PRICE, not a pointer at the catalog. The product's
   * selling price may be used to PREFILL it on the form, but once the sale
   * exists the two are independent: a price rise next month must not rewrite
   * what a customer paid last week.
   */
  @Prop({
    type: Number,
    required: true,
    min: MIN_PRICE_PAISE,
    max: MAX_PRICE_PAISE,
    validate: {
      validator: Number.isInteger,
      message: 'unitSellingPricePaise must be an integer',
    },
  })
  unitSellingPricePaise: number;
}

export const SaleItemSchema = SchemaFactory.createForClass(SaleItem);

/**
 * A record of stock actually moving: the fulfilment, or the return.
 *
 * Both events have the same shape — who, when, where, under which key, and
 * which ledger entries resulted — so one sub-schema serves both rather than two
 * that would drift.
 *
 * EMBEDDED rather than a separate collection, because Phase 7 allows exactly
 * one of each per sale. A purchase order needed its own receipts collection
 * because an order is received many times; a sale is fulfilled once, so its
 * fulfilment is simply a property of it. If partial fulfilment ever arrives,
 * this becomes an array or its own collection — see `docs/sales.md`.
 */
@Schema({ _id: false })
export class SaleStockEvent {
  /** The client's key for this event. Unique per company — see the indexes. */
  @Prop({ type: String, required: true, trim: true, maxlength: IDEMPOTENCY_KEY_MAX_LENGTH })
  idempotencyKey: string;

  /**
   * A digest of what was asked for: the sale, the location and the sorted
   * (line, quantity) pairs.
   *
   * The real idempotency contract, exactly as in Phases 5 and 6 — the key is
   * only a race guard, and a repeat is a REPLAY only if this matches. `notes` is
   * excluded, being a human remark rather than part of what the event did.
   */
  @Prop({ type: String, required: true })
  requestFingerprint: string;

  /** Where the goods went, or came back to. One location for the whole sale. */
  @Prop({ type: String, required: true, enum: Object.values(InventoryLocation) })
  location: InventoryLocation;

  /** Taken from the authenticated request, never from the body. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true })
  by: Types.ObjectId;

  /** SERVER TIME, UTC. Never the device's — a wrong clock must not reorder history. */
  @Prop({ type: Date, required: true })
  at: Date;

  @Prop({ type: String, trim: true, maxlength: SALE_EVENT_NOTES_MAX_LENGTH })
  notes?: string;

  /**
   * The ledger entries this event produced, one per sale line.
   *
   * Written in the same transaction, so it is a durable link rather than
   * something reconstructed by matching timestamps.
   */
  @Prop({ type: [SchemaTypes.ObjectId], ref: 'InventoryMovement', required: true })
  movements: Types.ObjectId[];
}

export const SaleStockEventSchema = SchemaFactory.createForClass(SaleStockEvent);

/**
 * A sale to a customer, or over the counter.
 *
 * ITEMS ARE EMBEDDED rather than a separate collection. A sale is read as a
 * unit, fulfilled as a unit, and has no line-level workflow — there is no
 * per-line shipment, no per-line cancellation. Embedding makes fulfilment one
 * document update alongside the stock work, and the item count is bounded.
 *
 * The cost is the usual one and worth naming: "every sale containing this
 * variant" needs a multikey index rather than a plain lookup, and per-line
 * workflow would eventually force lines into their own documents. Each item
 * already carries a stable `_id`, so that migration is mechanical.
 *
 * THE CUSTOMER IS OPTIONAL. A shop sells to whoever walks in, and forcing a
 * customer record for every transaction would either block the sale or fill the
 * database with "Walk-in 47". Absent means walk-in, and that absence is
 * meaningful rather than missing data.
 *
 * STATUS IS SERVER-OWNED. See `SaleStatus`.
 *
 * @see docs/sales.md
 */
@Schema({
  timestamps: true,
  collection: 'sales',
  toJSON: { transform: toClientJson },
})
export class Sale {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  /** Absent for a walk-in sale. See the class comment. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Customer' })
  customer?: Types.ObjectId;

  /**
   * The human-readable identifier: `SO-2026-000214`.
   *
   * Assigned by the server from a per-company atomic counter and NEVER changed —
   * it is what a customer is told and what appears on paperwork, so a mutable
   * one would be worse than none. Unique within the company; two tenants may
   * both hold SO-2026-000001.
   */
  @Prop({ type: String, required: true, trim: true, maxlength: SALE_NUMBER_MAX_LENGTH })
  salesOrderNumber: string;

  @Prop({
    type: String,
    required: true,
    enum: Object.values(SaleStatus),
    default: SaleStatus.DRAFT,
  })
  status: SaleStatus;

  /** The date the sale is made, as the business means it. Server-normalised. */
  @Prop({ type: Date, required: true })
  orderDate: Date;

  @Prop({ type: [SaleItemSchema], required: true, default: [] })
  items: SaleItem[];

  /**
   * The sale's value in INTEGER PAISE: the sum of `quantity ×
   * unitSellingPricePaise` across the items.
   *
   * STORED, but only ever written by the server, and recomputed from the items
   * on every mutation that can change them. Stored so the list screen can show a
   * sale's value without loading its lines.
   *
   * No tax and no discount — Phase 7 implements neither, and a `subtotal` that
   * silently meant something else later would be a trap.
   */
  @Prop({
    type: Number,
    required: true,
    default: 0,
    min: 0,
    validate: { validator: Number.isInteger, message: 'subtotalPaise must be an integer' },
  })
  subtotalPaise: number;

  @Prop({ type: String, trim: true, maxlength: SALE_NOTES_MAX_LENGTH })
  notes?: string;

  /** Taken from the authenticated request, never from the body. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true })
  createdBy: Types.ObjectId;

  @Prop({ type: Date })
  confirmedAt?: Date;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' })
  confirmedBy?: Types.ObjectId;

  @Prop({ type: Date })
  cancelledAt?: Date;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'User' })
  cancelledBy?: Types.ObjectId;

  /**
   * Set when stock leaves. ITS PRESENCE IS WHAT MAKES FULFILMENT ONCE-ONLY —
   * the conditional update that sets it requires it to be absent, so a second
   * fulfilment cannot match however the status is racing.
   */
  @Prop({ type: SaleStockEventSchema })
  fulfillment?: SaleStockEvent;

  /** Set when stock comes back. Same role for returns. */
  @Prop({ type: SaleStockEventSchema })
  returnRecord?: SaleStockEvent;

  createdAt: Date;
  updatedAt: Date;
}

export type SaleDocument = HydratedDocument<Sale>;

export const SaleSchema = SchemaFactory.createForClass(Sale);

/* -------------------------------------------------------------------------- */
/* Indexes                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The identity guard. Unique PER COMPANY — SO-2026-000001 exists in every tenant
 * that has sold anything this year, and that is correct.
 *
 * Also the lookup behind searching by sale number, which is how somebody holding
 * a printed receipt finds it.
 *
 * NOTE: `DatabaseModule` sets `autoIndex: false` in production. Run
 * `pnpm --filter @stocker/api sync:indexes` after deploying.
 */
SaleSchema.index({ company: 1, salesOrderNumber: 1 }, { unique: true });

/**
 * THE FULFILMENT IDEMPOTENCY GUARD.
 *
 * PARTIAL, because most sales have no fulfilment and a plain unique index would
 * treat every unfulfilled sale as a duplicate of the others. `$type: 'string'`
 * rather than `$exists: true`: an explicitly null key would satisfy `$exists`
 * and two of them would then collide, which is the same trap the catalog's
 * barcode index avoids.
 *
 * It settles the race the fingerprint check cannot — two concurrent requests
 * with one key, neither able to see the other. One write wins; the loser's
 * transaction aborts on the duplicate and the service re-reads and replays.
 */
SaleSchema.index(
  { company: 1, 'fulfillment.idempotencyKey': 1 },
  { unique: true, partialFilterExpression: { 'fulfillment.idempotencyKey': { $type: 'string' } } },
);

/** The same guard for returns, in its own namespace. */
SaleSchema.index(
  { company: 1, 'returnRecord.idempotencyKey': 1 },
  { unique: true, partialFilterExpression: { 'returnRecord.idempotencyKey': { $type: 'string' } } },
);

/** The default list, and the list filtered by status. */
SaleSchema.index({ company: 1, status: 1, createdAt: -1 });

/** The list with no status filter. */
SaleSchema.index({ company: 1, createdAt: -1 });

/**
 * "Everything this customer has bought" — the customer sales-history endpoint.
 * Sparse, because walk-in sales carry no customer and indexing their absence
 * would cost a write for a row no query wants.
 */
SaleSchema.index({ company: 1, customer: 1, createdAt: -1 }, { sparse: true });

/** Sorting and filtering by the commercial date rather than by row age. */
SaleSchema.index({ company: 1, orderDate: -1 });

/**
 * "Which sales have this variant on them?" — the multikey index that pays for
 * embedding. Without it that question is a collection scan.
 */
SaleSchema.index({ company: 1, 'items.variant': 1 });

/**
 * WHEN THE GOODS ACTUALLY LEFT. Added by Phase 8 for the sales reports.
 *
 * Every sales metric is measured against `fulfillment.at` rather than `createdAt`
 * or `orderDate`, because those record when somebody typed the sale in and when
 * they dated it — neither is when stock moved. A sale drafted on Friday and
 * fulfilled on Monday belongs to Monday's takings.
 *
 * NOT SERVED BY `{company, status, createdAt}`. That index gives tight bounds on
 * the first two keys and then leaves the date as a residual filter, so producing
 * one month means touching every fulfilled sale the company has ever made — cost
 * that grows with history rather than with the period asked for.
 *
 * DELIBERATELY NOT PARTIAL, though only fulfilled sales carry the field. A
 * partial index is usable only when the query's own predicate provably satisfies
 * the filter expression, and a range on a date is a weaker guarantee than the
 * planner needs to be relied on. The unfulfilled sales cost one null key each,
 * which is a much better trade than an index the planner quietly declines to
 * use. `reports.e2e.spec` asserts the plan actually uses it.
 *
 * Serves: sales KPIs, the sales trend, top-selling products, top customers.
 */
SaleSchema.index({ company: 1, 'fulfillment.at': 1 });

/**
 * WHEN GOODS CAME BACK. Added by Phase 8 for the returns metrics.
 *
 * Separate from the fulfilment index because a return is its own event on its
 * own date: a sale fulfilled in March and returned in April is March's sale and
 * April's return, and one index cannot answer both questions.
 *
 * Serves: returned-sales KPIs, and the returns series on the sales report.
 */
SaleSchema.index({ company: 1, 'returnRecord.at': 1 });
