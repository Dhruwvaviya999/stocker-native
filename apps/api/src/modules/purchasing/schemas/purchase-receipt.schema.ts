import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { MAX_PRICE_PAISE, MIN_PRICE_PAISE } from '@/common/money';
import { InventoryLocation } from '@/modules/inventory/enums/inventory-location.enum';
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  MOVEMENT_REASON_MAX_LENGTH,
} from '@/modules/inventory/schemas/inventory-movement.schema';

import { MAX_ORDER_QUANTITY } from './purchase-order.schema';

export const RECEIPT_NOTES_MAX_LENGTH = MOVEMENT_REASON_MAX_LENGTH;

/**
 * Prefix for the movement idempotency keys a receipt mints.
 *
 * SERVER-OWNED NAMESPACE. Keys shaped like this are generated here and nowhere
 * else; `StockOperationDto` rejects a client-supplied key that starts with it,
 * so a caller of `/inventory/stock-in` cannot collide with — or forge — a key
 * belonging to a purchase receipt.
 */
export const RECEIPT_MOVEMENT_KEY_PREFIX = 'rcpt_';

/**
 * The movement idempotency key for one receipt line.
 *
 * PER LINE, NOT PER RECEIPT, and that is not a detail. Every line of a receipt
 * writes a movement of type PURCHASE, and the ledger's unique index is
 * `(company, idempotencyKey, type)` — so if all lines shared the receipt's key
 * the second line of every multi-line delivery would violate it. A transfer gets
 * away with one key only because its two entries have DIFFERENT types.
 *
 * Derived from the RECEIPT id rather than the purchase order's, because one
 * order is received many times by design; a key derived from the order would
 * make the second delivery look like a replay of the first.
 *
 * `rcpt_` + 24 hex + `_` + 24 hex = 54 characters, well inside the 128 limit and
 * matching the `[A-Za-z0-9_-]` shape the ledger requires.
 *
 * Deterministic in both inputs, so a transaction retry regenerates exactly the
 * same keys rather than a fresh set.
 */
export function receiptMovementKey(receiptId: Types.ObjectId, lineId: Types.ObjectId): string {
  return `${RECEIPT_MOVEMENT_KEY_PREFIX}${receiptId.toHexString()}_${lineId.toHexString()}`;
}

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * One line of a delivery: this many of this variant actually turned up.
 *
 * HAS ITS OWN `_id`, which is what the movement key above is derived from.
 */
@Schema({ _id: true })
export class PurchaseReceiptLine {
  _id: Types.ObjectId;

  /** The order line this satisfies. Lets a receipt be read against the order. */
  @Prop({ type: SchemaTypes.ObjectId, required: true })
  purchaseOrderItem: Types.ObjectId;

  /**
   * COPIED FROM THE STORED ORDER LINE, never from the request body.
   *
   * The receiving request names a line and a quantity; what that line is FOR is
   * already settled by the order. Taking the variant from the client would let a
   * caller receive one product against another's line.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'ProductVariant', required: true })
  variant: Types.ObjectId;

  @Prop({
    type: Number,
    required: true,
    min: 1,
    max: MAX_ORDER_QUANTITY,
    validate: { validator: Number.isInteger, message: 'quantity must be an integer' },
  })
  quantity: number;

  /**
   * INTEGER PAISE, also copied from the order line rather than the request.
   *
   * Snapshotted onto the receipt so the delivery records what these units cost
   * even though the order remains the commercial source. It is the same value
   * that lands on the inventory movement's `unitCostPaise`.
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

  /**
   * The ledger entry this line produced.
   *
   * Written inside the same transaction, so it is a durable link rather than
   * something reconstructed by matching timestamps. It is what makes "which
   * inventory operation did this receipt perform" answerable directly — the
   * movement's own `referenceId` points at the ORDER, which cannot distinguish
   * one delivery from another.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'InventoryMovement', required: true })
  movement: Types.ObjectId;
}

export const PurchaseReceiptLineSchema = SchemaFactory.createForClass(PurchaseReceiptLine);

/**
 * A delivery against a purchase order. IMMUTABLE.
 *
 * The record of what physically arrived, when, from whom, at which location and
 * on whose authority. Nothing updates or deletes one — there is no
 * `PATCH /purchase-orders/:id/receipts/:receiptId` and there must not be. A
 * receipt entered wrongly is corrected by an inventory adjustment, which is
 * itself recorded; rewriting the receipt would leave stock on the shelf that the
 * paperwork no longer explains.
 *
 * ONE RECEIPT TARGETS ONE LOCATION. A delivery split between the shop and the
 * godown is two receipts, which keeps every movement's destination unambiguous
 * and avoids a per-line allocation UI nobody asked for.
 *
 * @see docs/purchasing.md — "Receiving and inventory atomicity"
 */
@Schema({
  timestamps: { createdAt: true, updatedAt: false },
  collection: 'purchase_receipts',
  toJSON: { transform: toClientJson },
})
export class PurchaseReceipt {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'PurchaseOrder', required: true })
  purchaseOrder: Types.ObjectId;

  /**
   * Denormalised from the order, deliberately.
   *
   * A receipt is read in contexts where the order is not loaded — a history feed,
   * an audit export — and the number is immutable once assigned, so the usual
   * objection to copying does not apply: there is no later edit for this copy to
   * drift away from.
   */
  @Prop({ type: String, required: true, trim: true })
  purchaseOrderNumber: string;

  /** Where every unit on this receipt went. Validated against Phase 5's set. */
  @Prop({ type: String, required: true, enum: Object.values(InventoryLocation) })
  location: InventoryLocation;

  @Prop({ type: [PurchaseReceiptLineSchema], required: true })
  lines: PurchaseReceiptLine[];

  /** Taken from the authenticated request, never from the body. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true })
  receivedBy: Types.ObjectId;

  /**
   * SERVER TIME, UTC. Never the device's — a phone with a wrong clock must not
   * be able to reorder a delivery history.
   */
  @Prop({ type: Date, required: true })
  receivedAt: Date;

  @Prop({ type: String, trim: true, maxlength: RECEIPT_NOTES_MAX_LENGTH })
  notes?: string;

  /** The client's key for this delivery. Required — see the unique index below. */
  @Prop({ type: String, required: true, trim: true, maxlength: IDEMPOTENCY_KEY_MAX_LENGTH })
  idempotencyKey: string;

  /**
   * A digest of what was asked for, over the SEMANTIC inputs only: the order,
   * the location, and the sorted (line, quantity) pairs.
   *
   * This is the actual idempotency contract, exactly as in Phase 5: the key is
   * only a race guard, and a repeat is a REPLAY only if this matches. A repeat
   * with the same key but a different set of lines is a client bug and is
   * refused. `notes` is excluded — it is a human remark, not part of what the
   * delivery did.
   */
  @Prop({ type: String, required: true })
  requestFingerprint: string;

  createdAt: Date;
}

export type PurchaseReceiptDocument = HydratedDocument<PurchaseReceipt>;

export const PurchaseReceiptSchema = SchemaFactory.createForClass(PurchaseReceipt);

/* -------------------------------------------------------------------------- */
/* Indexes                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * THE IDEMPOTENCY GUARD, and the reason receiving is safe to retry.
 *
 * Scoped to the company, so two tenants may independently choose the same key.
 * Unlike the ledger's index this needs no `type` discriminator: one delivery is
 * exactly one receipt document, however many lines it carries.
 *
 * It settles the race that the fingerprint check cannot — two concurrent
 * requests carrying the same key, neither able to see the other. One insert
 * wins; the loser's transaction aborts on the duplicate, and the service then
 * re-reads and replays the winner's result.
 */
PurchaseReceiptSchema.index({ company: 1, idempotencyKey: 1 }, { unique: true });

/** The receiving history on the purchase detail screen, newest first. */
PurchaseReceiptSchema.index({ company: 1, purchaseOrder: 1, createdAt: -1 });

/** A company-wide "what arrived recently" feed. */
PurchaseReceiptSchema.index({ company: 1, createdAt: -1 });

/** "What did this person receive?" — where an audit of a delivery starts. */
PurchaseReceiptSchema.index({ company: 1, receivedBy: 1, createdAt: -1 });

/**
 * WHEN THE GOODS ARRIVED. Added by Phase 8 for the purchase reports.
 *
 * `receivedAt` is assigned by the server at insert, so today it sits within
 * microseconds of `createdAt` and the existing `{company, createdAt}` index
 * would answer these queries perfectly well.
 *
 * Indexed separately anyway, because that closeness is a COINCIDENCE of the
 * current implementation rather than a property of the domain. `receivedAt`
 * means "when the delivery arrived" and `createdAt` means "when the row was
 * written"; the day receiving accepts a backdated arrival — a lorry that came in
 * on Friday, keyed on Monday — the two diverge, and every purchase report
 * silently reports the wrong week. One index is a cheap price for a report that
 * cannot be broken by a future feature.
 *
 * Serves: purchase KPIs, the purchase trend, received units.
 */
PurchaseReceiptSchema.index({ company: 1, receivedAt: -1 });
