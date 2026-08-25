/**
 * Where a sale is in its life.
 *
 * A CONTROLLED STATE MACHINE, not a free-text label. No endpoint accepts a
 * status — `PATCH /sales/:id { status: 'FULFILLED' }` does not exist and must
 * never be added. Status changes only as a CONSEQUENCE of an action:
 * confirming, cancelling, fulfilling, or returning.
 *
 * THE CENTRAL DECISION OF PHASE 7 IS WHEN STOCK MOVES, and it is: only at
 * FULFILLED. A draft touches nothing. Confirming touches nothing either — it is
 * a commercial commitment, not a physical one. Stock leaves the shelf when the
 * goods leave the shelf.
 *
 * The alternative — reserving at confirmation — is a real design with real
 * benefits, and it is deliberately NOT built here. Reservations need their own
 * lifecycle (expiry, release on cancel, partial release, visibility as
 * "available vs on hand"), and half of one is worse than none: stock quietly
 * consumed by orders nobody ever completed. See `docs/sales.md` for how a
 * reservation phase would slot in without rewriting this.
 *
 * Values are part of the public wire contract. Never rename a member; only add.
 */
export enum SaleStatus {
  /**
   * Being written. Nothing has been committed to anybody.
   *
   * The ONLY editable state: customer, items, quantities and prices can all
   * still change. No stock is affected.
   */
  DRAFT = 'DRAFT',

  /**
   * Agreed with the customer. Goods are promised but have not left.
   *
   * Commercially locked from here on. NO STOCK HAS MOVED — a confirmed sale is
   * a promise, and the shelf does not know about it yet.
   */
  CONFIRMED = 'CONFIRMED',

  /**
   * The goods have gone. Stock has been issued and the ledger records it.
   *
   * Reached only through `/fulfill`, which moves stock through the inventory
   * engine inside one transaction. Cannot be cancelled afterwards — the goods
   * are physically gone, and a status change would not bring them back. Use a
   * return.
   */
  FULFILLED = 'FULFILLED',

  /**
   * Called off before the goods left. Terminal.
   *
   * Reachable from DRAFT (nothing was ever committed) and CONFIRMED (promised,
   * then called off). NOT from FULFILLED: cancelling a sale whose goods have
   * gone would claim they never left, and the stock movement is already in the
   * ledger.
   */
  CANCELLED = 'CANCELLED',

  /**
   * The goods came back. Terminal.
   *
   * Reached only from FULFILLED, through `/return`, which puts the stock back
   * through the inventory engine. Nothing further can happen to the sale: it
   * cannot be fulfilled again, returned again, cancelled or edited.
   */
  RETURNED = 'RETURNED',
}

export const SALE_STATUSES: readonly SaleStatus[] = [
  SaleStatus.DRAFT,
  SaleStatus.CONFIRMED,
  SaleStatus.FULFILLED,
  SaleStatus.CANCELLED,
  SaleStatus.RETURNED,
];

export const SALE_STATUS_LABEL: Readonly<Record<SaleStatus, string>> = {
  [SaleStatus.DRAFT]: 'Draft',
  [SaleStatus.CONFIRMED]: 'Confirmed',
  [SaleStatus.FULFILLED]: 'Fulfilled',
  [SaleStatus.CANCELLED]: 'Cancelled',
  [SaleStatus.RETURNED]: 'Returned',
};

/** The only state a sale may still be EDITED in. A set of one, deliberately. */
export const EDITABLE_STATUSES: ReadonlySet<SaleStatus> = new Set([SaleStatus.DRAFT]);

/** The only state a sale may be CONFIRMED from. */
export const CONFIRMABLE_STATUSES: ReadonlySet<SaleStatus> = new Set([SaleStatus.DRAFT]);

/**
 * The states a sale may be CANCELLED from.
 *
 * FULFILLED is deliberately absent: those goods have left the building and
 * their SALE movement is in the ledger. Taking them back is a RETURN, which
 * records the goods coming back rather than pretending they never went.
 */
export const CANCELLABLE_STATUSES: ReadonlySet<SaleStatus> = new Set([
  SaleStatus.DRAFT,
  SaleStatus.CONFIRMED,
]);

/**
 * The only state a sale may be FULFILLED from.
 *
 * Not DRAFT: a draft is not an agreement, and letting stock leave against one
 * would make the confirm step meaningless. Not FULFILLED again — see
 * `Sale.fulfillment`, which is what actually enforces once-only.
 */
export const FULFILLABLE_STATUSES: ReadonlySet<SaleStatus> = new Set([SaleStatus.CONFIRMED]);

/** The only state a sale may be RETURNED from. Goods must have gone out first. */
export const RETURNABLE_STATUSES: ReadonlySet<SaleStatus> = new Set([SaleStatus.FULFILLED]);

/** True once the sale has moved stock — used to decide what a screen may offer. */
export function hasMovedStock(status: SaleStatus): boolean {
  return status === SaleStatus.FULFILLED || status === SaleStatus.RETURNED;
}

/** Terminal states. Nothing further can happen to a sale in one of these. */
export function isTerminal(status: SaleStatus): boolean {
  return status === SaleStatus.CANCELLED || status === SaleStatus.RETURNED;
}
