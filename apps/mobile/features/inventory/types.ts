import { z } from 'zod';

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
  'RETURN',
]);

export type MovementType = z.infer<typeof movementTypeSchema>;

export const movementReferenceTypeSchema = z.enum(['PURCHASE', 'SALE']);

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
  imageUrl: z.string().optional(),
});

export const inventorySchema = z.object({
  id: z.string().min(1),
  location: inventoryLocationSchema,
  quantity: z.number().int().nonnegative(),
  product: inventoryProductSchema.nullable(),
  updatedAt: z.string(),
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
export const stockMutationResultSchema = z.object({
  inventory: z.array(inventorySchema),
  movements: z.array(movementSchema),
  replayed: z.boolean(),
});

export type InventoryProduct = z.infer<typeof inventoryProductSchema>;
export type Inventory = z.infer<typeof inventorySchema>;
export type MovementActor = z.infer<typeof movementActorSchema>;
export type Movement = z.infer<typeof movementSchema>;
export type InventoryDetail = z.infer<typeof inventoryDetailSchema>;
export type StockMutationResult = z.infer<typeof stockMutationResultSchema>;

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
 * Stock state as a NAMED set rather than a boolean, mirroring the server. Leaves
 * room for a `low` member when thresholds arrive, without changing any caller.
 */
export const STOCK_STATES = ['in_stock', 'out'] as const;

export type StockState = (typeof STOCK_STATES)[number];

export const STOCK_STATE_LABEL: Readonly<Record<StockState, string>> = {
  in_stock: 'In stock',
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
  sort: InventorySort;
}

export const EMPTY_INVENTORY_FILTERS: InventoryFilters = {
  search: '',
  location: null,
  categoryId: null,
  brandId: null,
  stockState: null,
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
  return [filters.location, filters.categoryId, filters.brandId, filters.stockState].filter(
    (value) => value !== null,
  ).length;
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
