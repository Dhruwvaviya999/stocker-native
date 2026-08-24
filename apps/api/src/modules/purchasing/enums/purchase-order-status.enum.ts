/**
 * Where a purchase order is in its life.
 *
 * A CONTROLLED STATE MACHINE, not a free-text label. No endpoint accepts a
 * status from a client — `PATCH /purchase-orders/:id { status: 'RECEIVED' }`
 * does not exist and must never be added. Status changes only as a CONSEQUENCE
 * of an action: submitting, cancelling, or receiving goods.
 *
 * That is the difference between a status that means something and a status
 * that is merely a field. If a client could declare RECEIVED, the word would
 * stop being evidence that anything actually arrived.
 *
 * Values are part of the public wire contract. Never rename a member; only add.
 */
export enum PurchaseOrderStatus {
  /**
   * Being written. Nothing has been committed to anybody.
   *
   * The ONLY editable state: items, quantities, prices and the supplier can all
   * still change. Not visible to the supplier, and no stock is expected.
   */
  DRAFT = 'DRAFT',

  /**
   * Placed with the supplier. Goods are expected but none have arrived.
   *
   * Commercially locked from here on — see `docs/purchasing.md`. The order is a
   * record of what was agreed, and editing what was agreed after agreeing it is
   * an amendment, which Phase 6 deliberately does not implement.
   */
  ORDERED = 'ORDERED',

  /**
   * Some goods have arrived, some have not.
   *
   * DERIVED, never set directly: it is what the server computes when at least
   * one unit has been received and at least one is still outstanding.
   */
  PARTIALLY_RECEIVED = 'PARTIALLY_RECEIVED',

  /**
   * Every ordered unit has arrived. Terminal.
   *
   * Also derived. Nothing further can be received against it, and it cannot be
   * cancelled — the goods are physically in stock, and a status change would not
   * un-receive them.
   */
  RECEIVED = 'RECEIVED',

  /**
   * Abandoned before completion. Terminal.
   *
   * Reachable from DRAFT (nothing was ever committed) and from ORDERED (placed,
   * then called off before anything arrived). NOT reachable once goods have
   * arrived: cancelling a delivery that physically happened would leave stock on
   * the shelf with a cancelled document explaining it.
   */
  CANCELLED = 'CANCELLED',
}

export const PURCHASE_ORDER_STATUSES: readonly PurchaseOrderStatus[] = [
  PurchaseOrderStatus.DRAFT,
  PurchaseOrderStatus.ORDERED,
  PurchaseOrderStatus.PARTIALLY_RECEIVED,
  PurchaseOrderStatus.RECEIVED,
  PurchaseOrderStatus.CANCELLED,
];

export const PURCHASE_ORDER_STATUS_LABEL: Readonly<Record<PurchaseOrderStatus, string>> = {
  [PurchaseOrderStatus.DRAFT]: 'Draft',
  [PurchaseOrderStatus.ORDERED]: 'Ordered',
  [PurchaseOrderStatus.PARTIALLY_RECEIVED]: 'Partially received',
  [PurchaseOrderStatus.RECEIVED]: 'Received',
  [PurchaseOrderStatus.CANCELLED]: 'Cancelled',
};

/**
 * The only states from which an order may still be EDITED.
 *
 * A set of one, and the narrowness is the point.
 */
export const EDITABLE_STATUSES: ReadonlySet<PurchaseOrderStatus> = new Set([
  PurchaseOrderStatus.DRAFT,
]);

/** The only state from which an order may be SUBMITTED. */
export const SUBMITTABLE_STATUSES: ReadonlySet<PurchaseOrderStatus> = new Set([
  PurchaseOrderStatus.DRAFT,
]);

/**
 * The states from which an order may be CANCELLED.
 *
 * PARTIALLY_RECEIVED is deliberately absent. Some of those goods are physically
 * on a shelf and their stock movements are already in the ledger; marking the
 * order cancelled would say they never came. Cancelling only the OUTSTANDING
 * part is a real and useful workflow — short-closing an order — but it is a
 * different operation with different semantics, and Phase 6 does not implement
 * it rather than pretending this one covers it.
 */
export const CANCELLABLE_STATUSES: ReadonlySet<PurchaseOrderStatus> = new Set([
  PurchaseOrderStatus.DRAFT,
  PurchaseOrderStatus.ORDERED,
]);

/**
 * The states in which goods may be RECEIVED.
 *
 * Not DRAFT: an order nobody has placed cannot have been delivered, and allowing
 * it would let stock arrive against a document that was never agreed.
 * Not RECEIVED: there is nothing left to receive.
 * Not CANCELLED: the order was called off.
 */
export const RECEIVABLE_STATUSES: ReadonlySet<PurchaseOrderStatus> = new Set([
  PurchaseOrderStatus.ORDERED,
  PurchaseOrderStatus.PARTIALLY_RECEIVED,
]);

/**
 * Computes the status implied by what has actually been received.
 *
 * THE SINGLE PLACE STATUS IS DECIDED after submission. Called inside the
 * receiving transaction with the post-receipt quantities, so the stored status
 * can never disagree with the item rows it is derived from.
 *
 * Takes the CURRENT status so terminal states stay terminal: a cancelled order
 * is not resurrected by this function, and it is never called for one.
 */
export function deriveStatus(
  current: PurchaseOrderStatus,
  items: readonly { orderedQuantity: number; receivedQuantity: number }[],
): PurchaseOrderStatus {
  // Terminal, and not a decision this function gets to revisit.
  if (current === PurchaseOrderStatus.CANCELLED || current === PurchaseOrderStatus.DRAFT) {
    return current;
  }

  const ordered = items.reduce((sum, item) => sum + item.orderedQuantity, 0);
  const received = items.reduce((sum, item) => sum + item.receivedQuantity, 0);

  if (received <= 0) return PurchaseOrderStatus.ORDERED;

  // `>=` rather than `===` is defence, not permissiveness: over-receiving is
  // rejected before this is ever reached, so the two are equivalent in practice.
  // If a bug ever did produce an overage, reporting RECEIVED is far better than
  // silently reporting PARTIALLY_RECEIVED forever on an order nothing more can
  // arrive against.
  return received >= ordered ? PurchaseOrderStatus.RECEIVED : PurchaseOrderStatus.PARTIALLY_RECEIVED;
}
