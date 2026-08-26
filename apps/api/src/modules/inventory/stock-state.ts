import { StockState } from './enums/stock-state.enum';

/**
 * THE one definition of "does this position need attention?".
 *
 * Every caller — the write service's atomic update, the query service, the
 * reorder-settings endpoint, the migration, the mobile client's mirror of it —
 * derives the answer from this file. A second `if (quantity === 0)` somewhere
 * else is how two screens end up disagreeing about the same row.
 *
 * ============================ THE PRECEDENCE ============================
 *
 *   quantity === 0                          -> OUT_OF_STOCK
 *   no reorder policy                       -> NORMAL
 *   quantity <= reorderPoint                -> LOW
 *   otherwise                               -> NORMAL
 *
 * The second line is the one worth arguing about, so here is the argument.
 *
 * Phase 12's brief suggests a position with no reorder point should default to
 * NORMAL, and it should — "low" is a comparison, and without a threshold there
 * is nothing to compare against. Inventing one silently would be worse than
 * saying nothing.
 *
 * But ZERO is not a comparison. A position that has run out has run out
 * whether or not anybody configured a threshold for it, and reporting that as
 * NORMAL would be a plain falsehood on the one screen that exists to catch it.
 * So `quantity === 0` is checked FIRST and unconditionally.
 *
 * The practical consequence, and it is the intended one: a position with no
 * policy never produces a LOW notification, and still produces an OUT_OF_STOCK
 * one. That matches how people actually work — nobody configures thresholds
 * before they need them, and everybody wants to know when a shelf is empty.
 * ========================================================================
 */
export function calculateStockState(
  quantity: number,
  reorderPoint: number | null | undefined,
): StockState {
  if (quantity <= 0) return StockState.OUT_OF_STOCK;
  if (reorderPoint === null || reorderPoint === undefined) return StockState.NORMAL;
  return quantity <= reorderPoint ? StockState.LOW : StockState.NORMAL;
}

/**
 * How many units to order to reach the target.
 *
 * A RECOMMENDATION and nothing more — no purchase order is created from it, by
 * anything, ever. See `docs/notifications.md`.
 *
 * Clamped at zero: a position already above its target needs nothing, and a
 * negative "suggestion" is not a number anybody can act on.
 */
export function suggestedReplenishment(
  quantity: number,
  reorderTarget: number | null | undefined,
): number | null {
  if (reorderTarget === null || reorderTarget === undefined) return null;
  return Math.max(reorderTarget - quantity, 0);
}

/**
 * Whether a transition is one worth telling somebody about.
 *
 * ================= THE ANTI-SPAM RULE, IN ONE PLACE =================
 * The trigger is a CHANGE OF STATE, never the state itself. A position sitting
 * at LOW through twenty adjustments produces one notification, not twenty — and
 * that is the difference between an alert people read and an alert people mute.
 *
 * Which transitions qualify, and why:
 *
 *   -> LOW           yes, when arriving from NORMAL. Somebody should reorder.
 *   -> OUT_OF_STOCK  yes, always. Arriving from LOW or straight from NORMAL,
 *                    this is the moment that stops a sale.
 *   -> LOW  from OUT_OF_STOCK
 *                    NO. Deliberate, and section 52 of the brief asks for the
 *                    decision to be documented: the attention event already
 *                    happened when it emptied, and a partial delivery arriving
 *                    is good news. Notifying "still low" after a top-up is how
 *                    an alert channel becomes noise.
 *   -> NORMAL        no. Recovery is not an alert.
 *   same -> same     no, by definition.
 * ====================================================================
 */
export function shouldNotifyTransition(from: StockState, to: StockState): boolean {
  if (from === to) return false;
  if (to === StockState.OUT_OF_STOCK) return true;
  if (to === StockState.LOW) return from === StockState.NORMAL;
  return false;
}

/* -------------------------------------------------------------------------- */
/* Bounds                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Ceiling on a reorder threshold.
 *
 * The same figure as `MAX_INVENTORY_QUANTITY`, deliberately: a threshold above
 * any quantity the system can hold would mean every position is permanently
 * LOW, which is a configuration mistake rather than a policy. Sharing the
 * number means the two cannot drift apart.
 */
export const MAX_REORDER_VALUE = 10_000_000;
