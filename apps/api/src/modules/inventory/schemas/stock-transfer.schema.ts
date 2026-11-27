import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { InventoryLocation } from '../enums/inventory-location.enum';

import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  MOVEMENT_REASON_MAX_LENGTH,
} from './inventory-movement.schema';

/** Sequence purpose for transfer numbers: `TR-2026-000001`. */
export const STOCK_TRANSFER_SEQUENCE = 'stock-transfer';

export function formatTransferNumber(year: number, sequence: number): string {
  return `TR-${String(year)}-${String(sequence).padStart(6, '0')}`;
}

/**
 * One stock transfer between SHOP and GODOWN, as a document a person can
 * quote: "TR-2026-000012, 6 pairs to the shop".
 *
 * The ledger still records the transfer as its two movements (TRANSFER_OUT at
 * the source, TRANSFER_IN at the destination), and the ledger remains the
 * source of truth for quantities. This is the RECORD of the act: written in the
 * same transaction as both movements, which point back at it through
 * `referenceType: TRANSFER`, so the record and the ledger cannot disagree.
 * Immutable once written.
 */
@Schema({
  timestamps: { createdAt: true, updatedAt: false },
  collection: 'stock_transfers',
})
export class StockTransfer {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  /** `TR-<year>-<6 digits>`, unique per company. Gaps are possible; duplicates are not. */
  @Prop({ type: String, required: true, trim: true })
  transferNumber: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'ProductVariant', required: true })
  variant: Types.ObjectId;

  @Prop({ type: String, required: true, enum: Object.values(InventoryLocation) })
  fromLocation: InventoryLocation;

  @Prop({ type: String, required: true, enum: Object.values(InventoryLocation) })
  toLocation: InventoryLocation;

  @Prop({
    type: Number,
    required: true,
    min: 1,
    validate: { validator: Number.isInteger, message: 'quantity must be an integer' },
  })
  quantity: number;

  @Prop({ type: String, trim: true, maxlength: MOVEMENT_REASON_MAX_LENGTH })
  reason?: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true })
  transferredBy: Types.ObjectId;

  /** The TRANSFER_OUT movement, at `fromLocation`. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'InventoryMovement', required: true })
  outMovement: Types.ObjectId;

  /** The TRANSFER_IN movement, at `toLocation`. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'InventoryMovement', required: true })
  inMovement: Types.ObjectId;

  /** The request's key, shared with both movements. */
  @Prop({ type: String, required: true, trim: true, maxlength: IDEMPOTENCY_KEY_MAX_LENGTH })
  idempotencyKey: string;

  createdAt: Date;
}

export type StockTransferDocument = HydratedDocument<StockTransfer>;

export const StockTransferSchema = SchemaFactory.createForClass(StockTransfer);

/** The number a person quotes resolves to exactly one transfer. */
StockTransferSchema.index({ company: 1, transferNumber: 1 }, { unique: true });

/** One record per request: a retried transfer cannot write a second one. */
StockTransferSchema.index({ company: 1, idempotencyKey: 1 }, { unique: true });

/** The transfers list, newest first, optionally for one variant. */
StockTransferSchema.index({ company: 1, createdAt: -1, _id: -1 });
StockTransferSchema.index({ company: 1, variant: 1, createdAt: -1, _id: -1 });
