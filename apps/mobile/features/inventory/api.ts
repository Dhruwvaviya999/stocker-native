/**
 * Transport for the inventory endpoints — no state, no storage, no navigation.
 *
 * The active company travels on every request as `X-Company-Id`, attached
 * centrally by the axios interceptor. No function here takes a company id, and
 * the server verifies membership independently.
 *
 * NOTE WHAT IS ABSENT: there is no `updateInventory`, and there must never be.
 * The server has no route that sets a quantity to a number — every change is a
 * named operation that records why it happened. A helper here that appeared to
 * offer one would be a lie about what the system can do.
 */

import { z } from 'zod';

import { apiGet, apiPatch, apiPost, type RequestOptions } from '@/lib/api';
import type { Page } from '@/features/catalog/api';

import {
  inventoryDetailSchema,
  inventorySchema,
  movementSchema,
  paginationMetaSchema,
  stockMutationResultSchema,
  stockTransferSchema,
  type Inventory,
  type InventoryDetail,
  type InventoryFilters,
  type InventoryLocation,
  type Movement,
  type MovementFilters,
  type PersistedStockState,
  type StockMutationResult,
  type StockTransfer,
} from './types';

const INVENTORY_BASE = '/api/v1/inventory';

export type { Page };

/** `paginated(inventorySchema)` -> schema for one page of positions. */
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
/* Reads                                                                      */
/* -------------------------------------------------------------------------- */

export interface InventoryPageQuery extends InventoryFilters {
  page: number;
  limit: number;
}

export async function fetchInventory(query: InventoryPageQuery, options?: RequestOptions): Promise<Page<Inventory>> {
  const payload: unknown = await apiGet(
    `${INVENTORY_BASE}${queryString({
      page: query.page,
      limit: query.limit,
      search: query.search,
      location: query.location,
      category: query.categoryId,
      brand: query.brandId,
      stockState: query.stockState,
      sizeType: query.sizeType,
      sort: query.sort,
    })}`,
    options,
  );
  return paginated(inventorySchema).parse(payload);
}

export interface MovementPageQuery extends MovementFilters {
  page: number;
  limit: number;
}

export interface TransferPageQuery {
  page: number;
  limit: number;
  /** Only this variant's transfers. */
  variantId?: string | null | undefined;
}

/** Transfer records, newest first. */
export async function fetchTransfers(
  query: TransferPageQuery,
  options?: RequestOptions,
): Promise<Page<StockTransfer>> {
  const payload: unknown = await apiGet(
    `${INVENTORY_BASE}/transfers${queryString({
      page: query.page,
      limit: query.limit,
      variant: query.variantId,
    })}`,
    options,
  );
  return paginated(stockTransferSchema).parse(payload);
}

export async function fetchMovements(query: MovementPageQuery, options?: RequestOptions): Promise<Page<Movement>> {
  const payload: unknown = await apiGet(
    `${INVENTORY_BASE}/movements${queryString({
      page: query.page,
      limit: query.limit,
      variant: query.variantId,
      product: query.productId,
      location: query.location,
      type: query.type,
      performedBy: query.performedById,
      from: query.from,
      to: query.to,
      sort: query.sort,
    })}`,
    options,
  );
  return paginated(movementSchema).parse(payload);
}

/**
 * Every location a variant is held at.
 *
 * What the stock-out and transfer forms read before letting somebody enter a
 * quantity — availability has to come from the server, not from a number the
 * screen happened to be showing when it was opened.
 */
export async function fetchVariantPositions(variantId: string, options?: RequestOptions): Promise<Inventory[]> {
  const payload: unknown = await apiGet(`${INVENTORY_BASE}/variants/${variantId}/positions`, options);
  return z.array(inventorySchema).parse(payload);
}

export async function fetchInventoryDetail(id: string, options?: RequestOptions): Promise<InventoryDetail> {
  const payload: unknown = await apiGet(`${INVENTORY_BASE}/${id}`, options);
  return inventoryDetailSchema.parse(payload);
}

/**
 * One position's own history, paginated (Phase 13).
 *
 * ============ NOT THE SAME AS `fetchMovements` WITH FILTERS ============
 * The variant and location come from the POSITION ID in the URL, so this
 * cannot be pointed at another position by a query parameter — and the id is
 * what gets authorised, so a position in another company 404s before any
 * movement is read.
 *
 * It is also the only history that RECONCILES with a quantity: replay these
 * entries in order and `inventoryBefore -> inventoryAfter` chains from zero to
 * exactly the number shown above them. A variant-wide feed interleaves two
 * locations and chains against neither.
 *
 * The cost is that a transfer appears here as ONE leg, because its other leg
 * belongs to the other position. That leg names its counterpart — "Shop →
 * Godown" — so it still reads correctly; it simply cannot be grouped into a
 * pair, and `groupMovements` renders it alone rather than hiding it.
 * ======================================================================
 */
export async function fetchPositionMovements(
  inventoryId: string,
  query: MovementPageQuery,
  options?: RequestOptions,
): Promise<Page<Movement>> {
  const payload: unknown = await apiGet(
    `${INVENTORY_BASE}/${inventoryId}/movements${queryString({
      page: query.page,
      limit: query.limit,
      type: query.type,
      from: query.from,
      to: query.to,
      sort: query.sort,
    })}`,
    options,
  );
  return paginated(movementSchema).parse(payload);
}

/* -------------------------------------------------------------------------- */
/* Low stock (Phase 12)                                                       */
/* -------------------------------------------------------------------------- */

export interface LowStockQuery {
  page: number;
  limit: number;
  /** Absent means both attention states. The server refuses anything else. */
  state: PersistedStockState | null;
  location: InventoryLocation | null;
  search: string;
}

/**
 * Positions needing attention, emptiest first.
 *
 * A DIFFERENT ENDPOINT rather than `fetchInventory` with a filter, matching the
 * server: the state restriction is applied there as an argument no query
 * parameter can widen, which is what stops a "low stock" screen quietly
 * showing healthy stock.
 */
export async function fetchLowStock(
  query: LowStockQuery,
  options?: RequestOptions,
): Promise<Page<Inventory>> {
  const payload: unknown = await apiGet(
    `${INVENTORY_BASE}/low-stock${queryString({
      page: query.page,
      limit: query.limit,
      state: query.state,
      location: query.location,
      search: query.search,
    })}`,
    options,
  );
  return paginated(inventorySchema).parse(payload);
}

/**
 * The reorder policy for one position.
 *
 * ABSENT AND NULL ARE DIFFERENT, exactly as on the server: an omitted field
 * keeps its stored value, an explicit `null` clears it. The type says so with
 * `| null` on an optional property.
 */
export interface ReorderSettingsInput {
  reorderPoint?: number | null;
  reorderTarget?: number | null;
  isReorderEnabled?: boolean;
}

export async function updateReorderSettings(
  inventoryId: string,
  input: ReorderSettingsInput,
): Promise<InventoryDetail> {
  const payload: unknown = await apiPatch(
    `${INVENTORY_BASE}/${inventoryId}/reorder-settings`,
    input,
  );
  return inventoryDetailSchema.parse(payload);
}

/* -------------------------------------------------------------------------- */
/* Operations                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Shared by every operation. `idempotencyKey` is REQUIRED, exactly as the server
 * requires it — an optional field here would let a caller forget the one thing
 * that makes a retry safe.
 */
export interface StockOperationInput {
  variant: string;
  idempotencyKey: string;
  reason?: string;
}

export interface StockMoveInput extends StockOperationInput {
  location: InventoryLocation;
  quantity: number;
}

export async function stockIn(input: StockMoveInput): Promise<StockMutationResult> {
  const payload: unknown = await apiPost(`${INVENTORY_BASE}/stock-in`, input);
  return stockMutationResultSchema.parse(payload);
}

export async function stockOut(input: StockMoveInput): Promise<StockMutationResult> {
  const payload: unknown = await apiPost(`${INVENTORY_BASE}/stock-out`, input);
  return stockMutationResultSchema.parse(payload);
}

export async function stockReturn(input: StockMoveInput): Promise<StockMutationResult> {
  const payload: unknown = await apiPost(`${INVENTORY_BASE}/returns`, input);
  return stockMutationResultSchema.parse(payload);
}

/**
 * A correction to match a physical count.
 *
 * TAKES A TARGET, NOT A DELTA — `physicalQuantity` is what was counted on the
 * shelf, and the server works out the difference from whatever it finds. That is
 * what stops a sale landing mid-count from turning a correct count into a wrong
 * adjustment.
 *
 * `expectedQuantity` is the figure the screen SHOWED the person counting. The
 * server refuses if stock has moved since, rather than applying the correction
 * over somebody else's change.
 */
export interface StockAdjustmentInput extends StockOperationInput {
  location: InventoryLocation;
  physicalQuantity: number;
  expectedQuantity?: number;
  /** Required for an adjustment alone — an audit that cannot ask why is not one. */
  reason: string;
}

export async function stockAdjust(input: StockAdjustmentInput): Promise<StockMutationResult> {
  const payload: unknown = await apiPost(`${INVENTORY_BASE}/adjustments`, input);
  return stockMutationResultSchema.parse(payload);
}

export interface StockTransferInput extends StockOperationInput {
  fromLocation: InventoryLocation;
  toLocation: InventoryLocation;
  quantity: number;
}

export async function stockTransfer(input: StockTransferInput): Promise<StockMutationResult> {
  const payload: unknown = await apiPost(`${INVENTORY_BASE}/transfers`, input);
  return stockMutationResultSchema.parse(payload);
}

/** Several variants, one transfer, one number. All lines land or none do. */
export interface StockTransferBatchInput {
  fromLocation: InventoryLocation;
  toLocation: InventoryLocation;
  lines: { variant: string; quantity: number }[];
  reason?: string;
  idempotencyKey: string;
}

export async function stockTransferBatch(
  input: StockTransferBatchInput,
): Promise<StockMutationResult> {
  const payload: unknown = await apiPost(`${INVENTORY_BASE}/transfers/batch`, input);
  return stockMutationResultSchema.parse(payload);
}

/** One counted position of opening stock. */
export interface OpeningStockLine {
  variant: string;
  location: InventoryLocation;
  /** What is on the shelf. At least 1: an empty field is simply not sent. */
  quantity: number;
}

/**
 * Stock that was on the shelves before the app was, for positions that have
 * never existed. Recorded as counts (adjustments), not purchases, so it needs
 * no supplier. All lines land or none do.
 */
export interface OpeningStockInput {
  lines: OpeningStockLine[];
  /** Kept after "Opening stock: " on every line's movement. */
  note?: string;
  idempotencyKey: string;
}

export async function recordOpeningStock(input: OpeningStockInput): Promise<StockMutationResult> {
  const payload: unknown = await apiPost(`${INVENTORY_BASE}/opening-stock`, input);
  return stockMutationResultSchema.parse(payload);
}

/** The server's own page cap; a product's positions are collected in pages of it. */
const PRODUCT_POSITIONS_PAGE_SIZE = 100;

/**
 * Every position of one product, across all pages.
 *
 * For the opening-stock screen, which must know which positions already exist:
 * those take no opening stock. Followed to the last page, because a large
 * article in two locations can outgrow one.
 */
export async function fetchProductPositions(
  productId: string,
  options?: RequestOptions,
): Promise<Inventory[]> {
  const positions: Inventory[] = [];
  for (let page = 1; ; page += 1) {
    const payload: unknown = await apiGet(
      `${INVENTORY_BASE}${queryString({ product: productId, page, limit: PRODUCT_POSITIONS_PAGE_SIZE })}`,
      options,
    );
    const result = paginated(inventorySchema).parse(payload);
    positions.push(...result.items);
    if (!result.meta.hasMore) return positions;
  }
}

export async function fetchTransfer(id: string, options?: RequestOptions): Promise<StockTransfer> {
  const payload: unknown = await apiGet(`${INVENTORY_BASE}/transfers/${id}`, options);
  return stockTransferSchema.parse(payload);
}
