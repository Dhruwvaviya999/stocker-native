import { z } from 'zod';

import { sizeTypeSchema, type SizeType } from '@/features/catalog/variant-label';

import { paginationMetaSchema } from '@/features/catalog/types';

/**
 * Wire shapes for `/api/v1/inventory`, as they arrive after the response
 * envelope has been unwrapped.
 *
 * Schema first, type second: the network is the one boundary where TypeScript's
 * guarantees stop, so every payload is parsed rather than asserted.
 *
 * QUANTITIES ARE WHOLE UNITS, not paise — inventory carries no money at all.
 * Prices live on the catalog, and duplicating them here would create a second
 * place for them to be wrong.
 */

export { paginationMetaSchema };
export type { PaginationMeta } from '@/features/catalog/types';

/**
 * Where stock sits. Mirrors the server's `InventoryLocation` exactly — a
 * location the app has never heard of must fail loudly here rather than render
 * as a blank chip next to a quantity somebody is about to act on.
 */
export const inventoryLocationSchema = z.enum(['SHOP', 'GODOWN']);

export type InventoryLocation = z.infer<typeof inventoryLocationSchema>;

export const LOCATION_LABEL: Readonly<Record<InventoryLocation, string>> = {
  SHOP: 'Shop',
  GODOWN: 'Godown',
};

export const LOCATION_OPTIONS: readonly InventoryLocation[] = ['SHOP', 'GODOWN'];

/** Why stock moved. Mirrors the server's `MovementType`. */
export const movementTypeSchema = z.enum([
  'PURCHASE',
  'SALE',
  'TRANSFER_OUT',
  'TRANSFER_IN',
  'ADJUSTMENT',
  /** Goods sent back to a supplier. Decreases stock. */
  'PURCHASE_RETURN',
  /** Goods a customer brought back. Increases stock. */
  'SALES_RETURN',
]);

export type MovementType = z.infer<typeof movementTypeSchema>;

/**
 * Which document raised a movement. Mirrors the API's `MovementReferenceType`:
 * a purchase order receipt or return, a sale, or a transfer record.
 */
export const movementReferenceTypeSchema = z.enum(['PURCHASE_ORDER', 'SALE', 'TRANSFER']);

export type MovementReferenceType = z.infer<typeof movementReferenceTypeSchema>;

/**
 * Enough of the catalog to identify what a position holds.
 *
 * NULLABLE, and handled everywhere it is rendered. The server returns null when
 * the variant behind a row can no longer be loaded, and a movement for a
 * deleted variant is still a real historical fact that must not disappear from
 * the ledger because its label is gone.
 */
export const inventoryProductSchema = z.object({
  productId: z.string().min(1),
  articleNo: z.string(),
  articleName: z.string(),
  variantId: z.string().min(1),
  sku: z.string(),
  barcode: z.string().optional(),
  size: z.string().optional(),
  color: z.string().optional(),
  sizeType: sizeTypeSchema,
  imageUrl: z.string().optional(),
});

/**
 * The PERSISTED stock state — what a position IS, as the server decided it.
 *
 * Distinct from `StockStateFilter` below, which is what a caller ASKS FOR. They
 * are easy to confuse and must not be merged: the filter has members the state
 * does not (`in_stock`, `attention`) and the state is the value the server's
 * alerting was based on.
 *
 * NEVER RECOMPUTED ON THE CLIENT. A `quantity <= reorderPoint` here would be a
 * second implementation of a rule that already exists twice on the server, free
 * to disagree with the one that decided whether to send a notification.
 *
 * ============ THE VALUES ARE THE SERVER'S, VERBATIM ============
 * UPPERCASE, matching `StockState` on the server and every other domain enum
 * that crosses this wire — `InventoryLocation` is `SHOP`, `MovementType` is
 * `SALE`. There is no case conversion anywhere in this app, deliberately: a
 * translation layer is a second vocabulary, and the moment one exists somebody
 * writes a comparison against the wrong one.
 *
 * These shipped lowercase in Phase 12 and every real response failed to parse.
 * Nothing caught it because the specs mock the transport, so the schema was
 * never handed a real payload. `wire-contract.spec.ts` now parses the literal
 * strings the server documents, which is the test that would have.
 * ==============================================================
 */
export const persistedStockStateSchema = z.enum(['NORMAL', 'LOW', 'OUT_OF_STOCK']);

export type PersistedStockState = z.infer<typeof persistedStockStateSchema>;

export const PERSISTED_STOCK_STATE_LABEL: Readonly<Record<PersistedStockState, string>> = {
  NORMAL: 'In stock',
  LOW: 'Low stock',
  OUT_OF_STOCK: 'Out of stock',
};

/** The two states that put a position on the low-stock screen. */
export const ATTENTION_STOCK_STATES: readonly PersistedStockState[] = ['LOW', 'OUT_OF_STOCK'];

export function needsAttention(state: PersistedStockState | undefined): boolean {
  return state !== undefined && ATTENTION_STOCK_STATES.includes(state);
}

export const inventorySchema = z.object({
  id: z.string().min(1),
  location: inventoryLocationSchema,
  quantity: z.number().int().nonnegative(),
  product: inventoryProductSchema.nullable(),
  updatedAt: z.string(),

  /* --- Reorder policy and derived state (Phase 12) ---------------------- */

  /*
   * DEFAULTED, not required, and the defaults are the "nothing configured"
   * answers. A position persisted in the query cache before this phase existed
   * has none of these fields, and a hard failure there would blank a screen
   * over data the server is about to re-send anyway.
   */
  stockState: persistedStockStateSchema.default('NORMAL'),
  reorderPoint: z.number().int().nonnegative().nullable().default(null),
  reorderTarget: z.number().int().nonnegative().nullable().default(null),
  isReorderEnabled: z.boolean().default(true),
  /**
   * `reorderTarget - quantity`, floored at zero, computed by the SERVER.
   *
   * A suggestion and nothing else — this app creates no purchase order from it,
   * and no screen may imply that it does.
   */
  suggestedReplenishment: z.number().int().nonnegative().nullable().default(null),
});

export const movementActorSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
});

export const movementSchema = z.object({
  id: z.string().min(1),
  type: movementTypeSchema,
  /**
   * SIGNED ONLY FOR `ADJUSTMENT`; positive for every other type, which takes its
   * direction from `type`. Never render a raw sign — use `movementDelta` in
   * `./movement-display.ts`, which applies the one convention in one place.
   */
  quantity: z.number().int(),
  location: inventoryLocationSchema,
  /** The other end of a transfer. Absent on every other type. */
  counterpartLocation: inventoryLocationSchema.optional(),
  inventoryBefore: z.number().int().nonnegative(),
  inventoryAfter: z.number().int().nonnegative(),
  reason: z.string().optional(),
  referenceType: movementReferenceTypeSchema.optional(),
  referenceId: z.string().optional(),
  idempotencyKey: z.string(),
  performedBy: movementActorSchema.nullable(),
  createdAt: z.string(),
  product: inventoryProductSchema.nullable(),
});

export const inventoryDetailSchema = z.object({
  inventory: inventorySchema,
  recentMovements: z.array(movementSchema),
});

/**
 * What every stock operation answers with.
 *
 * `replayed: true` means the idempotency key had been seen and NOTHING was
 * applied — `movements` are the original entries. The confirmation screen says
 * so out loud rather than reporting a second success for one action.
 */
export const stockTransferLineSchema = z.object({
  quantity: z.number().int().positive(),
  product: inventoryProductSchema.nullable(),
});

/**
 * A transfer's record (`TR-2026-000012`): `GET /inventory/transfers` and the
 * `transfer` on a transfer's mutation result. One line or many; every ledger
 * leg carries `referenceType: 'TRANSFER'` and this `id`.
 */
export const stockTransferSchema = z.object({
  id: z.string().min(1),
  transferNumber: z.string().min(1),
  fromLocation: inventoryLocationSchema,
  toLocation: inventoryLocationSchema,
  lines: z.array(stockTransferLineSchema).min(1),
  totalQuantity: z.number().int().positive(),
  reason: z.string().optional(),
  transferredBy: movementActorSchema.nullable(),
  createdAt: z.string(),
});

export const stockMutationResultSchema = z.object({
  inventory: z.array(inventorySchema),
  movements: z.array(movementSchema),
  replayed: z.boolean(),
  /**
   * Only on a transfer's result. Null when replaying a transfer made before
   * transfer records existed.
   */
  transfer: stockTransferSchema.nullable().optional(),
});

export type InventoryProduct = z.infer<typeof inventoryProductSchema>;
export type Inventory = z.infer<typeof inventorySchema>;
export type MovementActor = z.infer<typeof movementActorSchema>;
export type Movement = z.infer<typeof movementSchema>;
export type InventoryDetail = z.infer<typeof inventoryDetailSchema>;
export type StockMutationResult = z.infer<typeof stockMutationResultSchema>;
export type StockTransfer = z.infer<typeof stockTransferSchema>;
export type StockTransferLine = z.infer<typeof stockTransferLineSchema>;

/* -------------------------------------------------------------------------- */
/* List filters                                                               */
/* -------------------------------------------------------------------------- */

export const INVENTORY_SORTS = ['recent', 'oldest', 'quantity_asc', 'quantity_desc'] as const;

export type InventorySort = (typeof INVENTORY_SORTS)[number];

export const INVENTORY_SORT_LABEL: Readonly<Record<InventorySort, string>> = {
  recent: 'Recently changed',
  oldest: 'Least recently changed',
  quantity_asc: 'Quantity (low to high)',
  quantity_desc: 'Quantity (high to low)',
};

export const DEFAULT_INVENTORY_SORT: InventorySort = 'recent';

/**
 * Stock state as a QUERY FILTER, mirroring the server's `StockStateFilter`.
 *
 * `in_stock` and `out` keep the values they had before reorder points existed,
 * so nothing that already used them changed meaning.
 */
export const STOCK_STATES = ['in_stock', 'low', 'attention', 'out'] as const;

export type StockState = (typeof STOCK_STATES)[number];

export const STOCK_STATE_LABEL: Readonly<Record<StockState, string>> = {
  in_stock: 'In stock',
  low: 'Low stock',
  attention: 'Needs attention',
  out: 'Out of stock',
};

/**
 * The filters the inventory list can apply. Component state, not a store — they
 * belong to one screen and mean nothing outside it.
 */
export interface InventoryFilters {
  search: string;
  /** `null` means every location, which is the default. */
  location: InventoryLocation | null;
  categoryId: string | null;
  brandId: string | null;
  stockState: StockState | null;
  /** Variants of this size type only; `null` is any. */
  sizeType: SizeType | null;
  sort: InventorySort;
}

export const EMPTY_INVENTORY_FILTERS: InventoryFilters = {
  search: '',
  location: null,
  categoryId: null,
  brandId: null,
  stockState: null,
  sizeType: null,
  sort: DEFAULT_INVENTORY_SORT,
};

/**
 * How many filters are applied, ignoring search and sort.
 *
 * Search has its own visible input and sort always has a value, so counting
 * them would leave the filter button permanently badged. Location is counted:
 * it is a chip row, but "Shop only" is a real narrowing a person can forget.
 */
export function countActiveInventoryFilters(filters: InventoryFilters): number {
  return [
    filters.location,
    filters.categoryId,
    filters.brandId,
    filters.stockState,
    filters.sizeType,
  ].filter((value) => value !== null).length;
}

/** Filters for the movement history feed. Independent of the list filters. */
export interface MovementFilters {
  variantId: string | null;
  productId: string | null;
  location: InventoryLocation | null;
  type: MovementType | null;
  performedById: string | null;
  from: string | null;
  to: string | null;
  sort: 'newest' | 'oldest';
}

export const EMPTY_MOVEMENT_FILTERS: MovementFilters = {
  variantId: null,
  productId: null,
  location: null,
  type: null,
  performedById: null,
  from: null,
  to: null,
  sort: 'newest',
};

export function countActiveMovementFilters(filters: MovementFilters): number {
  return [
    filters.variantId,
    filters.productId,
    filters.location,
    filters.type,
    filters.performedById,
    filters.from,
    filters.to,
  ].filter((value) => value !== null).length;
}
