/**
 * Public surface of the sales feature.
 *
 * Screens import from here; nothing outside this folder reaches into its files
 * directly. `api.ts` is exported for its input types, not so a screen can call
 * it — every read and write goes through the hooks, which own the cache keys and
 * the invalidation.
 */

export {
  cancelSale,
  confirmSale,
  createCustomer,
  createSale,
  deactivateCustomer,
  fetchCustomer,
  fetchCustomerSales,
  fetchCustomers,
  fetchSale,
  fetchSales,
  fulfilSale,
  returnSale,
  setCustomerStatus,
  updateCustomer,
  updateSale,
} from './api';
export type {
  CustomerInput,
  CustomerPageQuery,
  Page,
  SaleInput,
  SaleItemInput,
  SalePageQuery,
  SaleStockEventInput,
  SaleUpdateInput,
} from './api';

export { CustomerCard } from './customer-card';
export type { CustomerCardProps } from './customer-card';

export { CustomerForm } from './customer-form';
export type { CustomerFormProps } from './customer-form';

export { CustomerPicker } from './customer-picker';
export type { CustomerPickerProps } from './customer-picker';

export { SaleCard } from './sale-card';
export type { SaleCardProps } from './sale-card';

export { SaleForm } from './sale-form';
export type { SaleFormOutput, SaleFormProps } from './sale-form';

export { SaleItemsTable } from './sale-items-table';
export type { SaleItemsTableProps } from './sale-items-table';

export { SaleRateSheet } from './sale-rate-sheet';
export type { RateScope, SaleRateSheetProps } from './sale-rate-sheet';

export { SaleStockForm } from './sale-stock-form';
export type { SaleStockFormProps, SaleStockMode } from './sale-stock-form';

export {
  canCancel,
  canConfirm,
  canEdit,
  canFulfil,
  canReturn,
  customerLabel,
  formatDate,
  formatDateTime,
  isTerminal,
  SALE_STATUS_ICON,
  SALE_STATUS_LABEL,
  SALE_STATUS_TONE,
  SALE_STATUSES,
  variantLabel,
  variantSubLabel,
} from './sale-status';

export { SaleVariantPicker } from './sale-variant-picker';
export type { PickedSaleVariant, SaleVariantPickerProps } from './sale-variant-picker';

export {
  canRetryWithSameKey,
  getSalesErrorMessage,
  isDefinitelyUnapplied,
} from './sales-errors';

export {
  customerFormSchema,
  saleEventNotesSchema,
  saleLineFormSchema,
  saleNotesSchema,
} from './schemas';
export type { CustomerFormValues, SaleLineFormValues } from './schemas';

export {
  countActiveSaleFilters,
  CUSTOMER_SORTS,
  EMPTY_CUSTOMER_FILTERS,
  EMPTY_SALE_FILTERS,
  SALE_SORT_LABEL,
  SALE_SORTS,
} from './types';
export type {
  Customer,
  CustomerFilters,
  CustomerRef,
  CustomerSort,
  SaleDetail,
  SaleFilters,
  SaleItem,
  SaleListItem,
  SaleSort,
  SaleStatus,
  SaleStockEvent,
  SaleStockResult,
  SaleVariant,
} from './types';

export {
  useCancelSale,
  useConfirmSale,
  useCreateSale,
  useCustomer,
  useCustomerList,
  useCustomerSales,
  useFulfilSale,
  useReturnSale,
  useSale,
  useSaleList,
  useSaveCustomer,
  useSetCustomerStatus,
  useUpdateSale,
} from './use-sales';
export type {
  CustomerListResult,
  CustomerMutationInput,
  CustomerSalesResult,
  CustomerStatusInput,
  SaleListResult,
  SalesMutation,
  SaleStockMutationInput,
  UpdateSaleInput,
} from './use-sales';
