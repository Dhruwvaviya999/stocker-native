/**
 * Whether a stock position needs attention.
 *
 * Persisted on the inventory document rather than computed at read time, and
 * that is the central design decision of Phase 12. Two reasons:
 *
 *   1. The low-stock screen asks "what needs attention?" across a whole
 *      company. Deriving the answer per row would mean scanning every position
 *      on every load; a stored, indexed field turns it into a range scan.
 *   2. Notifications fire on a TRANSITION, not on a condition. "Quantity is
 *      below the reorder point" is true on every subsequent mutation and would
 *      notify every time. Knowing what the state WAS is what makes "it just
 *      became low" expressible at all.
 *
 * Values are a wire contract shared with the mobile client. Never rename.
 */
export enum StockState {
  /** Above the reorder point, or no reorder policy configured. */
  NORMAL = 'NORMAL',
  /** At or below the reorder point, but not empty. Requires a policy. */
  LOW = 'LOW',
  /** Zero units. True regardless of whether a reorder point is configured. */
  OUT_OF_STOCK = 'OUT_OF_STOCK',
}

/** The two states a person is meant to act on. */
export const ATTENTION_STATES: readonly StockState[] = [
  StockState.LOW,
  StockState.OUT_OF_STOCK,
];

export const STOCK_STATE_LABEL: Readonly<Record<StockState, string>> = {
  [StockState.NORMAL]: 'In stock',
  [StockState.LOW]: 'Low stock',
  [StockState.OUT_OF_STOCK]: 'Out of stock',
};
