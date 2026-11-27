import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { MAX_PRICE_PAISE, MIN_PRICE_PAISE } from '@/common/money';

import { InventoryLocation } from '../enums/inventory-location.enum';
import { MovementReferenceType, MovementType } from '../enums/movement-type.enum';
import { MAX_INVENTORY_QUANTITY } from './inventory.schema';

export const IDEMPOTENCY_KEY_MAX_LENGTH = 128;
export const IDEMPOTENCY_KEY_MIN_LENGTH = 8;
export const MOVEMENT_REASON_MAX_LENGTH = 300;

/** Letters, digits, hyphen and underscore — a ULID, a UUID or a nanoid all fit. */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]+$/;

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * One entry in the stock ledger. APPEND-ONLY.
 *
 * This is the audit trail, and it is written to answer, for any change ever
 * made: who, what, how much, where, when, why, what it was before, what it was
 * after, and on whose authority.
 *
 * IMMUTABLE by design. No endpoint updates or deletes a movement — there is no
 * `PATCH /inventory/movements/:id` and there never should be. A mistake is
 * corrected by recording a further operation, so the correction is itself part
 * of the history rather than a silent rewrite of it. That is the whole point of
 * a ledger: the past must stay legible even when it was wrong.
 *
 * `inventoryBefore` and `inventoryAfter` are SNAPSHOTS taken at the moment of
 * the change. They are never recomputed from the current position, because the
 * question a ledger answers is what things were like then, not now.
 *
 * @see docs/inventory.md
 */
@Schema({
  timestamps: { createdAt: true, updatedAt: false },
  collection: 'inventory_movements',
  toJSON: { transform: toClientJson },
})
export class InventoryMovement {
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'ProductVariant', required: true })
  variant: Types.ObjectId;

  @Prop({ type: String, enum: Object.values(MovementType), required: true })
  type: MovementType;

  /**
   * Units moved.
   *
   * SIGNED only for ADJUSTMENT, where the sign IS the meaning — `-3` is three
   * units written off, `+3` is three found. Every other type carries a positive
   * quantity and takes its direction from `type`, so a SALE of 5 is
   * `quantity: 5`, not `-5`. Reading the ledger therefore never requires
   * knowing which convention a row used.
   */
  @Prop({
    type: Number,
    required: true,
    min: -MAX_INVENTORY_QUANTITY,
    max: MAX_INVENTORY_QUANTITY,
    validate: { validator: Number.isInteger, message: 'quantity must be an integer' },
  })
  quantity: number;

  /**
   * The position this entry describes.
   *
   * Always set, including for transfers: the OUT leg carries the source and the
   * IN leg carries the destination. That way "everything that happened at the
   * Shop" is one indexed query on this field, with no need to check two columns
   * or know which leg is which.
   */
  @Prop({ type: String, enum: Object.values(InventoryLocation), required: true })
  location: InventoryLocation;

  /**
   * The OTHER end of a transfer. Absent on every other type.
   *
   * On a TRANSFER_OUT this is where the stock went; on a TRANSFER_IN, where it
   * came from. Two legs, each readable on its own, each pointing at the other.
   */
  @Prop({ type: String, enum: Object.values(InventoryLocation) })
  counterpartLocation?: InventoryLocation;

  /** Quantity at `location` immediately BEFORE this entry was applied. */
  @Prop({ type: Number, required: true, min: 0, max: MAX_INVENTORY_QUANTITY })
  inventoryBefore: number;

  /** Quantity at `location` immediately AFTER. */
  @Prop({ type: Number, required: true, min: 0, max: MAX_INVENTORY_QUANTITY })
  inventoryAfter: number;

  /**
   * The document that raised this movement, when one did.
   *
   * PURCHASE_ORDER or SALE is what distinguishes stock a purchase receipt or a
   * sale generated from stock a person keyed in. Hand-driven work carries no
   * reference, except a transfer: its legs carry TRANSFER and point at their
   * transfer record.
   */
  @Prop({ type: String, enum: Object.values(MovementReferenceType) })
  referenceType?: MovementReferenceType;

  @Prop({ type: SchemaTypes.ObjectId })
  referenceId?: Types.ObjectId;

  /**
   * What one unit cost, in INTEGER PAISE, at the moment this stock arrived.
   *
   * Absent unless the movement had a price attached to it — which today means a
   * purchase receipt (Phase 6). A manual stock-in has no agreed price, and
   * inventing one from the catalog's default would put a number in the ledger
   * that nobody actually agreed to.
   *
   * A SNAPSHOT, like `inventoryBefore`/`inventoryAfter`. It records what was
   * paid for THESE units on THIS day; it is never recomputed, and it is not the
   * product's current purchase price. Receiving deliberately does not write back
   * to the catalog — the purchase order stays the commercial source of truth.
   *
   * Stored so a future weighted-average or FIFO valuation can be built from what
   * the ledger already holds — quantity, unit cost, date and reference — rather
   * than from a reconstruction. No cost accounting is implemented yet, and none
   * should be inferred from this field's presence.
   */
  @Prop({
    type: Number,
    min: MIN_PRICE_PAISE,
    max: MAX_PRICE_PAISE,
    validate: { validator: Number.isInteger, message: 'unitCostPaise must be an integer' },
  })
  unitCostPaise?: number;

  /**
   * The client-supplied key that made the operation replayable.
   *
   * Shared by BOTH legs of a transfer — one operation, one key, two entries —
   * which is why the unique index below includes `type`.
   */
  @Prop({
    type: String,
    required: true,
    trim: true,
    maxlength: IDEMPOTENCY_KEY_MAX_LENGTH,
  })
  idempotencyKey: string;

  /**
   * A digest of the request that produced this entry.
   *
   * The real idempotency contract: a repeat of the same key is a REPLAY only if
   * this matches. If it differs, the key is being reused for a different
   * operation and the request is refused. Comparing a hash rather than the
   * payload keeps the stored form small and avoids putting request bodies in the
   * ledger.
   */
  @Prop({ type: String, required: true })
  requestFingerprint: string;

  @Prop({ type: String, trim: true, maxlength: MOVEMENT_REASON_MAX_LENGTH })
  reason?: string;

  /**
   * WHO did it — taken from the authenticated request context, never from the
   * request body. A client cannot attribute a movement to somebody else; there
   * is no field on any DTO that would let it try.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'User', required: true })
  performedBy: Types.ObjectId;

  /**
   * Assigned by the SERVER, in UTC. Never taken from the device — a phone with a
   * wrong clock must not be able to reorder the ledger.
   */
  createdAt: Date;
}

export type InventoryMovementDocument = HydratedDocument<InventoryMovement>;

export const InventoryMovementSchema = SchemaFactory.createForClass(InventoryMovement);

/* -------------------------------------------------------------------------- */
/* Indexes                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The idempotency guard.
 *
 * `type` is part of the key because ONE operation can write TWO entries: a
 * transfer's OUT and IN legs share an idempotency key, and a unique index on
 * `(company, idempotencyKey)` alone would reject the second leg of every
 * transfer ever made.
 *
 * Including `type` does NOT weaken the contract, because the index is only a
 * race guard. The contract itself is the `requestFingerprint` comparison in
 * InventoryWriteService, which runs first and rejects a reused key whatever
 * operation it was reused for. The index exists to settle the case where two
 * concurrent requests both pass that check because neither can see the other —
 * one insert wins, the loser catches the duplicate, re-reads, and either
 * replays or reports the conflict.
 *
 * See "Idempotency" in docs/inventory.md for the exact semantics.
 */
InventoryMovementSchema.index(
  { company: 1, idempotencyKey: 1, type: 1 },
  { unique: true },
);

/** The default history feed: everything, newest first. */

/* -------------------------------------------------------------------------- */
/* EVERY FEED INDEX ENDS IN `_id`                                             */
/*                                                                            */
/* `MOVEMENT_SORT_SPECS` sorts by `{ createdAt, _id }`, and the tiebreaker is  */
/* not optional: two movements written inside the same millisecond — which a   */
/* transfer's two legs always are — would otherwise page unstably.             */
/*                                                                            */
/* An index that stops at `createdAt` cannot serve that sort, so MongoDB       */
/* sorts the whole matching set in memory for every page. Measured on 20,000   */
/* movements during the Phase 13 performance check: 20,006 keys examined and   */
/* 92ms to return 20 rows, versus 20 keys and under a millisecond once `_id`   */
/* is in the key.                                                             */
/*                                                                            */
/* Declared descending, matching the NEWEST default. OLDEST is the exact       */
/* inverse of the whole key, which the same index serves scanned backwards.    */
/* -------------------------------------------------------------------------- */
InventoryMovementSchema.index({ company: 1, createdAt: -1, _id: -1 });

/** One variant's history — what the inventory detail screen shows. */
InventoryMovementSchema.index({ company: 1, variant: 1, createdAt: -1, _id: -1 });

/**
 * One POSITION's history — `GET /inventory/:id/movements` (Phase 13).
 *
 * `location` sits between the variant and the sort key because that endpoint
 * always supplies both: it reads the position first and filters by the variant
 * AND the location it holds. Without `location` in the key, a variant stocked
 * at both places scans the other location's entries and discards them, which on
 * a long-lived position is most of what it reads.
 */
InventoryMovementSchema.index({ company: 1, variant: 1, location: 1, createdAt: -1, _id: -1 });

/** "What happened at the Shop today?" */
InventoryMovementSchema.index({ company: 1, location: 1, createdAt: -1, _id: -1 });

/** Filtering history by cause — every sale, every adjustment. */
InventoryMovementSchema.index({ company: 1, type: 1, createdAt: -1, _id: -1 });

/**
 * "What did this person do?" — the query an audit actually starts from, and the
 * reason `performedBy` is stored rather than merely logged.
 */
InventoryMovementSchema.index({ company: 1, performedBy: 1, createdAt: -1, _id: -1 });

/**
 * "Everything that arrived against this purchase order."
 *
 * Added by Phase 6, exactly as the Phase 5 comment here anticipated: the index
 * was withheld until something populated the fields, and purchase receipts now
 * do. It serves the purchase detail screen's movement list and the ledger
 * reconciliation that proves a receipt moved the stock it claimed to.
 *
 * `createdAt` completes it so the movements for one order come back in order
 * without a sort stage.
 */
InventoryMovementSchema.index({ company: 1, referenceType: 1, referenceId: 1, createdAt: -1, _id: -1 });
