import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument } from 'mongoose';

/**
 * A monotonic counter, one document per (company, purpose, period).
 *
 * The `_id` IS the key — `<companyId>:<purpose>:<year>` — so there is no index
 * to maintain and no chance of two rows for the same sequence. Embedding the
 * company id keeps tenants' numbering independent; it leaks nothing, because a
 * company id is not a secret and this collection is never served to a client.
 *
 * See `SequenceService` for why `$inc` rather than count-and-add-one.
 */
@Schema({ collection: 'sequence_counters', timestamps: true })
export class SequenceCounter {
  /** `<companyId>:<purpose>:<year>`. Assigned explicitly, never auto-generated. */
  @Prop({ type: String, required: true })
  declare _id: string;

  /** The last value handed out. Starts at 1 for the first caller. */
  @Prop({ type: Number, required: true, default: 0 })
  seq: number;

  createdAt: Date;
  updatedAt: Date;
}

export type SequenceCounterDocument = HydratedDocument<SequenceCounter>;

export const SequenceCounterSchema = SchemaFactory.createForClass(SequenceCounter);

/** Purchase orders. Kept as a constant so the string exists in exactly one place. */
export const PURCHASE_ORDER_SEQUENCE = 'po';

/** Sales orders. */
export const SALE_SEQUENCE = 'so';

/** Builds the counter key. The separator is `:`, which no id or purpose contains. */
export function sequenceCounterId(companyId: string, purpose: string, year: number): string {
  return `${companyId}:${purpose}:${String(year)}`;
}
