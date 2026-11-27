import { SizeType } from '@/modules/catalog/enums/size-type.enum';
import type { ProductVariantDocument } from '@/modules/catalog/schemas/product-variant.schema';
import type { ProductDocument } from '@/modules/catalog/schemas/product.schema';

import type { InventoryLocation } from '../enums/inventory-location.enum';
import type { StockState } from '../enums/stock-state.enum';
import { suggestedReplenishment } from '../stock-state';
import type { MovementReferenceType, MovementType } from '../enums/movement-type.enum';
import type { InventoryMovementDocument } from '../schemas/inventory-movement.schema';
import type { InventoryDocument } from '../schemas/inventory.schema';
import type { StockTransferDocument } from '../schemas/stock-transfer.schema';

/**
 * Outbound shapes for the inventory engine.
 *
 * Type-only, and every projection is an explicit field-by-field copy. Notably
 * absent from all of them: `requestFingerprint`. It is an internal digest used
 * to decide replay-versus-conflict, and publishing it would invite a client to
 * compute its own and depend on the hashing.
 */

/** Enough of the catalog to identify what a position holds, and no more. */
export interface InventoryProductView {
  productId: string;
  articleNo: string;
  articleName: string;
  variantId: string;
  sku: string;
  barcode?: string;
  size?: string;
  color?: string;
  /** BIG or SMALL. A legacy variant without one reads as BIG. */
  sizeType: SizeType;
  /** First product image, for the list row. Absent when the product has none. */
  imageUrl?: string;
}

export interface InventoryView {
  id: string;
  location: InventoryLocation;
  quantity: number;
  product: InventoryProductView | null;
  updatedAt: string;

  /* --- Reorder policy and derived state (Phase 12) ---------------------- */

  /**
   * The stored state, NOT recomputed here.
   *
   * The screen must show what the database decided, because that is the value
   * the alerting was based on. A client-side `quantity <= reorderPoint` would
   * be a second implementation of the rule, free to disagree with the one that
   * chose whether to notify.
   */
  stockState: StockState;
  /** null when no threshold is set — see `ReorderSettingsDto`. */
  reorderPoint: number | null;
  reorderTarget: number | null;
  /** false mutes alerts for this position; the state is still calculated. */
  isReorderEnabled: boolean;
  /**
   * `reorderTarget - quantity`, floored at zero, or null with no target.
   *
   * A SUGGESTION and nothing more. Nothing in the system acts on it — section
   * 117 forbids creating a purchase order automatically — it exists so a person
   * raising one does not have to do the subtraction.
   */
  suggestedReplenishment: number | null;
}

export interface MovementActorView {
  id: string;
  name: string;
}

export interface InventoryMovementView {
  id: string;
  type: MovementType;
  /** Signed only for ADJUSTMENT; positive for every other type. */
  quantity: number;
  location: InventoryLocation;
  /** The other end of a transfer. Absent on every other type. */
  counterpartLocation?: InventoryLocation;
  inventoryBefore: number;
  inventoryAfter: number;
  reason?: string;
  referenceType?: MovementReferenceType;
  referenceId?: string;
  /**
   * Published so a client can recognise its own retry, and so an operator can
   * quote it when asking why something moved twice.
   */
  idempotencyKey: string;
  performedBy: MovementActorView | null;
  /** ISO-8601, UTC, assigned by the server. */
  createdAt: string;
  /** Identifies WHAT moved, for a history feed not already scoped to a variant. */
  product: InventoryProductView | null;
}

/**
 * What a stock mutation returns.
 *
 * The resulting position(s) AND the ledger entries, so a client can update its
 * UI and show what was recorded without a second request.
 *
 * `replayed` is the honest part of the idempotency contract: `true` means the
 * key had been seen, NOTHING was applied, and `movements` are the entries from
 * the original operation. `inventory` is still the CURRENT position rather than
 * the historical one — a client that has just retried needs to know what is true
 * now, and handing back a stale quantity labelled as current would be worse than
 * saying plainly that this was a replay.
 */
export interface StockMutationResult {
  /** The affected position(s). Two for a transfer, source first. */
  inventory: InventoryView[];
  /** The ledger entries. Two for a transfer: TRANSFER_OUT then TRANSFER_IN. */
  movements: InventoryMovementView[];
  replayed: boolean;
}

/**
 * A stock transfer's record: `GET /inventory/transfers` and `.../transfers/:id`.
 * Its two ledger legs carry `referenceType: TRANSFER` and this `id`.
 */
export interface StockTransferLineView {
  quantity: number;
  product: InventoryProductView | null;
}

export interface StockTransferView {
  id: string;
  /** `TR-2026-000012`. */
  transferNumber: string;
  fromLocation: InventoryLocation;
  toLocation: InventoryLocation;
  /** In the order they were sent. At least one. */
  lines: StockTransferLineView[];
  /** Sum of the lines' quantities. */
  totalQuantity: number;
  reason?: string;
  transferredBy: MovementActorView | null;
  /** ISO-8601, UTC, assigned by the server. */
  createdAt: string;
}

/**
 * `POST /inventory/transfers` and `.../transfers/batch`: the usual mutation
 * result plus the transfer's record. Positions are per line, source first.
 */
export interface StockTransferResult extends StockMutationResult {
  /** Null only when replaying a transfer made before transfer records existed. */
  transfer: StockTransferView | null;
}

/** One position plus its recent history — what the detail screen renders. */
export interface InventoryDetailView {
  inventory: InventoryView;
  recentMovements: InventoryMovementView[];
}

export interface VariantWithProduct {
  variant: ProductVariantDocument;
  product: ProductDocument | null;
}

export function toInventoryProductView(
  entry: VariantWithProduct | undefined,
): InventoryProductView | null {
  if (entry === undefined) {
    return null;
  }

  const { variant, product } = entry;
  const view: InventoryProductView = {
    productId: variant.product.toString(),
    articleNo: product?.articleNo ?? '',
    articleName: product?.articleName ?? '',
    variantId: variant._id.toString(),
    sku: variant.sku,
    sizeType: variant.sizeType ?? SizeType.BIG,
  };

  if (variant.barcode !== undefined) view.barcode = variant.barcode;
  if (variant.size !== undefined) view.size = variant.size;
  if (variant.color !== undefined) view.color = variant.color;

  const firstImage = product?.images[0];
  if (firstImage !== undefined) view.imageUrl = firstImage.url;

  return view;
}

export function toInventoryView(
  inventory: InventoryDocument,
  product: VariantWithProduct | undefined,
): InventoryView {
  return {
    id: inventory._id.toString(),
    location: inventory.location,
    quantity: inventory.quantity,
    product: toInventoryProductView(product),
    updatedAt: inventory.updatedAt.toISOString(),
    stockState: inventory.stockState,
    reorderPoint: inventory.reorderPoint,
    reorderTarget: inventory.reorderTarget,
    isReorderEnabled: inventory.isReorderEnabled,
    suggestedReplenishment: suggestedReplenishment(inventory.quantity, inventory.reorderTarget),
  };
}

export interface ActorFields {
  id: string;
  name: string;
}

export function toMovementView(
  movement: InventoryMovementDocument,
  product: VariantWithProduct | undefined,
  actor: ActorFields | undefined,
): InventoryMovementView {
  const view: InventoryMovementView = {
    id: movement._id.toString(),
    type: movement.type,
    quantity: movement.quantity,
    location: movement.location,
    inventoryBefore: movement.inventoryBefore,
    inventoryAfter: movement.inventoryAfter,
    idempotencyKey: movement.idempotencyKey,
    performedBy: actor === undefined ? null : { id: actor.id, name: actor.name },
    createdAt: movement.createdAt.toISOString(),
    product: toInventoryProductView(product),
  };

  if (movement.counterpartLocation !== undefined) {
    view.counterpartLocation = movement.counterpartLocation;
  }
  // `!= null`, not `!== undefined`: a document written before the request
  // boundary turned `reason: null` into "no reason" may hold a stored null,
  // and `reason` is a string or absent on the wire, never null.
  if (movement.reason != null) view.reason = movement.reason;
  if (movement.referenceType !== undefined) view.referenceType = movement.referenceType;
  if (movement.referenceId !== undefined) {
    view.referenceId = movement.referenceId.toString();
  }

  return view;
}

export function toTransferView(
  transfer: StockTransferDocument,
  catalog: ReadonlyMap<string, VariantWithProduct>,
  actor: ActorFields | undefined,
): StockTransferView {
  const view: StockTransferView = {
    id: transfer._id.toString(),
    transferNumber: transfer.transferNumber,
    fromLocation: transfer.fromLocation,
    toLocation: transfer.toLocation,
    lines: transfer.lines.map((line) => ({
      quantity: line.quantity,
      product: toInventoryProductView(catalog.get(line.variant.toString())),
    })),
    totalQuantity: transfer.totalQuantity,
    transferredBy: actor === undefined ? null : { id: actor.id, name: actor.name },
    createdAt: transfer.createdAt.toISOString(),
  };
  // `!= null` for the same reason as `toMovementView`: a stored null is "no reason".
  if (transfer.reason != null) view.reason = transfer.reason;
  return view;
}
