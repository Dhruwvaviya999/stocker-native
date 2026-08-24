/**
 * Public surface of the inventory feature.
 *
 * Screens import from here; nothing outside this folder reaches into its files
 * directly. `api.ts` is exported for its input types, not so a screen can call
 * it — every read and write goes through the hooks, which own the cache keys
 * and the invalidation.
 */

export {
  fetchInventory,
  fetchInventoryDetail,
  fetchMovements,
  fetchVariantPositions,
  stockAdjust,
  stockIn,
  stockOut,
  stockReturn,
  stockTransfer,
} from './api';
export type {
  InventoryPageQuery,
  MovementPageQuery,
  Page,
  StockAdjustmentInput,
  StockMoveInput,
  StockOperationInput,
  StockTransferInput,
} from './api';

export { createIdempotencyKey, IDEMPOTENCY_KEY_PATTERN } from './idempotency';

export { InventoryCard } from './inventory-card';
export type { InventoryCardProps } from './inventory-card';

export { LocationChips } from './location-chips';
export type { LocationChipsProps } from './location-chips';

export {
  formatDelta,
  formatMovementTime,
  MOVEMENT_TYPE_ICON,
  MOVEMENT_TYPE_LABEL,
  movementDelta,
  movementDirection,
  movementLocationLabel,
  movementTone,
  productLabel,
  productSubLabel,
} from './movement-display';
export type { MovementDirection } from './movement-display';

export { MovementRow } from './movement-row';
export type { MovementRowProps } from './movement-row';

export {
  isOperationKind,
  locationsWithStock,
  OPERATION_CONFIG,
  OPERATION_KINDS,
  operationTitle,
  predictQuantity,
} from './operation-config';
export type { OperationConfig, OperationDirection, OperationKind } from './operation-config';

export {
  getStockErrorMessage,
  isDefinitelyUnapplied,
  parseInsufficientStock,
} from './stock-errors';
export type { InsufficientStockInfo } from './stock-errors';

export { StockOperationForm } from './stock-operation-form';
export type { StockOperationFormProps } from './stock-operation-form';

export {
  countActiveInventoryFilters,
  countActiveMovementFilters,
  DEFAULT_INVENTORY_SORT,
  EMPTY_INVENTORY_FILTERS,
  EMPTY_MOVEMENT_FILTERS,
  INVENTORY_SORT_LABEL,
  INVENTORY_SORTS,
  LOCATION_LABEL,
  LOCATION_OPTIONS,
  STOCK_STATE_LABEL,
  STOCK_STATES,
} from './types';
export type {
  Inventory,
  InventoryDetail,
  InventoryFilters,
  InventoryLocation,
  InventorySort,
  Movement,
  MovementActor,
  MovementFilters,
  MovementReferenceType,
  MovementType,
  StockMutationResult,
  StockState,
} from './types';

export {
  useIdempotencyKey,
  useInventoryDetail,
  useInventoryList,
  useMovementList,
  useStockAdjust,
  useStockIn,
  useStockOut,
  useStockReturn,
  useStockTransfer,
  useVariantPositions,
} from './use-inventory';
export type {
  IdempotencyKeyHandle,
  InventoryListResult,
  InventoryMutationResult,
  MovementListResult,
} from './use-inventory';
