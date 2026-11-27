import { SizeType } from '@/modules/catalog/enums/size-type.enum';
import type { ProductVariantDocument } from '@/modules/catalog/schemas/product-variant.schema';
import type { ProductDocument } from '@/modules/catalog/schemas/product.schema';
import type { InventoryLocation } from '@/modules/inventory/enums/inventory-location.enum';

import type { SaleStatus } from '../enums/sale-status.enum';
import type { CustomerDocument } from '../schemas/customer.schema';
import type { SaleDocument, SaleStockEvent } from '../schemas/sale.schema';

/**
 * Outbound shapes for the sales module.
 *
 * Type-only, and every projection is an explicit field-by-field copy — a field
 * added to a schema later stays invisible to clients until somebody lists it
 * here. Notably absent from every shape: `requestFingerprint`. It is an internal
 * digest used to decide replay-versus-conflict, and publishing it would invite a
 * client to compute its own and depend on the hashing.
 */

export interface CustomerView {
  id: string;
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  notes?: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

/** Just enough of a customer to label a sale. */
export interface CustomerRefView {
  id: string;
  name: string;
  phone?: string;
  isActive: boolean;
}

/** Enough of the catalog to identify what a line is for, and no more. */
export interface SaleVariantView {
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

export interface SaleItemView {
  id: string;
  variant: SaleVariantView | null;
  quantity: number;
  unitSellingPricePaise: number;
  /** `quantity × unitSellingPricePaise`, in integer paise. */
  lineTotalPaise: number;
}

/** The fulfilment or the return, as a client sees it. */
export interface SaleStockEventView {
  location: InventoryLocation;
  by: { id: string; name: string } | null;
  /** ISO-8601, UTC, assigned by the server. Never the device's clock. */
  at: string;
  notes?: string;
  /** Published so a client can recognise its own retry. */
  idempotencyKey: string;
  /** The ledger entries this event produced. */
  movementIds: string[];
}

/**
 * A row in the sales list.
 *
 * Carries counts and a total rather than the lines themselves — a list of fifty
 * sales should not drag fifty item arrays across the network to render cards
 * that show none of them.
 */
export interface SaleListItemView {
  id: string;
  salesOrderNumber: string;
  /** Null for a walk-in sale, which is a real case rather than missing data. */
  customer: CustomerRefView | null;
  status: SaleStatus;
  orderDate: string;
  itemCount: number;
  totalQuantity: number;
  subtotalPaise: number;
  createdAt: string;
}

export interface SaleDetailView extends SaleListItemView {
  items: SaleItemView[];
  notes?: string;
  confirmedAt?: string;
  cancelledAt?: string;
  fulfillment?: SaleStockEventView;
  returnRecord?: SaleStockEventView;
  updatedAt: string;
}

/**
 * What a fulfilment or a return returns.
 *
 * The sale AND the resulting stock, so the client can update every screen the
 * operation touched without a second request.
 *
 * `replayed` is the honest half of the idempotency contract: `true` means the
 * key had been seen, NOTHING was applied, and the sale shown is the current
 * state — which may have moved on since, so a replayed fulfilment of a
 * since-returned sale correctly reads as RETURNED.
 */
export interface SaleStockResultView {
  sale: SaleDetailView;
  /** Positions the operation touched, as they stand now. */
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

export interface ActorFields {
  id: string;
  name: string;
}

export function toCustomerView(customer: CustomerDocument): CustomerView {
  const view: CustomerView = {
    id: customer._id.toString(),
    name: customer.name,
    isActive: customer.isActive,
    createdAt: customer.createdAt.toISOString(),
    updatedAt: customer.updatedAt.toISOString(),
  };

  if (customer.phone !== undefined) view.phone = customer.phone;
  if (customer.email !== undefined) view.email = customer.email;
  if (customer.address !== undefined) view.address = customer.address;
  if (customer.notes !== undefined) view.notes = customer.notes;

  return view;
}

export function toCustomerRefView(customer: CustomerDocument | undefined): CustomerRefView | null {
  if (customer === undefined) return null;

  const view: CustomerRefView = {
    id: customer._id.toString(),
    name: customer.name,
    isActive: customer.isActive,
  };
  if (customer.phone !== undefined) view.phone = customer.phone;

  return view;
}

export function toSaleVariantView(entry: VariantWithProduct | undefined): SaleVariantView | null {
  if (entry === undefined) return null;

  const { variant, product } = entry;
  const view: SaleVariantView = {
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

function toStockEventView(
  event: SaleStockEvent,
  actor: ActorFields | undefined,
): SaleStockEventView {
  const view: SaleStockEventView = {
    location: event.location,
    by: actor === undefined ? null : { id: actor.id, name: actor.name },
    at: event.at.toISOString(),
    idempotencyKey: event.idempotencyKey,
    movementIds: event.movements.map((id) => id.toString()),
  };

  if (event.notes !== undefined) view.notes = event.notes;

  return view;
}

export function toSaleListItemView(
  sale: SaleDocument,
  customer: CustomerDocument | undefined,
): SaleListItemView {
  return {
    id: sale._id.toString(),
    salesOrderNumber: sale.salesOrderNumber,
    customer: toCustomerRefView(customer),
    status: sale.status,
    orderDate: sale.orderDate.toISOString(),
    itemCount: sale.items.length,
    totalQuantity: sale.items.reduce((sum, item) => sum + item.quantity, 0),
    subtotalPaise: sale.subtotalPaise,
    createdAt: sale.createdAt.toISOString(),
  };
}

export function toSaleDetailView(
  sale: SaleDocument,
  customer: CustomerDocument | undefined,
  variants: ReadonlyMap<string, VariantWithProduct>,
  actors: ReadonlyMap<string, ActorFields>,
): SaleDetailView {
  const view: SaleDetailView = {
    ...toSaleListItemView(sale, customer),
    items: sale.items.map((item) => ({
      id: item._id.toString(),
      variant: toSaleVariantView(variants.get(item.variant.toString())),
      quantity: item.quantity,
      unitSellingPricePaise: item.unitSellingPricePaise,
      lineTotalPaise: item.quantity * item.unitSellingPricePaise,
    })),
    updatedAt: sale.updatedAt.toISOString(),
  };

  if (sale.notes !== undefined) view.notes = sale.notes;
  if (sale.confirmedAt !== undefined) view.confirmedAt = sale.confirmedAt.toISOString();
  if (sale.cancelledAt !== undefined) view.cancelledAt = sale.cancelledAt.toISOString();

  if (sale.fulfillment !== undefined && sale.fulfillment !== null) {
    view.fulfillment = toStockEventView(
      sale.fulfillment,
      actors.get(sale.fulfillment.by.toString()),
    );
  }

  if (sale.returnRecord !== undefined && sale.returnRecord !== null) {
    view.returnRecord = toStockEventView(
      sale.returnRecord,
      actors.get(sale.returnRecord.by.toString()),
    );
  }

  return view;
}
