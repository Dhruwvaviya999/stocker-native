import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { InventoryLocation } from '../enums/inventory-location.enum';

/**
 * Upper bound on a single stored position.
 *
 * Not arbitrary: it is a validation guard. A quantity field is a common place
 * for a fat-fingered extra zero, and ten million units of one variant at one
 * location is far past anything real while staying nowhere near
 * Number.MAX_SAFE_INTEGER, so arithmetic on it can never lose precision.
 */
export const MAX_INVENTORY_QUANTITY = 10_000_000;

/** Drops the Mongoose version key and renames `_id` to the `id` clients use. */
function toClientJson(_doc: unknown, ret: Record<string, unknown>): Record<string, unknown> {
  const { _id, __v: _version, ...rest } = ret;
  return _id === undefined ? rest : { id: String(_id), ...rest };
}

/**
 * The CURRENT stock position for one variant at one location.
 *
 * This collection is the authoritative answer to "how many do we have?". The
 * movement ledger is the authoritative answer to "how did it get that way?".
 * Neither is derived from the other at read time — summing a growing ledger on
 * every request is how an inventory screen becomes unusable, and it is why
 * section 52 forbids it.
 *
 * WHAT IS NOT HERE: any product information. `variant` is the catalog identity
 * and the catalog owns it. Copying an article name in would create a second
 * place for it to be wrong.
 *
 * A row is CREATED ON DEMAND by the first movement into that place — there is no
 * provisioning step, and a variant with no rows simply has no stock anywhere.
 * That is also what makes adding a location a one-line enum change.
 *
 * @see docs/inventory.md
 */
@Schema({
  timestamps: true,
  collection: 'inventory',
  toJSON: { transform: toClientJson },
})
export class Inventory {
  /**
   * `SchemaTypes.ObjectId`, NOT `Types.ObjectId` — the latter is the BSON value
   * constructor, which Mongoose silently downgrades to `Mixed`, disabling
   * casting on every query against this path. See CompanyMembership.user.
   */
  @Prop({ type: SchemaTypes.ObjectId, ref: 'Company', required: true })
  company: Types.ObjectId;

  @Prop({ type: SchemaTypes.ObjectId, ref: 'ProductVariant', required: true })
  variant: Types.ObjectId;

  @Prop({ type: String, enum: Object.values(InventoryLocation), required: true })
  location: InventoryLocation;

  /**
   * Units held. A NON-NEGATIVE INTEGER, always.
   *
   * `min: 0` is a schema-level backstop, not the real defence — the guard that
   * actually holds under concurrency is the `quantity: { $gte: n }` condition in
   * the conditional update that decrements it. See InventoryWriteService.
   *
   * Every mutation goes through that service. Nothing in the application sets
   * this field from a client-supplied value, which is why there is no
   * `PATCH /inventory/:id`.
   */
  @Prop({ type: Number, required: true, default: 0, min: 0, max: MAX_INVENTORY_QUANTITY })
  quantity: number;

  createdAt: Date;
  updatedAt: Date;
}

export type InventoryDocument = HydratedDocument<Inventory>;

export const InventorySchema = SchemaFactory.createForClass(Inventory);

/* -------------------------------------------------------------------------- */
/* Indexes — every one exists for a query this phase actually makes.           */
/* `docs/inventory.md` lists the command a production deploy needs, because    */
/* DatabaseModule sets autoIndex: false there.                                */
/* -------------------------------------------------------------------------- */

/**
 * THE integrity rule: exactly one current position per variant per location per
 * company.
 *
 * Load-bearing beyond mere tidiness. Every stock mutation is an upsert on this
 * triple, and it is the unique index that makes two concurrent first-time
 * stock-ins collapse into one row incrementing twice rather than two rows each
 * holding half the stock. Without it the "current quantity" question would have
 * more than one answer.
 */
InventorySchema.index({ company: 1, variant: 1, location: 1 }, { unique: true });

/** The location filter — "everything in the Godown". */
InventorySchema.index({ company: 1, location: 1 });

/** "Where is this variant?", which the detail screen asks for every variant. */
InventorySchema.index({ company: 1, variant: 1 });

/**
 * The default list order: most recently moved first, which is what an operator
 * wants to see. Also serves the quantity sort's tiebreak scan.
 */
InventorySchema.index({ company: 1, updatedAt: -1 });

/**
 * The quantity sort and the in-stock / out-of-stock filter.
 *
 * Worth its write cost because "what have we run out of?" is the question this
 * screen exists to answer, and a collection scan to sort by quantity would
 * degrade exactly as the catalog grows.
 */
InventorySchema.index({ company: 1, quantity: 1 });
