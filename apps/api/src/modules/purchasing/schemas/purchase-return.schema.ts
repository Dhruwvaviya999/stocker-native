import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { MAX_PRICE_PAISE, MIN_PRICE_PAISE } from '@/common/money';
import { InventoryLocation } from '@/modules/inventory/enums/inventory-location.enum';
import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  MOVEMENT_REASON_MAX_LENGTH,
} from '@/modules/inventory/schemas/inventory-movement.schema';

import { MAX_ORDER_QUANTITY } from './purchase-order.schema';

export const PURCHASE_RETURN_REASON_MAX_LENGTH = MOVEMENT_REASON_MAX_LENGTH;

/** Prefix of the idempotency key each return line's movement is written under. */
export const PURCHASE_RETURN_MOVEMENT_KEY_PREFIX = 'pret_';

/**
 * The movement key for one line of one return. Derived from ids minted before
 * the transaction, so a retried transaction writes the same keys and the ledger
 * cannot double-count.
 */
export function purchaseReturnMovementKey(
  returnId: Types.ObjectId,
  lineId: Types.ObjectId,
): string {
  return `${PURCHASE_RETURN_MOVEMENT_KEY_PREFIX}${returnId.toHexString()}_${lineId.toHexString()}`;
}

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

@Schema({ _id: true })
export class PurchaseReturnLine {
  _id: Types.ObjectId;

  /** The purchase order line the goods were received on. */
  @Prop({ type: SchemaTypes.ObjectId, required: true })
  purchaseOrderItem: Types.ObjectId;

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

  /** INTEGER PAISE. The price the goods were bought at, copied from the order line. */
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

  /** The PURCHASE_RETURN movement this line wrote. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'InventoryMovement', required: true })
  movement: Types.ObjectId;
}

export const PurchaseReturnLineSchema = SchemaFactory.createForClass(PurchaseReturnLine);

/**
 * Goods sent back to the supplier against one purchase order, from one location.
 *
 * The counterpart of PurchaseReceipt: written in the same transaction as the
 * PURCHASE_RETURN movements and the order lines' `returnedQuantity`, so the
 * document, the ledger and the order cannot disagree. Immutable once written.
 */
@Schema({
  timestamps: { createdAt: true, updatedAt: false },
  collection: 'purchase_returns',
  toJSON: { transform: toClientJson },
})
export class PurchaseReturn {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'PurchaseOrder', required: true })
  purchaseOrder: Types.ObjectId;

  /** Denormalised so a return reads on its own. */
  @Prop({ type: String, required: true, trim: true })
  purchaseOrderNumber: string;

  /** Where the goods left from. One location per return. */
  @Prop({ type: String, required: true, enum: Object.values(InventoryLocation) })
  location: InventoryLocation;

  @Prop({ type: [PurchaseReturnLineSchema], required: true })
  lines: PurchaseReturnLine[];

  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true })
  returnedBy: Types.ObjectId;

  @Prop({ type: Date, required: true })
  returnedAt: Date;

  @Prop({ type: String, trim: true, maxlength: PURCHASE_RETURN_REASON_MAX_LENGTH })
  reason?: string;

  @Prop({ type: String, required: true, trim: true, maxlength: IDEMPOTENCY_KEY_MAX_LENGTH })
  idempotencyKey: string;

  /** Fingerprint of the request, so a reused key with a different body is refused. */
  @Prop({ type: String, required: true })
  requestFingerprint: string;

  createdAt: Date;
}

export type PurchaseReturnDocument = HydratedDocument<PurchaseReturn>;

export const PurchaseReturnSchema = SchemaFactory.createForClass(PurchaseReturn);

/** One return per idempotency key per company — the replay guarantee. */
PurchaseReturnSchema.index({ company: 1, idempotencyKey: 1 }, { unique: true });

/** An order's return history (`GET /purchase-orders/:id/returns`). */
PurchaseReturnSchema.index({ company: 1, purchaseOrder: 1, createdAt: -1 });
