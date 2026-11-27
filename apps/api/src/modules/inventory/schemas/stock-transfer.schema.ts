import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { InventoryLocation } from '../enums/inventory-location.enum';

import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  MOVEMENT_REASON_MAX_LENGTH,
} from './inventory-movement.schema';
import { MAX_INVENTORY_QUANTITY } from './inventory.schema';

/** Sequence purpose for transfer numbers: `TR-2026-000001`. */
export const STOCK_TRANSFER_SEQUENCE = 'stock-transfer';

/** Lines in one transfer. A full delivery's worth of sizes, not a warehouse move. */
export const MAX_TRANSFER_LINES = 100;

/**
 * Prefix of the movement keys a MULTI-line transfer's legs are written under.
 * Reserved: a client key may not start with it.
 */
export const TRANSFER_LINE_KEY_PREFIX = 'trf_';

export function formatTransferNumber(year: number, sequence: number): string {
  return `TR-${String(year)}-${String(sequence).padStart(6, '0')}`;
}

/**
 * The ledger key both legs of one line carry.
 *
 * A ONE-line transfer keeps the request's own key, exactly as transfers always
 * have. A multi-line transfer cannot — the ledger allows one TRANSFER_OUT and
 * one TRANSFER_IN per key — so each line gets a key derived from the transfer's
 * pre-minted id. Derived, not random: a retried transaction writes the same keys.
 */
export function transferLineKey(
  requestKey: string,
  transferId: Types.ObjectId,
  lineIndex: number,
  lineCount: number,
): string {
  return lineCount === 1
    ? requestKey
    : `${TRANSFER_LINE_KEY_PREFIX}${transferId.toHexString()}_${String(lineIndex)}`;
}

@Schema({ _id: false })
export class StockTransferLine {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'ProductVariant', required: true })
  variant: Types.ObjectId;

  @Prop({
    type: Number,
    required: true,
    min: 1,
    max: MAX_INVENTORY_QUANTITY,
    validate: { validator: Number.isInteger, message: 'quantity must be an integer' },
  })
  quantity: number;

  /** The TRANSFER_OUT movement, at `fromLocation`. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'InventoryMovement', required: true })
  outMovement: Types.ObjectId;

  /** The TRANSFER_IN movement, at `toLocation`. */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'InventoryMovement', required: true })
  inMovement: Types.ObjectId;
}

export const StockTransferLineSchema = SchemaFactory.createForClass(StockTransferLine);

/**
 * One stock transfer between SHOP and GODOWN, as a document a person can
 * quote: "TR-2026-000012, 14 pairs across 5 sizes to the shop".
 *
 * The ledger still records each line as its two movements (TRANSFER_OUT at the
 * source, TRANSFER_IN at the destination), and the ledger remains the source of
 * truth for quantities. This is the RECORD of the act: written first, in the
 * same transaction as every movement, which point back at it through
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

  @Prop({ type: String, required: true, enum: Object.values(InventoryLocation) })
  fromLocation: InventoryLocation;

  @Prop({ type: String, required: true, enum: Object.values(InventoryLocation) })
  toLocation: InventoryLocation;

  /** At least one; each variant at most once. */
  @Prop({ type: [StockTransferLineSchema], required: true })
  lines: StockTransferLine[];

  /** Sum of the lines' quantities, stored so the list does not add them up per row. */
  @Prop({ type: Number, required: true, min: 1 })
  totalQuantity: number;

  @Prop({ type: String, trim: true, maxlength: MOVEMENT_REASON_MAX_LENGTH })
  reason?: string;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true })
  transferredBy: Types.ObjectId;

  /** The request's key: the replay guarantee for the whole transfer. */
  @Prop({ type: String, required: true, trim: true, maxlength: IDEMPOTENCY_KEY_MAX_LENGTH })
  idempotencyKey: string;

  /** Fingerprint of the request, so a reused key with a different body is refused. */
  @Prop({ type: String, required: true })
  requestFingerprint: string;

  createdAt: Date;
}

export type StockTransferDocument = HydratedDocument<StockTransfer>;

export const StockTransferSchema = SchemaFactory.createForClass(StockTransfer);

/** The number a person quotes resolves to exactly one transfer. */
StockTransferSchema.index({ company: 1, transferNumber: 1 }, { unique: true });

/** One record per request: a retried or doubled transfer cannot write a second one. */
StockTransferSchema.index({ company: 1, idempotencyKey: 1 }, { unique: true });

/** The transfers list, newest first, optionally for one variant. */
StockTransferSchema.index({ company: 1, createdAt: -1, _id: -1 });
StockTransferSchema.index({ company: 1, 'lines.variant': 1, createdAt: -1, _id: -1 });
