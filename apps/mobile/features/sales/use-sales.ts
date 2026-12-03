/**
 * React bindings for customers and sales.
 *
 * ALL of it is React Query state. None goes into Zustand — a sale duplicated
 * into a global store is a document that disagrees with the server the moment
 * somebody else fulfils it, and fulfilment is exactly the kind of change that
 * happens while you are looking at the screen.
 *
 * Every hook is keyed by the active company, so a switch reads a different cache
 * entry rather than briefly showing the previous tenant's sales.
 */

import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useMemo } from 'react';

import { invalidateReportsAfter } from '@/features/reports';
import { inventoryKeys, salesKeys } from '@/lib/query';
import { useActiveCompanyId } from '@/store/company-store';

import {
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
  type CustomerInput,
  type Page,
  type SaleInput,
  type SaleStockEventInput,
  type SaleUpdateInput,
} from './api';
import { getSalesErrorMessage } from './sales-errors';
import type {
  Customer,
  CustomerFilters,
  SaleDetail,
  SaleFilters,
  SaleListItem,
  SaleStockResult,
} from './types';

const SALE_PAGE_SIZE = 20;
const CUSTOMER_PAGE_SIZE = 30;
const CUSTOMER_SALES_PAGE_SIZE = 20;

export type SalesMutation<TVariables, TData> = UseMutationResult<TData, Error, TVariables> & {
  readonly errorMessage: string | null;
};

function withErrorMessage<TVariables, TData>(
  mutation: UseMutationResult<TData, Error, TVariables>,
): SalesMutation<TVariables, TData> {
  return {
    ...mutation,
    errorMessage: mutation.error === null ? null : getSalesErrorMessage(mutation.error),
  };
}

/* -------------------------------------------------------------------------- */
/* Customers                                                                  */
/* -------------------------------------------------------------------------- */

export interface CustomerListResult {
  customers: Customer[];
  total: number;
  query: UseInfiniteQueryResult<unknown, Error>;
}

export function useCustomerList(filters: CustomerFilters): CustomerListResult {
  const companyId = useActiveCompanyId();

  const query = useInfiniteQuery({
    queryKey: salesKeys.customerList(companyId ?? 'none', filters),
    queryFn: ({ pageParam, signal }) =>
      fetchCustomers({ ...filters, page: pageParam, limit: CUSTOMER_PAGE_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage: Page<Customer>) =>
      lastPage.meta.hasMore ? lastPage.meta.page + 1 : undefined,
    enabled: companyId !== null,
  });

  const customers = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );

  return {
    customers,
    total: query.data?.pages[0]?.meta.total ?? 0,
    query: query as UseInfiniteQueryResult<unknown, Error>,
  };
}

export function useCustomer(customerId: string | undefined): UseQueryResult<Customer, Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: salesKeys.customerDetail(companyId ?? 'none', customerId ?? 'none'),
    queryFn: ({ signal }) => fetchCustomer(customerId ?? '', { signal }),
    enabled: companyId !== null && customerId !== undefined && customerId !== '',
  });
}

export interface CustomerSalesResult {
  sales: SaleListItem[];
  total: number;
  query: UseInfiniteQueryResult<unknown, Error>;
}

/** One customer's purchase history, paginated — some have hundreds. */
export function useCustomerSales(customerId: string | undefined): CustomerSalesResult {
  const companyId = useActiveCompanyId();

  const query = useInfiniteQuery({
    queryKey: salesKeys.customerSales(companyId ?? 'none', customerId ?? 'none'),
    queryFn: ({ pageParam, signal }) =>
      fetchCustomerSales(customerId ?? '', pageParam, CUSTOMER_SALES_PAGE_SIZE, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage: Page<SaleListItem>) =>
      lastPage.meta.hasMore ? lastPage.meta.page + 1 : undefined,
    enabled: companyId !== null && customerId !== undefined && customerId !== '',
  });

  const sales = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);

  return {
    sales,
    total: query.data?.pages[0]?.meta.total ?? 0,
    query: query as UseInfiniteQueryResult<unknown, Error>,
  };
}

/**
 * Invalidates the customer subtree, and the sale lists that name them.
 *
 * A sale row renders the customer's name from its OWN payload, so a rename does
 * change what a list row shows — which is why both subtrees go, not just one.
 */
async function invalidateCustomers(client: QueryClient, companyId: string): Promise<void> {
  await Promise.all([
    client.invalidateQueries({ queryKey: salesKeys.customers(companyId) }),
    client.invalidateQueries({ queryKey: salesKeys.orders(companyId) }),
  ]);
}

export interface CustomerMutationInput extends CustomerInput {
  /** Absent for a create. */
  id?: string;
}

export function useSaveCustomer(): SalesMutation<CustomerMutationInput, Customer> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<Customer, Error, CustomerMutationInput>({
      mutationFn: ({ id, ...input }) =>
        id === undefined ? createCustomer(input) : updateCustomer(id, input),
      onSuccess: async (customer) => {
        client.setQueryData(salesKeys.customerDetail(companyId, customer.id), customer);
        await invalidateCustomers(client, companyId);
      },
    }),
  );
}

export interface CustomerStatusInput {
  id: string;
  isActive: boolean;
}

export function useSetCustomerStatus(): SalesMutation<CustomerStatusInput, Customer> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<Customer, Error, CustomerStatusInput>({
      mutationFn: ({ id, isActive }) =>
        isActive ? setCustomerStatus(id, true) : deactivateCustomer(id),
      onSuccess: async (customer) => {
        client.setQueryData(salesKeys.customerDetail(companyId, customer.id), customer);
        await invalidateCustomers(client, companyId);
      },
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Sales                                                                      */
/* -------------------------------------------------------------------------- */

export interface SaleListResult {
  sales: SaleListItem[];
  total: number;
  query: UseInfiniteQueryResult<unknown, Error>;
}

export function useSaleList(filters: SaleFilters): SaleListResult {
  const companyId = useActiveCompanyId();

  const query = useInfiniteQuery({
    queryKey: salesKeys.orderList(companyId ?? 'none', filters),
    queryFn: ({ pageParam, signal }) => fetchSales({ ...filters, page: pageParam, limit: SALE_PAGE_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage: Page<SaleListItem>) =>
      lastPage.meta.hasMore ? lastPage.meta.page + 1 : undefined,
    enabled: companyId !== null,
  });

  const sales = useMemo(() => query.data?.pages.flatMap((page) => page.items) ?? [], [query.data]);

  return {
    sales,
    total: query.data?.pages[0]?.meta.total ?? 0,
    query: query as UseInfiniteQueryResult<unknown, Error>,
  };
}

export function useSale(saleId: string | undefined): UseQueryResult<SaleDetail, Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: salesKeys.orderDetail(companyId ?? 'none', saleId ?? 'none'),
    queryFn: ({ signal }) => fetchSale(saleId ?? '', { signal }),
    enabled: companyId !== null && saleId !== undefined && saleId !== '',
  });
}

/** Sale lists only. Used after a create, which changes no existing detail. */
function invalidateSaleLists(client: QueryClient, companyId: string): Promise<void> {
  return client.invalidateQueries({ queryKey: salesKeys.orderLists(companyId) });
}

/**
 * What any sale write invalidates.
 *
 * The sale's own detail is SET from the response rather than invalidated — we
 * are holding the server's answer, so refetching it would be a round trip to
 * learn what we already know. The lists are invalidated because a row's status,
 * total or customer may have moved.
 *
 * A sale that names a customer also appears in that customer's history, so that
 * one list goes too — but only that customer's, not every customer's.
 */
async function invalidateAfterSaleWrite(
  client: QueryClient,
  companyId: string,
  sale: SaleDetail,
): Promise<void> {
  client.setQueryData(salesKeys.orderDetail(companyId, sale.id), sale);

  await Promise.all([
    invalidateSaleLists(client, companyId),
    ...(sale.customer === null
      ? []
      : [
          client.invalidateQueries({
            queryKey: salesKeys.customerSales(companyId, sale.customer.id),
          }),
        ]),
  ]);
}

export function useCreateSale(): SalesMutation<SaleInput, SaleDetail> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<SaleDetail, Error, SaleInput>({
      mutationFn: createSale,
      onSuccess: async (sale) => {
        await invalidateAfterSaleWrite(client, companyId, sale);
      },
    }),
  );
}

export interface UpdateSaleInput extends SaleUpdateInput {
  id: string;
}

export function useUpdateSale(): SalesMutation<UpdateSaleInput, SaleDetail> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<SaleDetail, Error, UpdateSaleInput>({
      mutationFn: ({ id, ...input }) => updateSale(id, input),
      onSuccess: async (sale) => {
        await invalidateAfterSaleWrite(client, companyId, sale);
      },
    }),
  );
}

/**
 * Confirm and cancel. Both change status, which every list row displays.
 *
 * NEITHER MOVES STOCK — that is the whole point of the split. Confirming a sale
 * commits to it; the goods leave at fulfilment, and not before.
 *
 * NO AUTOMATIC RETRY. Neither carries an idempotency key because neither needs
 * one: both are conditional on the current status server-side, so a second
 * confirm of an already-confirmed sale is refused rather than applied twice.
 */
function useSaleAction(
  action: (id: string) => Promise<SaleDetail>,
): SalesMutation<string, SaleDetail> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<SaleDetail, Error, string>({
      mutationFn: action,
      retry: false,
      onSuccess: async (sale) => {
        await invalidateAfterSaleWrite(client, companyId, sale);
      },
    }),
  );
}

export function useConfirmSale(): SalesMutation<string, SaleDetail> {
  return useSaleAction(confirmSale);
}

export function useCancelSale(): SalesMutation<string, SaleDetail> {
  return useSaleAction(cancelSale);
}

/* -------------------------------------------------------------------------- */
/* Fulfilment and returns                                                     */
/* -------------------------------------------------------------------------- */

/**
 * What a fulfilment or a return invalidates, and nothing more.
 *
 * These are the two operations in this module that reach across module
 * boundaries, because they genuinely change two domains:
 *
 *   the SALE       its status and its stock event, so its detail and every list
 *   the CUSTOMER   their history now shows a fulfilled or returned sale
 *   INVENTORY      the stock actually moved
 *   the LEDGER     a movement now explains that stock
 *
 * It does NOT touch the customer LIST, the catalog, or any other sale.
 * Invalidating everything would be one line shorter and would refetch every
 * screen the user has visited — including the stock of variants this sale never
 * mentioned.
 */
async function invalidateAfterStockEvent(
  client: QueryClient,
  companyId: string,
  result: SaleStockResult,
): Promise<void> {
  const variantIds = new Set(result.inventory.map((position) => position.variantId));

  client.setQueryData(salesKeys.orderDetail(companyId, result.sale.id), result.sale);

  await Promise.all([
    invalidateSaleLists(client, companyId),
    ...(result.sale.customer === null
      ? []
      : [
          client.invalidateQueries({
            queryKey: salesKeys.customerSales(companyId, result.sale.customer.id),
          }),
        ]),
    // Crossing into the inventory feature's keys, deliberately and narrowly.
    client.invalidateQueries({ queryKey: inventoryKeys.lists(companyId) }),
    client.invalidateQueries({ queryKey: inventoryKeys.movements(companyId) }),
    // Only the variants this sale actually touched.
    ...[...variantIds].map((variantId) =>
      client.invalidateQueries({ queryKey: inventoryKeys.positions(companyId, variantId) }),
    ),
    ...result.inventory.map((position) =>
      client.invalidateQueries({ queryKey: inventoryKeys.detail(companyId, position.id) }),
    ),
    /*
     * And the reports this actually moved.
     *
     * A fulfilment or a return changes the sales figures, the stock figures and
     * the activity feed — and NOT the purchase reports, which is why this names
     * an impact rather than clearing the whole reporting subtree. Wholesale
     * invalidation would refetch a dozen aggregations over somebody's mobile
     * data to change six of them.
     */
    invalidateReportsAfter(client, companyId, 'sale'),
  ]);
}

export interface SaleStockMutationInput extends SaleStockEventInput {
  saleId: string;
}

function useStockEvent(
  action: (id: string, input: SaleStockEventInput) => Promise<SaleStockResult>,
): SalesMutation<SaleStockMutationInput, SaleStockResult> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<SaleStockResult, Error, SaleStockMutationInput>({
      mutationFn: ({ saleId, ...input }) => action(saleId, input),
      onSuccess: async (result) => {
        await invalidateAfterStockEvent(client, companyId, result);
      },
      /**
       * NO AUTOMATIC RETRY, even though the idempotency key would make one safe.
       *
       * The key makes a retry harmless, not free: a silent retry behind a
       * spinner leaves the person holding the phone unable to tell a slow
       * network from a refused sale. They retry deliberately, from a screen that
       * says what went wrong — and because the key is held across attempts, that
       * retry is the safe one.
       */
      retry: false,
    }),
  );
}

export function useFulfilSale(): SalesMutation<SaleStockMutationInput, SaleStockResult> {
  return useStockEvent(fulfilSale);
}

export function useReturnSale(): SalesMutation<SaleStockMutationInput, SaleStockResult> {
  return useStockEvent(returnSale);
}
