import { SizeType } from '@/modules/catalog/enums/size-type.enum';
import type { ProductVariantDocument } from '@/modules/catalog/schemas/product-variant.schema';
import type { ProductDocument } from '@/modules/catalog/schemas/product.schema';
import type { InventoryLocation } from '@/modules/inventory/enums/inventory-location.enum';

import type { PurchaseOrderStatus } from '../enums/purchase-order-status.enum';
import type { PurchaseOrderDocument } from '../schemas/purchase-order.schema';
import type { PurchaseReceiptDocument } from '../schemas/purchase-receipt.schema';
import type { PurchaseReturnDocument } from '../schemas/purchase-return.schema';
import type { SupplierContact, SupplierDocument } from '../schemas/supplier.schema';

/**
 * Outbound shapes for the purchasing module.
 *
 * Type-only, and every projection is an explicit field-by-field copy — a field
 * added to a schema later stays invisible to clients until somebody lists it
 * here. Notably absent from every shape: `requestFingerprint`. It is an internal
 * digest used to decide replay-versus-conflict, and publishing it would invite a
 * client to compute its own and depend on the hashing.
 */

export interface SupplierContactView {
  name: string;
  phone?: string;
  email?: string;
  designation?: string;
}

export interface SupplierView {
  id: string;
  name: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  address?: string;
  notes?: string;
  contacts: SupplierContactView[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Just enough of a supplier to label an order. */
export interface SupplierRefView {
  id: string;
  name: string;
  isActive: boolean;
}

/** Enough of the catalog to identify what a line is for, and no more. */
export interface PurchaseVariantView {
  variantId: string;
  productId: string;
  articleNo: string;
  articleName: string;
  sku: string;
  barcode?: string;
  size?: string;
  color?: string;
  /** BIG or SMALL. A legacy variant without one reads as BIG. */
  sizeType: SizeType;
  imageUrl?: string;
}

export interface PurchaseOrderItemView {
  id: string;
  variant: PurchaseVariantView | null;
  orderedQuantity: number;
  receivedQuantity: number;
  /**
   * COMPUTED, never stored — see `PurchaseOrderItem.receivedQuantity`. A third
   * stored number could disagree with the two it is derived from.
   */
  remainingQuantity: number;
  /** Units of this line sent back to the supplier. */
  returnedQuantity: number;
  /** `receivedQuantity - returnedQuantity`. Computed, never stored. */
  returnableQuantity: number;
  unitPurchasePricePaise: number;
  /** `orderedQuantity × unitPurchasePricePaise`, in integer paise. */
  lineTotalPaise: number;
}

/**
 * A row in the purchase list.
 *
 * Carries counts and a total rather than the lines themselves — a list of fifty
 * orders should not drag fifty item arrays across the network to render cards
 * that show none of them.
 */
export interface PurchaseOrderListItemView {
  id: string;
  purchaseOrderNumber: string;
  supplier: SupplierRefView | null;
  status: PurchaseOrderStatus;
  orderDate: string;
  expectedDate?: string;
  itemCount: number;
  totalOrderedQuantity: number;
  totalReceivedQuantity: number;
  totalReturnedQuantity: number;
  subtotalPaise: number;
  supplierReference?: string;
  createdAt: string;
}

export interface PurchaseOrderDetailView extends Omit<PurchaseOrderListItemView, 'itemCount'> {
  items: PurchaseOrderItemView[];
  itemCount: number;
  notes?: string;
  submittedAt?: string;
  cancelledAt?: string;
  updatedAt: string;
}

export interface PurchaseReceiptLineView {
  id: string;
  purchaseOrderItem: string;
  variant: PurchaseVariantView | null;
  quantity: number;
  unitPurchasePricePaise: number;
  lineTotalPaise: number;
  /** The ledger entry this line produced. */
  movementId: string;
}

export interface PurchaseReceiptView {
  id: string;
  purchaseOrder: string;
  purchaseOrderNumber: string;
  location: InventoryLocation;
  lines: PurchaseReceiptLineView[];
  receivedBy: { id: string; name: string } | null;
  /** ISO-8601, UTC, assigned by the server. Never the device's clock. */
  receivedAt: string;
  notes?: string;
  /** Published so a client can recognise its own retry. */
  idempotencyKey: string;
  totalQuantity: number;
  totalValuePaise: number;
  createdAt: string;
}

/**
 * What a receive returns.
 *
 * The receipt AND the order AND the resulting stock, so the client can update
 * every screen the operation touched without a second request.
 *
 * `replayed` is the honest half of the idempotency contract: `true` means the
 * key had been seen, NOTHING was applied, and the receipt shown is the original.
 * The order and inventory are still the CURRENT state — a client that has just
 * retried needs to know what is true now.
 */
/** Goods sent back to the supplier. Same line shape as a receipt. */
export interface PurchaseReturnView {
  id: string;
  purchaseOrder: string;
  purchaseOrderNumber: string;
  location: InventoryLocation;
  lines: PurchaseReceiptLineView[];
  returnedBy: { id: string; name: string } | null;
  returnedAt: string;
  reason?: string;
  idempotencyKey: string;
  totalQuantity: number;
  totalValuePaise: number;
  createdAt: string;
}

export interface PurchaseReturnResultView {
  purchaseReturn: PurchaseReturnView;
  order: PurchaseOrderDetailView;
  inventory: {
    id: string;
    variantId: string;
    location: InventoryLocation;
    quantity: number;
  }[];
  movementIds: string[];
  replayed: boolean;
}

export interface ReceivingResultView {
  receipt: PurchaseReceiptView;
  order: PurchaseOrderDetailView;
  /** Positions the delivery landed in, as they stand now. */
  inventory: {
    id: string;
    variantId: string;
    location: InventoryLocation;
    quantity: number;
  }[];
  movementIds: string[];
  replayed: boolean;
}

/* -------------------------------------------------------------------------- */
/* Projections                                                                */
/* -------------------------------------------------------------------------- */

export interface VariantWithProduct {
  variant: ProductVariantDocument;
  product: ProductDocument | null;
}

function toContactView(contact: SupplierContact): SupplierContactView {
  const view: SupplierContactView = { name: contact.name };
  if (contact.phone !== undefined) view.phone = contact.phone;
  if (contact.email !== undefined) view.email = contact.email;
  if (contact.designation !== undefined) view.designation = contact.designation;
  return view;
}

export function toSupplierView(supplier: SupplierDocument): SupplierView {
  const view: SupplierView = {
    id: supplier._id.toString(),
    name: supplier.name,
    contacts: (supplier.contacts ?? []).map(toContactView),
    isActive: supplier.isActive,
    createdAt: supplier.createdAt.toISOString(),
    updatedAt: supplier.updatedAt.toISOString(),
  };

  if (supplier.contactPerson !== undefined) view.contactPerson = supplier.contactPerson;
  if (supplier.phone !== undefined) view.phone = supplier.phone;
  if (supplier.email !== undefined) view.email = supplier.email;
  if (supplier.address !== undefined) view.address = supplier.address;
  if (supplier.notes !== undefined) view.notes = supplier.notes;

  return view;
}

export function toSupplierRefView(supplier: SupplierDocument | undefined): SupplierRefView | null {
  if (supplier === undefined) return null;
  return {
    id: supplier._id.toString(),
    name: supplier.name,
    isActive: supplier.isActive,
  };
}

export function toPurchaseVariantView(
  entry: VariantWithProduct | undefined,
): PurchaseVariantView | null {
  if (entry === undefined) return null;

  const { variant, product } = entry;
  const view: PurchaseVariantView = {
    variantId: variant._id.toString(),
    productId: variant.product.toString(),
    articleNo: product?.articleNo ?? '',
    articleName: product?.articleName ?? '',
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

export function toPurchaseOrderListItemView(
  order: PurchaseOrderDocument,
  supplier: SupplierDocument | undefined,
): PurchaseOrderListItemView {
  const view: PurchaseOrderListItemView = {
    id: order._id.toString(),
    purchaseOrderNumber: order.purchaseOrderNumber,
    supplier: toSupplierRefView(supplier),
    status: order.status,
    orderDate: order.orderDate.toISOString(),
    itemCount: order.items.length,
    totalOrderedQuantity: order.items.reduce((sum, item) => sum + item.orderedQuantity, 0),
    totalReceivedQuantity: order.items.reduce((sum, item) => sum + item.receivedQuantity, 0),
    totalReturnedQuantity: order.items.reduce((sum, item) => sum + (item.returnedQuantity ?? 0), 0),
    subtotalPaise: order.subtotalPaise,
    createdAt: order.createdAt.toISOString(),
  };

  if (order.expectedDate !== undefined) view.expectedDate = order.expectedDate.toISOString();
  if (order.supplierReference !== undefined) view.supplierReference = order.supplierReference;

  return view;
}

export function toPurchaseOrderDetailView(
  order: PurchaseOrderDocument,
  supplier: SupplierDocument | undefined,
  variants: ReadonlyMap<string, VariantWithProduct>,
): PurchaseOrderDetailView {
  const base = toPurchaseOrderListItemView(order, supplier);

  const view: PurchaseOrderDetailView = {
    ...base,
    items: order.items.map((item) => {
      const itemView: PurchaseOrderItemView = {
        id: item._id.toString(),
        variant: toPurchaseVariantView(variants.get(item.variant.toString())),
        orderedQuantity: item.orderedQuantity,
        receivedQuantity: item.receivedQuantity,
        remainingQuantity: item.orderedQuantity - item.receivedQuantity,
        // `?? 0`: orders written before purchase returns existed have no field.
        returnedQuantity: item.returnedQuantity ?? 0,
        returnableQuantity: item.receivedQuantity - (item.returnedQuantity ?? 0),
        unitPurchasePricePaise: item.unitPurchasePricePaise,
        lineTotalPaise: item.orderedQuantity * item.unitPurchasePricePaise,
      };
      return itemView;
    }),
    updatedAt: order.updatedAt.toISOString(),
  };

  if (order.notes !== undefined) view.notes = order.notes;
  if (order.submittedAt !== undefined) view.submittedAt = order.submittedAt.toISOString();
  if (order.cancelledAt !== undefined) view.cancelledAt = order.cancelledAt.toISOString();

  return view;
}

export interface ActorFields {
  id: string;
  name: string;
}

export function toPurchaseReceiptView(
  receipt: PurchaseReceiptDocument,
  variants: ReadonlyMap<string, VariantWithProduct>,
  actor: ActorFields | undefined,
): PurchaseReceiptView {
  const lines = receipt.lines.map((line) => ({
    id: line._id.toString(),
    purchaseOrderItem: line.purchaseOrderItem.toString(),
    variant: toPurchaseVariantView(variants.get(line.variant.toString())),
    quantity: line.quantity,
    unitPurchasePricePaise: line.unitPurchasePricePaise,
    lineTotalPaise: line.quantity * line.unitPurchasePricePaise,
    movementId: line.movement.toString(),
  }));

  const view: PurchaseReceiptView = {
    id: receipt._id.toString(),
    purchaseOrder: receipt.purchaseOrder.toString(),
    purchaseOrderNumber: receipt.purchaseOrderNumber,
    location: receipt.location,
    lines,
    receivedBy: actor === undefined ? null : { id: actor.id, name: actor.name },
    receivedAt: receipt.receivedAt.toISOString(),
    idempotencyKey: receipt.idempotencyKey,
    totalQuantity: lines.reduce((sum, line) => sum + line.quantity, 0),
    totalValuePaise: lines.reduce((sum, line) => sum + line.lineTotalPaise, 0),
    createdAt: receipt.createdAt.toISOString(),
  };

  if (receipt.notes !== undefined) view.notes = receipt.notes;

  return view;
}

export function toPurchaseReturnView(
  purchaseReturn: PurchaseReturnDocument,
  variants: ReadonlyMap<string, VariantWithProduct>,
  actor: ActorFields | undefined,
): PurchaseReturnView {
  const lines = purchaseReturn.lines.map((line) => ({
    id: line._id.toString(),
    purchaseOrderItem: line.purchaseOrderItem.toString(),
    variant: toPurchaseVariantView(variants.get(line.variant.toString())),
    quantity: line.quantity,
    unitPurchasePricePaise: line.unitPurchasePricePaise,
    lineTotalPaise: line.quantity * line.unitPurchasePricePaise,
    movementId: line.movement.toString(),
  }));

  const view: PurchaseReturnView = {
    id: purchaseReturn._id.toString(),
    purchaseOrder: purchaseReturn.purchaseOrder.toString(),
    purchaseOrderNumber: purchaseReturn.purchaseOrderNumber,
    location: purchaseReturn.location,
    lines,
    returnedBy: actor === undefined ? null : { id: actor.id, name: actor.name },
    returnedAt: purchaseReturn.returnedAt.toISOString(),
    idempotencyKey: purchaseReturn.idempotencyKey,
    totalQuantity: lines.reduce((sum, line) => sum + line.quantity, 0),
    totalValuePaise: lines.reduce((sum, line) => sum + line.lineTotalPaise, 0),
    createdAt: purchaseReturn.createdAt.toISOString(),
  };

  if (purchaseReturn.reason !== undefined) view.reason = purchaseReturn.reason;

  return view;
}
