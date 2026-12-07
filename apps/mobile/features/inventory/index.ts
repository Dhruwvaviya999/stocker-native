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
  fetchLowStock,
  fetchMovements,
  fetchPositionMovements,
  fetchProductPositions,
  fetchVariantPositions,
  recordOpeningStock,
  stockAdjust,
  stockIn,
  stockOut,
  stockReturn,
  stockTransfer,
  updateReorderSettings,
} from './api';
export type {
  InventoryPageQuery,
  LowStockQuery,
  MovementPageQuery,
  OpeningStockInput,
  OpeningStockLine,
  Page,
  ReorderSettingsInput,
  StockAdjustmentInput,
  StockMoveInput,
  StockOperationInput,
  StockTransferInput,
} from './api';

export { createIdempotencyKey, IDEMPOTENCY_KEY_PATTERN } from './idempotency';

export { attentionSummary, InventoryAttentionCard } from './inventory-attention-card';
export type { InventoryAttentionCardProps } from './inventory-attention-card';

export { InventoryCard } from './inventory-card';
export type { InventoryCardProps } from './inventory-card';

export {
  parseReorderField,
  ReorderSettingsCard,
  validateReorderPair,
} from './reorder-settings-card';
export type { ReorderSettingsCardProps } from './reorder-settings-card';

export { groupMovements, isGroupedTransfer, transferQuantity } from './transfer-grouping';
export type { MovementEntry } from './transfer-grouping';

export { TransferRow } from './transfer-row';
export { TransferRecordRow } from './transfer-record-row';
export { TransferBatchForm } from './transfer-batch-form';
export { transferLineLabel } from './transfer-display';

export { totalUnits, VariantStockCard } from './variant-stock-card';
export type { VariantStockCardProps } from './variant-stock-card';
export type { TransferRowProps } from './transfer-row';

export { StockStateBadge, stockStateTone } from './stock-state-badge';
export type { StockStateBadgeProps } from './stock-state-badge';

export { InventoryFilterSheet } from './inventory-filter-sheet';
export type { InventoryFilterSheetProps } from './inventory-filter-sheet';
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

export { MovementEntryRow } from './movement-entry-row';
export type { MovementEntryRowProps } from './movement-entry-row';

export { MOVEMENT_RANGE_LABEL, MOVEMENT_RANGES, rangeStart } from './movement-range';
export type { MovementRange } from './movement-range';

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

export { OpeningStockForm } from './opening-stock-form';
export type { OpeningStockFormProps } from './opening-stock-form';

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
  ATTENTION_STOCK_STATES,
  needsAttention,
  PERSISTED_STOCK_STATE_LABEL,
  persistedStockStateSchema,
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
  PersistedStockState,
  StockMutationResult,
  StockState,
  StockTransfer,
  StockTransferLine,
} from './types';

export {
  countActiveLowStockFilters,
  EMPTY_LOW_STOCK_FILTERS,
  useIdempotencyKey,
  useInventoryDetail,
  useInventoryList,
  useLowStockList,
  useMovementList,
  useOpeningStock,
  usePositionMovements,
  useProductPositions,
  useStockAdjust,
  useStockIn,
  useStockOut,
  useStockReturn,
  useStockTransfer,
  useStockTransferBatch,
  useTransfer,
  useTransferList,
  useUpdateReorderSettings,
  useVariantPositions,
  useVariantsPositions,
} from './use-inventory';
export type {
  IdempotencyKeyHandle,
  InventoryListResult,
  InventoryMutationResult,
  LowStockFilters,
  LowStockListResult,
  MovementListResult,
  ReorderSettingsMutation,
  TransferListResult,
} from './use-inventory';
