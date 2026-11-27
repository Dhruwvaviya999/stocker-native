/**
 * Transport for the supplier and purchasing endpoints — no state, no storage,
 * no navigation.
 *
 * The active company travels on every request as `X-Company-Id`, attached
 * centrally by the axios interceptor. No function here takes a company id, and
 * the server verifies membership independently.
 *
 * NOTE WHAT IS ABSENT: nothing writes a purchase order's STATUS. The server has
 * no route that accepts one — submit, cancel and receive each compute it — and a
 * helper here that appeared to offer one would be a lie about what the system
 * can do.
 */

import { z } from 'zod';

import type { Page } from '@/features/catalog/api';
import { apiDelete, apiGet, apiPatch, apiPost, type RequestOptions } from '@/lib/api';

import {
  paginationMetaSchema,
  purchaseOrderDetailSchema,
  purchaseOrderListItemSchema,
  purchaseReceiptSchema,
  purchaseReturnResultSchema,
  purchaseReturnSchema,
  receivingResultSchema,
  supplierSchema,
  type PurchaseOrderDetail,
  type PurchaseOrderFilters,
  type PurchaseOrderListItem,
  type PurchaseReceipt,
  type PurchaseReturn,
  type PurchaseReturnResult,
  type ReceivingResult,
  type Supplier,
  type SupplierFilters,
} from './types';
import type { InventoryLocation } from '@/features/inventory/types';

const SUPPLIERS_BASE = '/api/v1/suppliers';
const ORDERS_BASE = '/api/v1/purchase-orders';

export type { Page };

/** `paginated(supplierSchema)` -> schema for one page of suppliers. */
function paginated<TSchema extends z.ZodType>(item: TSchema) {
  return z.object({ items: z.array(item), meta: paginationMetaSchema });
}

/**
 * Builds a query string from defined values only.
 *
 * An `undefined` or `null` filter must be ABSENT rather than sent as the string
 * `"null"`, which the server would reject as a malformed id.
 */
function queryString(params: Record<string, string | number | boolean | null | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded === '' ? '' : `?${encoded}`;
}

/* -------------------------------------------------------------------------- */
/* Suppliers                                                                  */
/* -------------------------------------------------------------------------- */

export interface SupplierPageQuery extends SupplierFilters {
  page: number;
  limit: number;
}

export async function fetchSuppliers(query: SupplierPageQuery, options?: RequestOptions): Promise<Page<Supplier>> {
  const payload: unknown = await apiGet(
    `${SUPPLIERS_BASE}${queryString({
      page: query.page,
      limit: query.limit,
      search: query.search,
      isActive: query.isActive,
      sort: query.sort,
    })}`,
    options,
  );
  return paginated(supplierSchema).parse(payload);
}

export async function fetchSupplier(id: string, options?: RequestOptions): Promise<Supplier> {
  const payload: unknown = await apiGet(`${SUPPLIERS_BASE}/${id}`, options);
  return supplierSchema.parse(payload);
}

export interface SupplierContactInput {
  name: string;
  phone?: string;
  email?: string;
  designation?: string;
}

export interface SupplierInput {
  name: string;
  contactPerson?: string;
  phone?: string;
  email?: string;
  address?: string;
  notes?: string;
  contacts?: SupplierContactInput[];
}

export async function createSupplier(input: SupplierInput): Promise<Supplier> {
  const payload: unknown = await apiPost(SUPPLIERS_BASE, input);
  return supplierSchema.parse(payload);
}

/**
 * `isActive` is deliberately NOT accepted here — the server's DTO rejects it.
 * Deactivating is always a deliberate act through `setSupplierStatus`, never
 * something that rides along in an edit meant to fix a phone number.
 */
export async function updateSupplier(id: string, input: SupplierInput): Promise<Supplier> {
  const payload: unknown = await apiPatch(`${SUPPLIERS_BASE}/${id}`, input);
  return supplierSchema.parse(payload);
}

export async function setSupplierStatus(id: string, isActive: boolean): Promise<Supplier> {
  const payload: unknown = await apiPatch(`${SUPPLIERS_BASE}/${id}/status`, { isActive });
  return supplierSchema.parse(payload);
}

/** Deactivates. The server never removes a supplier — history must resolve. */
export async function deactivateSupplier(id: string): Promise<Supplier> {
  const payload: unknown = await apiDelete(`${SUPPLIERS_BASE}/${id}`);
  return supplierSchema.parse(payload);
}

/* -------------------------------------------------------------------------- */
/* Purchase orders                                                            */
/* -------------------------------------------------------------------------- */

export interface PurchaseOrderPageQuery extends PurchaseOrderFilters {
  page: number;
  limit: number;
}

export async function fetchPurchaseOrders(
  query: PurchaseOrderPageQuery,
  options?: RequestOptions,
): Promise<Page<PurchaseOrderListItem>> {
  const payload: unknown = await apiGet(
    `${ORDERS_BASE}${queryString({
      page: query.page,
      limit: query.limit,
      search: query.search,
      status: query.status,
      supplier: query.supplierId,
      from: query.from,
      to: query.to,
      sort: query.sort,
    })}`,
    options,
  );
  return paginated(purchaseOrderListItemSchema).parse(payload);
}

export async function fetchPurchaseOrder(id: string, options?: RequestOptions): Promise<PurchaseOrderDetail> {
  const payload: unknown = await apiGet(`${ORDERS_BASE}/${id}`, options);
  return purchaseOrderDetailSchema.parse(payload);
}

export async function fetchReceipts(
  orderId: string,
  page = 1,
  limit = 20,
  options?: RequestOptions,
): Promise<Page<PurchaseReceipt>> {
  const payload: unknown = await apiGet(
    `${ORDERS_BASE}/${orderId}/receipts${queryString({ page, limit })}`,
    options,
  );
  return paginated(purchaseReceiptSchema).parse(payload);
}

/** Returns to the supplier recorded against an order, newest first. */
export async function fetchPurchaseReturns(
  orderId: string,
  page = 1,
  limit = 20,
  options?: RequestOptions,
): Promise<Page<PurchaseReturn>> {
  const payload: unknown = await apiGet(
    `${ORDERS_BASE}/${orderId}/returns${queryString({ page, limit })}`,
    options,
  );
  return paginated(purchaseReturnSchema).parse(payload);
}

/** Prices are INTEGER PAISE. Never rupees — see `features/catalog/money.ts`. */
export interface PurchaseOrderItemInput {
  /** The VARIANT id. Not a SKU — see the server's `PurchaseOrderItem`. */
  variant: string;
  orderedQuantity: number;
  unitPurchasePricePaise: number;
}

export interface PurchaseOrderInput {
  supplier: string;
  items: PurchaseOrderItemInput[];
  orderDate?: string;
  expectedDate?: string;
  supplierReference?: string;
  notes?: string;
}

/** Always creates a DRAFT. Submitting is a separate, explicit act. */
export async function createPurchaseOrder(
  input: PurchaseOrderInput,
): Promise<PurchaseOrderDetail> {
  const payload: unknown = await apiPost(ORDERS_BASE, input);
  return purchaseOrderDetailSchema.parse(payload);
}

/** Drafts only. The server refuses anything past DRAFT. */
export async function updatePurchaseOrder(
  id: string,
  input: Partial<PurchaseOrderInput>,
): Promise<PurchaseOrderDetail> {
  const payload: unknown = await apiPatch(`${ORDERS_BASE}/${id}`, input);
  return purchaseOrderDetailSchema.parse(payload);
}

export async function submitPurchaseOrder(id: string): Promise<PurchaseOrderDetail> {
  const payload: unknown = await apiPost(`${ORDERS_BASE}/${id}/submit`, {});
  return purchaseOrderDetailSchema.parse(payload);
}

export async function cancelPurchaseOrder(id: string): Promise<PurchaseOrderDetail> {
  const payload: unknown = await apiPost(`${ORDERS_BASE}/${id}/cancel`, {});
  return purchaseOrderDetailSchema.parse(payload);
}

/**
 * Records a delivery. Moves stock through the inventory engine, server-side.
 *
 * NOTE WHAT A LINE CARRIES: a purchase-order line id and a quantity, and nothing
 * else. No variant, no price — both are settled by the order, and the server
 * reads them from it. Sending either is rejected.
 */
export interface ReceiveLineInput {
  purchaseOrderItem: string;
  quantity: number;
}

export interface ReceiveInput {
  location: InventoryLocation;
  lines: ReceiveLineInput[];
  /** REQUIRED. See `useIdempotencyKey` — one key per user intent, held across retries. */
  idempotencyKey: string;
  notes?: string;
}

export async function receivePurchaseOrder(
  orderId: string,
  input: ReceiveInput,
): Promise<ReceivingResult> {
  const payload: unknown = await apiPost(`${ORDERS_BASE}/${orderId}/receive`, input);
  return receivingResultSchema.parse(payload);
}

/**
 * Sends received goods back to the supplier. Stock leaves `location` through
 * the inventory engine, server-side, as a PURCHASE_RETURN movement.
 *
 * Lines carry the purchase-order line and a quantity only, like a receipt.
 */
export interface PurchaseReturnInput {
  location: InventoryLocation;
  lines: ReceiveLineInput[];
  /** REQUIRED. One key per user intent, held across retries. */
  idempotencyKey: string;
  reason?: string;
}

export async function returnPurchaseOrder(
  orderId: string,
  input: PurchaseReturnInput,
): Promise<PurchaseReturnResult> {
  // Built field by field: the API rejects unknown properties.
  const body: PurchaseReturnInput = {
    location: input.location,
    lines: input.lines.map((line) => ({
      purchaseOrderItem: line.purchaseOrderItem,
      quantity: line.quantity,
    })),
    idempotencyKey: input.idempotencyKey,
    ...(input.reason === undefined || input.reason.trim() === ''
      ? {}
      : { reason: input.reason.trim() }),
  };
  const payload: unknown = await apiPost(`${ORDERS_BASE}/${orderId}/returns`, body);
  return purchaseReturnResultSchema.parse(payload);
}
