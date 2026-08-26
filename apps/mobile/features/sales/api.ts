/**
 * Transport for the customer and sales endpoints — no state, no storage, no
 * navigation.
 *
 * The active company travels on every request as `X-Company-Id`, attached
 * centrally by the axios interceptor. No function here takes a company id, and
 * the server verifies membership independently.
 *
 * NOTE WHAT IS ABSENT: nothing writes a sale's STATUS. The server has no route
 * that accepts one — confirm, cancel, fulfil and return each compute it — and a
 * helper here that appeared to offer one would be a lie about what the system
 * can do.
 *
 * ALSO ABSENT: any way to fulfil PART of a sale. The server takes a location and
 * an idempotency key and nothing else, because Phase 7 moves a sale whole.
 */

import { z } from 'zod';

import type { Page } from '@/features/catalog/api';
import type { InventoryLocation } from '@/features/inventory/types';
import { apiDelete, apiGet, apiPatch, apiPost, type RequestOptions } from '@/lib/api';

import {
  customerSchema,
  paginationMetaSchema,
  saleDetailSchema,
  saleListItemSchema,
  saleStockResultSchema,
  type Customer,
  type CustomerFilters,
  type SaleDetail,
  type SaleFilters,
  type SaleListItem,
  type SaleStockResult,
} from './types';

const CUSTOMERS_BASE = '/api/v1/customers';
const SALES_BASE = '/api/v1/sales';

export type { Page };

/** `paginated(customerSchema)` -> schema for one page of customers. */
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
/* Customers                                                                  */
/* -------------------------------------------------------------------------- */

export interface CustomerPageQuery extends CustomerFilters {
  page: number;
  limit: number;
}

export async function fetchCustomers(query: CustomerPageQuery, options?: RequestOptions): Promise<Page<Customer>> {
  const payload: unknown = await apiGet(
    `${CUSTOMERS_BASE}${queryString({
      page: query.page,
      limit: query.limit,
      search: query.search,
      isActive: query.isActive,
      sort: query.sort,
    })}`,
    options,
  );
  return paginated(customerSchema).parse(payload);
}

export async function fetchCustomer(id: string, options?: RequestOptions): Promise<Customer> {
  const payload: unknown = await apiGet(`${CUSTOMERS_BASE}/${id}`, options);
  return customerSchema.parse(payload);
}

/** The sales made to one customer, newest first. Paginated server-side. */
export async function fetchCustomerSales(
  id: string,
  page = 1,
  limit = 20,
  options?: RequestOptions,
): Promise<Page<SaleListItem>> {
  const payload: unknown = await apiGet(
    `${CUSTOMERS_BASE}/${id}/sales${queryString({ page, limit })}`,
    options,
  );
  return paginated(saleListItemSchema).parse(payload);
}

export interface CustomerInput {
  name: string;
  phone?: string;
  email?: string;
  address?: string;
  notes?: string;
}

export async function createCustomer(input: CustomerInput): Promise<Customer> {
  const payload: unknown = await apiPost(CUSTOMERS_BASE, input);
  return customerSchema.parse(payload);
}

/**
 * `isActive` is deliberately NOT accepted here — the server's DTO rejects it.
 * Deactivating is always a deliberate act through `setCustomerStatus`, never
 * something that rides along in an edit meant to fix a phone number.
 */
export async function updateCustomer(id: string, input: CustomerInput): Promise<Customer> {
  const payload: unknown = await apiPatch(`${CUSTOMERS_BASE}/${id}`, input);
  return customerSchema.parse(payload);
}

export async function setCustomerStatus(id: string, isActive: boolean): Promise<Customer> {
  const payload: unknown = await apiPatch(`${CUSTOMERS_BASE}/${id}/status`, { isActive });
  return customerSchema.parse(payload);
}

/** Deactivates. The server never removes a customer — sales history must resolve. */
export async function deactivateCustomer(id: string): Promise<Customer> {
  const payload: unknown = await apiDelete(`${CUSTOMERS_BASE}/${id}`);
  return customerSchema.parse(payload);
}

/* -------------------------------------------------------------------------- */
/* Sales                                                                      */
/* -------------------------------------------------------------------------- */

export interface SalePageQuery extends SaleFilters {
  page: number;
  limit: number;
}

export async function fetchSales(query: SalePageQuery, options?: RequestOptions): Promise<Page<SaleListItem>> {
  const payload: unknown = await apiGet(
    `${SALES_BASE}${queryString({
      page: query.page,
      limit: query.limit,
      search: query.search,
      status: query.status,
      customer: query.customerId,
      from: query.from,
      to: query.to,
      sort: query.sort,
    })}`,
    options,
  );
  return paginated(saleListItemSchema).parse(payload);
}

export async function fetchSale(id: string, options?: RequestOptions): Promise<SaleDetail> {
  const payload: unknown = await apiGet(`${SALES_BASE}/${id}`, options);
  return saleDetailSchema.parse(payload);
}

/** Prices are INTEGER PAISE. Never rupees — see `features/catalog/money.ts`. */
export interface SaleItemInput {
  /** The VARIANT id. Not a SKU — see the server's `SaleItem`. */
  variant: string;
  quantity: number;
  unitSellingPricePaise: number;
}

export interface SaleInput {
  /** Absent means a WALK-IN sale, which is a real case rather than missing data. */
  customer?: string;
  items: SaleItemInput[];
  orderDate?: string;
  notes?: string;
}

/** Always creates a DRAFT. Confirming is a separate, explicit act. */
export async function createSale(input: SaleInput): Promise<SaleDetail> {
  const payload: unknown = await apiPost(SALES_BASE, input);
  return saleDetailSchema.parse(payload);
}

/**
 * Drafts only. The server refuses anything past DRAFT.
 *
 * `customer: null` CLEARS the customer, turning the sale into a walk-in — an
 * absent field means "leave alone", so the two cannot share a representation.
 */
export interface SaleUpdateInput extends Partial<Omit<SaleInput, 'customer'>> {
  customer?: string | null;
}

export async function updateSale(id: string, input: SaleUpdateInput): Promise<SaleDetail> {
  const payload: unknown = await apiPatch(`${SALES_BASE}/${id}`, input);
  return saleDetailSchema.parse(payload);
}

export async function confirmSale(id: string): Promise<SaleDetail> {
  const payload: unknown = await apiPost(`${SALES_BASE}/${id}/confirm`, {});
  return saleDetailSchema.parse(payload);
}

export async function cancelSale(id: string): Promise<SaleDetail> {
  const payload: unknown = await apiPost(`${SALES_BASE}/${id}/cancel`, {});
  return saleDetailSchema.parse(payload);
}

/**
 * Fulfilling a sale, or taking one back.
 *
 * NOTE WHAT A REQUEST CARRIES: a location and an idempotency key. No items, no
 * quantities — the sale's own lines settle what moves, and accepting a subset
 * would be partial fulfilment by the back door.
 */
export interface SaleStockEventInput {
  location: InventoryLocation;
  /** REQUIRED. See `useIdempotencyKey` — one key per intent, held across retries. */
  idempotencyKey: string;
  notes?: string;
}

export async function fulfilSale(id: string, input: SaleStockEventInput): Promise<SaleStockResult> {
  const payload: unknown = await apiPost(`${SALES_BASE}/${id}/fulfill`, input);
  return saleStockResultSchema.parse(payload);
}

export async function returnSale(id: string, input: SaleStockEventInput): Promise<SaleStockResult> {
  const payload: unknown = await apiPost(`${SALES_BASE}/${id}/return`, input);
  return saleStockResultSchema.parse(payload);
}
