import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { type HydratedDocument, SchemaTypes, Types } from 'mongoose';

import { InventoryLocation } from '../enums/inventory-location.enum';
import { StockState } from '../enums/stock-state.enum';
import { MAX_REORDER_VALUE } from '../stock-state';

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

  /* ------------------------------------------------------------------ */
  /* Reorder policy (Phase 12)                                          */
  /* ------------------------------------------------------------------ */

  /**
   * At or below this many units, the position needs attention.
   *
   * ON THE POSITION, NOT ON THE VARIANT, and that is a deliberate modelling
   * choice rather than convenience. The same shoe needs different thresholds
   * in different places: five pairs is comfortable on a shop floor and
   * alarming in a warehouse that supplies four shops. A threshold on the
   * variant would force one number onto both.
   *
   * `null` means NO POLICY, which is the default and is not the same as zero.
   * Zero means "tell me only when it is empty"; null means "I have not decided,
   * so do not guess" — see `calculateStockState`. Every position that existed
   * before Phase 12 reads back as null, so nothing acquires a threshold
   * silently.
   */
  @Prop({ type: Number, required: false, default: null, min: 0, max: MAX_REORDER_VALUE })
  reorderPoint: number | null;

  /**
   * The quantity to replenish back up to.
   *
   * Used for one thing: `max(reorderTarget - quantity, 0)` is shown as a
   * suggestion. Nothing acts on it. No purchase order is created from it, by
   * anything.
   */
  @Prop({ type: Number, required: false, default: null, min: 0, max: MAX_REORDER_VALUE })
  reorderTarget: number | null;

  /**
   * Whether this position participates in alerting at all.
   *
   * Separate from clearing the thresholds, because the two mean different
   * things: clearing them forgets the numbers, this keeps them and mutes the
   * position. The case it exists for is a line being discontinued — the policy
   * is still the right policy, and nobody wants to be told about it daily
   * while the last units sell through.
   *
   * Defaults to true. A muted position still has an accurate `stockState`; it
   * simply produces no notifications.
   */
  @Prop({ type: Boolean, required: true, default: true })
  isReorderEnabled: boolean;

  /* ------------------------------------------------------------------ */
  /* Derived state (Phase 12)                                           */
  /* ------------------------------------------------------------------ */

  /**
   * Whether this position is NORMAL, LOW or OUT_OF_STOCK.
   *
   * DERIVED, NEVER CLIENT-SUPPLIED. There is no endpoint that sets it. Every
   * write goes through the atomic update in `InventoryWriteService`, which
   * recomputes it from the new quantity inside the same database operation
   * that changes the quantity — so the two can never disagree, even under
   * concurrent mutations.
   *
   * Stored rather than computed on read because the low-stock screen asks the
   * question across a whole company; see the enum's own note.
   */
  @Prop({
    type: String,
    enum: Object.values(StockState),
    required: true,
    default: StockState.NORMAL,
  })
  stockState: StockState;

  /**
   * The state this position was in before the most recent change.
   *
   * Written by the same atomic operation, which is what makes it trustworthy:
   * the post-commit notification decision reads a `from -> to` pair that the
   * database computed, not one this process assembled from two separate reads
   * that another request could have interleaved with.
   */
  @Prop({
    type: String,
    enum: Object.values(StockState),
    required: true,
    default: StockState.NORMAL,
  })
  previousStockState: StockState;

  /**
   * Incremented once per STATE CHANGE. Not per mutation.
   *
   * The deduplication key for notifications, and the reason it exists at all.
   * `NORMAL -> LOW -> NORMAL -> LOW` is two separate low-stock events and must
   * produce two notifications; twenty mutations that never leave LOW are one
   * event and must produce one. A timestamp cannot tell those apart, and
   * neither can the state alone.
   *
   * Because the increment happens inside the same atomic update as the
   * quantity change, two concurrent mutations that both cross the threshold
   * cannot be handed the same version — so the unique partial index on
   * `(company, recipient, referenceId, stateVersion, type)` in the notification
   * collection turns a race into one insert and one harmless duplicate-key,
   * rather than two alerts.
   */
  @Prop({ type: Number, required: true, default: 0, min: 0 })
  stateVersion: number;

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

/* -------------------------------------------------------------------------- */
/* WHY EVERY SORT INDEX ENDS IN `_id`                                         */
/*                                                                            */
/* Every sort this module issues carries `_id` as a tiebreaker — see           */
/* `INVENTORY_SORT_SPECS`. Without it, two positions with the same `updatedAt` */
/* can come back in a different order on each request, and a paginated list    */
/* then shows one twice and skips the other.                                   */
/*                                                                            */
/* That tiebreaker has to be IN THE INDEX or it defeats it. MongoDB can only   */
/* serve a sort from an index when the index covers the whole sort key, and    */
/* `_id` is not implied — so an index ending at `updatedAt` forces a blocking   */
/* in-memory SORT of every matching document, on every page.                  */
/*                                                                            */
/* Measured on 5,000 positions during the Phase 13 performance check:          */
/*                                                                            */
/*     without `_id`   SORT <- FETCH <- IXSCAN    5,002 keys    45ms           */
/*     with `_id`      LIMIT <- FETCH <- IXSCAN       20 keys     0ms          */
/*                                                                            */
/* The cost grows linearly and does not merely get slow: a blocking sort is    */
/* capped at 32MB, so a large enough company would see these queries FAIL      */
/* rather than degrade.                                                        */
/*                                                                            */
/* Each index below is declared in the direction of the DEFAULT sort. The      */
/* opposite direction is the exact inverse of the whole key, which MongoDB     */
/* serves by scanning the same index backwards — so one index covers both.     */
/* -------------------------------------------------------------------------- */

InventorySchema.index({ company: 1, variant: 1, location: 1 }, { unique: true });

/**
 * The location filter — "everything in the Godown", in the default order.
 *
 * `updatedAt` and `_id` trail the filter so the list's own sort is served by
 * the same index rather than by a blocking sort of everything at that location.
 */
InventorySchema.index({ company: 1, location: 1, updatedAt: -1, _id: -1 });

/**
 * "Where is this variant?" AND the catalog-scoped list, in the default order.
 *
 * ============ WHY THE SORT KEY IS HERE AND NOT ON A SECOND INDEX ============
 * Two questions, one index. The equality lookup the detail screen makes —
 * `{ company, variant }` — is answered by the prefix; it does not need the tail.
 *
 * The list is what needs the tail. `search`, `category`, `brand` and `product`
 * all resolve to a set of variants and arrive here as `variant: { $in: [...] }`
 * with the ordinary `{ updatedAt, _id }` sort on top. Stopping this index at
 * `variant` left MongoDB no index that covered both, so it read the matches and
 * SORTED THEM IN MEMORY — the same defect the sort indexes below were fixed for,
 * surviving on the one path that reaches inventory through the catalog.
 *
 * With the sort key in the index, a bounded `$in` is exploded into one scan per
 * variant and merged in order (SORT_MERGE), which is not a blocking sort:
 *
 *     30 variants     SORT<-FETCH<-IXSCAN   61 keys, 60 docs fetched
 *                 ->  SORT_MERGE            43 keys, 20 docs fetched
 *     200 variants    IXSCAN on updatedAt  296 keys, 296 docs fetched
 *                 ->  SORT_MERGE           219 keys, 20 docs fetched
 *
 * Past roughly 200 values MongoDB stops exploding the `$in` and scans the
 * `{ company, updatedAt, _id }` index instead, filtering as it goes — still no
 * blocking sort, and the scope is capped at MAX_RESOLVED_VARIANTS anyway.
 *
 * NOT A NEW INDEX: `{ company, variant }` was a prefix of the unique
 * `{ company, variant, location }` above and served nothing that index did not.
 * Extending it costs two more keys and removes the redundancy.
 * ===========================================================================
 */
InventorySchema.index({ company: 1, variant: 1, updatedAt: -1, _id: -1 });

/**
 * The default list order: most recently moved first, which is what an operator
 * wants to see.
 */
InventorySchema.index({ company: 1, updatedAt: -1, _id: -1 });

/**
 * The quantity sort and the in-stock / out-of-stock filter.
 *
 * Worth its write cost because "what have we run out of?" is the question this
 * screen exists to answer, and a collection scan to sort by quantity would
 * degrade exactly as the catalog grows.
 */
InventorySchema.index({ company: 1, quantity: 1, _id: 1 });

/**
 * The low-stock screen: "what needs attention, most recently changed first?".
 *
 * Section 77 requires this query to be index-friendly rather than a scan of
 * every position, and this is the index that makes it one. `stockState` leads
 * because it is the equality (or small `$in`) predicate; `updatedAt` follows so
 * the sort is served by the same index rather than by an in-memory sort of
 * whatever the match returned.
 */
InventorySchema.index({ company: 1, stockState: 1, updatedAt: -1, _id: -1 });

/**
 * The low-stock screen's OWN order: emptiest first.
 *
 * Distinct from the index above, and it earns that. `lowStock` defaults to
 * `quantity` ascending — on a list of things needing attention the ones nearest
 * zero are the ones somebody should act on — and a `stockState` index ordered by
 * `updatedAt` cannot serve that sort at all. With the two states arriving as a
 * small `$in`, MongoDB scans this index once per state and merges them in
 * order, which is what keeps the screen off a blocking sort.
 */
InventorySchema.index({ company: 1, stockState: 1, quantity: 1, _id: 1 });

/**
 * The same question narrowed to one place — "what is running out in the Shop?".
 *
 * Worth its own index rather than relying on the one above: with `location`
 * absent from the key, a location filter becomes a post-match filter over every
 * low position in the company, and the shop is usually the smaller half.
 */
InventorySchema.index({ company: 1, location: 1, stockState: 1, updatedAt: -1, _id: -1 });
