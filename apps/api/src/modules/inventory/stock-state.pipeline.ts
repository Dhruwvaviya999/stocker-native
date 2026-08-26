import type { PipelineStage } from 'mongoose';

import { StockState } from './enums/stock-state.enum';

/**
 * The stock-state derivation, expressed as an aggregation-pipeline update so
 * MongoDB performs it atomically alongside the quantity change.
 *
 * ===================== WHY A PIPELINE UPDATE =====================
 * The obvious implementation is: increment the quantity, read the result,
 * work out the new state in Node, write it back. That is two round trips with
 * a window between them, and the window is exactly where the bug lives.
 *
 * Two sales fulfilling concurrently against a position of 6 with a reorder
 * point of 5 both decrement, both read back, and both compute a state. One of
 * them computes it from a quantity that is already stale. Worse, both would
 * observe `previousStockState` as NORMAL and both would raise a low-stock
 * alert for the same crossing.
 *
 * An aggregation-pipeline update (`$set` stages, evaluated server-side against
 * the document being written) collapses all of it into ONE operation:
 *
 *     quantity   changed
 *     stockState recomputed from the NEW quantity and this row's own policy
 *     previousStockState  captured from the value being replaced
 *     stateVersion        incremented ONLY when the state actually changed
 *
 * The document returned by `findOneAndUpdate({ returnDocument: 'after' })` then
 * carries a `from -> to` pair the database itself computed, and a version that
 * is unique to that crossing. Two concurrent crossings get two different
 * versions; twenty mutations that never leave LOW get the same one. That is
 * what makes the notification deduplication in `StockAlertService` correct
 * rather than merely likely.
 *
 * Requires MongoDB 4.2+ for pipeline updates. The application already requires
 * 4.0+ for transactions and is developed against 8.x.
 * =================================================================
 */

/**
 * `$ifNull` around every read of the document's own fields.
 *
 * On an UPSERT the pipeline runs against a document built from the filter's
 * equality conditions, so `quantity`, `reorderPoint` and `stockState` are all
 * absent. Without the guards, `$add: ['$quantity', 5]` yields null and the
 * first-ever stock-in would write a null quantity.
 */
const currentQuantity = { $ifNull: ['$quantity', 0] } as const;
const currentState = { $ifNull: ['$stockState', StockState.NORMAL] } as const;
const currentVersion = { $ifNull: ['$stateVersion', 0] } as const;

/**
 * The same precedence as `calculateStockState`, in MongoDB's expression
 * language.
 *
 * KEPT IN STEP BY A TEST, not by discipline: `stock-state.spec.ts` runs a table
 * of quantity/threshold pairs through both this pipeline and the TypeScript
 * function and asserts they agree. Two implementations of one rule is a real
 * cost, and it is paid because the alternative — a read, a decision and a write
 * — is not atomic.
 */
function stateExpression(quantityExpression: unknown): unknown {
  return {
    $switch: {
      branches: [
        // Zero first, and unconditionally. See `calculateStockState`.
        { case: { $lte: [quantityExpression, 0] }, then: StockState.OUT_OF_STOCK },
        // No policy means "low" is undefined, not false-y.
        { case: { $eq: [{ $ifNull: ['$reorderPoint', null] }, null] }, then: StockState.NORMAL },
        {
          case: { $lte: [quantityExpression, { $ifNull: ['$reorderPoint', 0] }] },
          then: StockState.LOW,
        },
      ],
      default: StockState.NORMAL,
    },
  };
}

/**
 * Builds the update pipeline for a quantity change.
 *
 * @param quantityExpression how the new quantity is produced. A delta for an
 *        increment, an absolute figure for an adjustment.
 */
function buildPipeline(quantityExpression: unknown): PipelineStage.Set[] {
  return [
    // 1. The quantity itself. Everything after this sees the NEW value.
    { $set: { quantity: quantityExpression } },

    // 2. The state that follows from it, into a temporary field so stage 3 can
    //    compare it against the state being replaced.
    { $set: { __nextState: stateExpression('$quantity') } },

    // 3. Commit the transition. `previousStockState` is only meaningful when
    //    something changed, so it is written unconditionally from the OLD
    //    value — a mutation that does not change the state leaves both fields
    //    equal, which is precisely what `shouldNotifyTransition` reads as "no
    //    event".
    {
      $set: {
        previousStockState: currentState,
        stateVersion: {
          $cond: [
            { $ne: ['$__nextState', currentState] },
            { $add: [currentVersion, 1] },
            currentVersion,
          ],
        },
        stockState: '$__nextState',
      },
    },

    // 4. The scratch field must not persist. `$unset` is expressed as `$set` to
    //    `$$REMOVE` so the whole pipeline stays one stage type.
    { $set: { __nextState: '$$REMOVE' } },
  ] as PipelineStage.Set[];
}

/** Adds `delta` units (may be negative) and re-derives the state. */
export function incrementQuantityPipeline(delta: number): PipelineStage.Set[] {
  return buildPipeline({ $add: [currentQuantity, delta] });
}

/** Sets the quantity to an absolute figure — a stock adjustment — and re-derives. */
export function setQuantityPipeline(quantity: number): PipelineStage.Set[] {
  return buildPipeline(quantity);
}

/**
 * Re-derives the state WITHOUT changing the quantity.
 *
 * Used when the reorder policy itself changes: raising the reorder point above
 * the current quantity makes a position low without a single unit moving, and
 * the stored state has to follow. Runs through the same three stages, so a
 * policy change and a stock movement produce state by exactly the same rule —
 * and a policy change that crosses a boundary bumps `stateVersion` too, so it
 * is an alertable event on the same terms as a sale.
 */
export function recalculateStatePipeline(): PipelineStage.Set[] {
  return buildPipeline(currentQuantity);
}

/**
 * Writes a new reorder policy AND rederives the state from it, in one update.
 *
 * The order of the stages is the whole point. The policy `$set` runs first, so
 * the derivation stages that follow read the NEW `reorderPoint` rather than the
 * one being replaced — a manager who sets a point of 100 on a position holding
 * 20 gets a position that is LOW when the response comes back, not one that
 * waits for the next stock movement to notice.
 *
 * `null` is written as a literal, which is what clears a threshold. See
 * `ReorderSettingsDto` for why absent and null are different things.
 */
export function reorderPolicyPipeline(policy: {
  readonly reorderPoint: number | null;
  readonly reorderTarget: number | null;
  readonly isReorderEnabled: boolean;
}): PipelineStage.Set[] {
  return [
    {
      $set: {
        reorderPoint: policy.reorderPoint,
        reorderTarget: policy.reorderTarget,
        isReorderEnabled: policy.isReorderEnabled,
      },
    },
    ...recalculateStatePipeline(),
  ];
}
