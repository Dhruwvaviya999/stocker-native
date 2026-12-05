/**
 * Public surface of the purchasing feature.
 *
 * Screens import from here; nothing outside this folder reaches into its files
 * directly. `api.ts` is exported for its input types, not so a screen can call
 * it — every read and write goes through the hooks, which own the cache keys and
 * the invalidation.
 */

export {
  cancelPurchaseOrder,
  createPurchaseOrder,
  createSupplier,
  deactivateSupplier,
  fetchPurchaseOrder,
  fetchPurchaseOrders,
  fetchPurchaseReturns,
  fetchReceipts,
  fetchSupplier,
  fetchSuppliers,
  receivePurchaseOrder,
  returnPurchaseOrder,
  setSupplierStatus,
  submitPurchaseOrder,
  updatePurchaseOrder,
  updateSupplier,
} from './api';
export type {
  Page,
  PurchaseOrderInput,
  PurchaseOrderItemInput,
  PurchaseOrderPageQuery,
  PurchaseReturnInput,
  ReceiveInput,
  ReceiveLineInput,
  SupplierContactInput,
  SupplierInput,
  SupplierPageQuery,
} from './api';

export { PurchaseOrderForm } from './purchase-order-form';
export type {
  PurchaseOrderFormProps,
  PurchaseOrderSeedLine,
} from './purchase-order-form';

export { PurchaseCard, ReceivingProgress } from './purchase-card';

export { OrderItemsTable } from './order-items-table';
export type { OrderItemsMode, OrderItemsTableProps } from './order-items-table';
export type { PurchaseCardProps } from './purchase-card';

export {
  canCancel,
  canEdit,
  canReceive,
  canReturnToSupplier,
  canSubmit,
  formatDate,
  formatDateTime,
  hasArrivals,
  PURCHASE_STATUS_ICON,
  PURCHASE_STATUS_LABEL,
  PURCHASE_STATUS_TONE,
  PURCHASE_STATUSES,
  receivedFraction,
  receivedSummary,
  variantLabel,
  variantSubLabel,
} from './purchase-status';

export {
  getPurchasingErrorMessage,
  isDefinitelyUnapplied,
  parseRemaining,
} from './purchasing-errors';
export type { RemainingInfo } from './purchasing-errors';

export { ReceiveForm } from './receive-form';
export type { ReceiveFormProps } from './receive-form';

export { ReturnForm } from './return-form';
export type { ReturnFormProps } from './return-form';

export {
  purchaseLineFormSchema,
  purchaseOrderFormSchema,
  receiveNotesSchema,
  receiveQuantitySchema,
  supplierContactFormSchema,
  supplierFormSchema,
} from './schemas';
export type {
  PurchaseLineFormValues,
  PurchaseOrderFormValues,
  SupplierFormValues,
} from './schemas';

export { SupplierCard } from './supplier-card';
export type { SupplierCardProps } from './supplier-card';

export { SupplierForm } from './supplier-form';
export type { SupplierFormProps } from './supplier-form';

export { SupplierPicker } from './supplier-picker';
export type { SupplierPickerProps } from './supplier-picker';

export {
  countActivePurchaseFilters,
  EMPTY_PURCHASE_FILTERS,
  EMPTY_SUPPLIER_FILTERS,
  PURCHASE_ORDER_SORT_LABEL,
  PURCHASE_ORDER_SORTS,
  SUPPLIER_SORTS,
} from './types';
export type {
  PurchaseOrderDetail,
  PurchaseOrderFilters,
  PurchaseOrderItem,
  PurchaseOrderListItem,
  PurchaseOrderSort,
  PurchaseOrderStatus,
  PurchaseReceipt,
  PurchaseReceiptLine,
  PurchaseReturn,
  PurchaseReturnLine,
  PurchaseReturnResult,
  PurchaseVariant,
  ReceivingResult,
  Supplier,
  SupplierContact,
  SupplierFilters,
  SupplierRef,
  SupplierSort,
} from './types';

export {
  useCancelPurchaseOrder,
  useCreatePurchaseOrder,
  usePurchaseOrder,
  usePurchaseOrderList,
  useReceipts,
  usePurchaseReturns,
  useReceivePurchaseOrder,
  useReturnPurchaseOrder,
  useSaveSupplier,
  useSetSupplierStatus,
  useSubmitPurchaseOrder,
  useSupplier,
  useSupplierList,
  useUpdatePurchaseOrder,
} from './use-purchasing';
export type {
  PurchaseOrderListResult,
  PurchaseReturnMutationInput,
  PurchasingMutation,
  ReceiveMutationInput,
  SupplierListResult,
  SupplierMutationInput,
  SupplierStatusInput,
  UpdateOrderInput,
} from './use-purchasing';

export { pickedFromCatalog, VariantPicker } from './variant-picker';
export type { PickedVariant, VariantPickerProps } from './variant-picker';
