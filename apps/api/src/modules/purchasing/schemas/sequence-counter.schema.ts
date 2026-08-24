import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument } from 'mongoose';

/**
 * A monotonic counter, one document per (company, purpose, period).
 *
 * WHY THIS EXISTS. Purchase orders need a human-readable number, and the obvious
 * implementation — count the existing orders and add one — is WRONG under
 * concurrency: two requests that count at the same moment both get N and both
 * try to write N+1. That is not a rare race; it is the normal outcome of two
 * people pressing the button together.
 *
 * `$inc` on a single document is atomic in MongoDB, so an upserting
 * `findOneAndUpdate` hands each caller a distinct value with no coordination and
 * no lock. That is the whole mechanism: one small document, one atomic operator.
 *
 * The `_id` IS the key — `<companyId>:po:<year>` — so there is no index to
 * maintain and no chance of two rows for the same sequence. Embedding the
 * company id is what keeps tenants' numbering independent; it leaks nothing,
 * because a company id is not a secret and this collection is never served to a
 * client.
 *
 * @see docs/purchasing.md — "Purchase order numbers"
 */
@Schema({ collection: 'sequence_counters', timestamps: true })
export class SequenceCounter {
  /** `<companyId>:po:<year>`. Assigned explicitly, never auto-generated. */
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

/** Builds the counter key for a company's purchase-order sequence in one year. */
export function purchaseOrderCounterId(companyId: string, year: number): string {
  return `${companyId}:po:${String(year)}`;
}
