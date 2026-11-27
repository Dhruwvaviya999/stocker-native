/**
 * React bindings for suppliers and purchasing.
 *
 * ALL of it is React Query state. None goes into Zustand — a purchase order
 * duplicated into a global store is a document that disagrees with the server
 * the moment somebody else receives against it, and receiving is exactly the
 * kind of change that happens while you are looking at the screen.
 *
 * Every hook is keyed by the active company, so a switch reads a different cache
 * entry rather than briefly showing the previous tenant's orders.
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
import { inventoryKeys, purchasingKeys } from '@/lib/query';
import { useActiveCompanyId } from '@/store/company-store';

import {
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
  type Page,
  type PurchaseOrderInput,
  type PurchaseReturnInput,
  type ReceiveInput,
  type SupplierInput,
} from './api';
import { getPurchasingErrorMessage } from './purchasing-errors';
import type {
  PurchaseOrderDetail,
  PurchaseOrderFilters,
  PurchaseOrderListItem,
  PurchaseReceipt,
  PurchaseReturn,
  PurchaseReturnResult,
  ReceivingResult,
  Supplier,
  SupplierFilters,
} from './types';

const ORDER_PAGE_SIZE = 20;
const SUPPLIER_PAGE_SIZE = 30;
const RECEIPT_PAGE_SIZE = 20;

export type PurchasingMutation<TVariables, TData> = UseMutationResult<
  TData,
  Error,
  TVariables
> & {
  readonly errorMessage: string | null;
};

function withErrorMessage<TVariables, TData>(
  mutation: UseMutationResult<TData, Error, TVariables>,
): PurchasingMutation<TVariables, TData> {
  return {
    ...mutation,
    errorMessage: mutation.error === null ? null : getPurchasingErrorMessage(mutation.error),
  };
}

/* -------------------------------------------------------------------------- */
/* Suppliers                                                                  */
/* -------------------------------------------------------------------------- */

export interface SupplierListResult {
  suppliers: Supplier[];
  total: number;
  query: UseInfiniteQueryResult<unknown, Error>;
}

export function useSupplierList(filters: SupplierFilters): SupplierListResult {
  const companyId = useActiveCompanyId();

  const query = useInfiniteQuery({
    queryKey: purchasingKeys.supplierList(companyId ?? 'none', filters),
    queryFn: ({ pageParam, signal }) =>
      fetchSuppliers({ ...filters, page: pageParam, limit: SUPPLIER_PAGE_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage: Page<Supplier>) =>
      lastPage.meta.hasMore ? lastPage.meta.page + 1 : undefined,
    enabled: companyId !== null,
  });

  const suppliers = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );

  return {
    suppliers,
    total: query.data?.pages[0]?.meta.total ?? 0,
    query: query as UseInfiniteQueryResult<unknown, Error>,
  };
}

export function useSupplier(supplierId: string | undefined): UseQueryResult<Supplier, Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: purchasingKeys.supplierDetail(companyId ?? 'none', supplierId ?? 'none'),
    queryFn: ({ signal }) => fetchSupplier(supplierId ?? '', { signal }),
    enabled: companyId !== null && supplierId !== undefined && supplierId !== '',
  });
}

/**
 * Invalidates the supplier subtree only.
 *
 * A supplier change does not touch purchase orders' own data — an order stores a
 * supplier ID, and the name it renders comes from the order's own payload, so a
 * rename does change what a list row shows. Both are invalidated for a rename;
 * see `useSaveSupplier`.
 */
function invalidateSuppliers(client: QueryClient, companyId: string): Promise<void> {
  return client.invalidateQueries({ queryKey: purchasingKeys.suppliers(companyId) });
}

export interface SupplierMutationInput extends SupplierInput {
  /** Absent for a create. */
  id?: string;
}

export function useSaveSupplier(): PurchasingMutation<SupplierMutationInput, Supplier> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<Supplier, Error, SupplierMutationInput>({
      mutationFn: ({ id, ...input }) =>
        id === undefined ? createSupplier(input) : updateSupplier(id, input),
      onSuccess: async (supplier) => {
        client.setQueryData(purchasingKeys.supplierDetail(companyId, supplier.id), supplier);
        await Promise.all([
          invalidateSuppliers(client, companyId),
          // A renamed supplier is embedded in every order row that names it.
          client.invalidateQueries({ queryKey: purchasingKeys.orders(companyId) }),
        ]);
      },
    }),
  );
}

export interface SupplierStatusInput {
  id: string;
  isActive: boolean;
}

export function useSetSupplierStatus(): PurchasingMutation<SupplierStatusInput, Supplier> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<Supplier, Error, SupplierStatusInput>({
      mutationFn: ({ id, isActive }) =>
        isActive ? setSupplierStatus(id, true) : deactivateSupplier(id),
      onSuccess: async (supplier) => {
        client.setQueryData(purchasingKeys.supplierDetail(companyId, supplier.id), supplier);
        await Promise.all([
          invalidateSuppliers(client, companyId),
          client.invalidateQueries({ queryKey: purchasingKeys.orders(companyId) }),
        ]);
      },
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Purchase orders                                                            */
/* -------------------------------------------------------------------------- */

export interface PurchaseOrderListResult {
  orders: PurchaseOrderListItem[];
  total: number;
  query: UseInfiniteQueryResult<unknown, Error>;
}

export function usePurchaseOrderList(filters: PurchaseOrderFilters): PurchaseOrderListResult {
  const companyId = useActiveCompanyId();

  const query = useInfiniteQuery({
    queryKey: purchasingKeys.orderList(companyId ?? 'none', filters),
    queryFn: ({ pageParam, signal }) =>
      fetchPurchaseOrders({ ...filters, page: pageParam, limit: ORDER_PAGE_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage: Page<PurchaseOrderListItem>) =>
      lastPage.meta.hasMore ? lastPage.meta.page + 1 : undefined,
    enabled: companyId !== null,
  });

  const orders = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );

  return {
    orders,
    total: query.data?.pages[0]?.meta.total ?? 0,
    query: query as UseInfiniteQueryResult<unknown, Error>,
  };
}

export function usePurchaseOrder(
  orderId: string | undefined,
): UseQueryResult<PurchaseOrderDetail, Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: purchasingKeys.orderDetail(companyId ?? 'none', orderId ?? 'none'),
    queryFn: ({ signal }) => fetchPurchaseOrder(orderId ?? '', { signal }),
    enabled: companyId !== null && orderId !== undefined && orderId !== '',
  });
}

export function useReceipts(
  orderId: string | undefined,
): UseQueryResult<Page<PurchaseReceipt>, Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: purchasingKeys.receipts(companyId ?? 'none', orderId ?? 'none'),
    queryFn: ({ signal }) => fetchReceipts(orderId ?? '', 1, RECEIPT_PAGE_SIZE, { signal }),
    enabled: companyId !== null && orderId !== undefined && orderId !== '',
  });
}

/**
 * Returns history for an order. The server requires `purchase:history` (like
 * receipts), so the caller passes whether it holds it and nothing is fetched —
 * and no 403 is provoked — when it does not.
 */
export function usePurchaseReturns(
  orderId: string | undefined,
  enabled = true,
): UseQueryResult<Page<PurchaseReturn>, Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: purchasingKeys.returns(companyId ?? 'none', orderId ?? 'none'),
    queryFn: ({ signal }) => fetchPurchaseReturns(orderId ?? '', 1, RECEIPT_PAGE_SIZE, { signal }),
    enabled: enabled && companyId !== null && orderId !== undefined && orderId !== '',
  });
}

/** Order lists only. Used after a create, which changes no existing detail. */
function invalidateOrderLists(client: QueryClient, companyId: string): Promise<void> {
  return client.invalidateQueries({ queryKey: purchasingKeys.orderLists(companyId) });
}

export function useCreatePurchaseOrder(): PurchasingMutation<
  PurchaseOrderInput,
  PurchaseOrderDetail
> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<PurchaseOrderDetail, Error, PurchaseOrderInput>({
      mutationFn: createPurchaseOrder,
      onSuccess: async (order) => {
        // Seeded from the response, so opening the order it just created renders
        // instantly instead of refetching what we already hold.
        client.setQueryData(purchasingKeys.orderDetail(companyId, order.id), order);
        await invalidateOrderLists(client, companyId);
      },
    }),
  );
}

export interface UpdateOrderInput extends Partial<PurchaseOrderInput> {
  id: string;
}

export function useUpdatePurchaseOrder(): PurchasingMutation<
  UpdateOrderInput,
  PurchaseOrderDetail
> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<PurchaseOrderDetail, Error, UpdateOrderInput>({
      mutationFn: ({ id, ...input }) => updatePurchaseOrder(id, input),
      onSuccess: async (order) => {
        client.setQueryData(purchasingKeys.orderDetail(companyId, order.id), order);
        await invalidateOrderLists(client, companyId);
      },
    }),
  );
}

/**
 * Submit and cancel. Both change status, which every list row displays.
 *
 * NO AUTOMATIC RETRY. Neither carries an idempotency key — they are not
 * idempotent, and a silent retry of a submit could place an order twice with the
 * supplier. Both are conditional server-side, so a retry after a genuine failure
 * either succeeds or reports the state honestly.
 */
function useOrderAction(
  action: (id: string) => Promise<PurchaseOrderDetail>,
): PurchasingMutation<string, PurchaseOrderDetail> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<PurchaseOrderDetail, Error, string>({
      mutationFn: action,
      retry: false,
      onSuccess: async (order) => {
        client.setQueryData(purchasingKeys.orderDetail(companyId, order.id), order);
        await invalidateOrderLists(client, companyId);
      },
    }),
  );
}

export function useSubmitPurchaseOrder(): PurchasingMutation<string, PurchaseOrderDetail> {
  return useOrderAction(submitPurchaseOrder);
}

export function useCancelPurchaseOrder(): PurchasingMutation<string, PurchaseOrderDetail> {
  return useOrderAction(cancelPurchaseOrder);
}

/* -------------------------------------------------------------------------- */
/* Receiving                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * What a receive invalidates, and nothing more.
 *
 * Receiving is the one operation that reaches across module boundaries, because
 * it genuinely changes two domains:
 *
 *   the ORDER      received counts and status, so its detail and every list
 *   its RECEIPTS   a new delivery belongs at the top of the history
 *   INVENTORY      the stock actually moved
 *   the LEDGER     a movement now explains that stock
 *
 * It does NOT touch suppliers, the catalog, or any other order. Invalidating
 * everything would be one line shorter and would refetch every screen the user
 * has visited — including the stock of variants this delivery never mentioned.
 */
async function invalidateAfterReceive(
  client: QueryClient,
  companyId: string,
  result: ReceivingResult,
): Promise<void> {
  const variantIds = new Set(result.inventory.map((position) => position.variantId));

  await Promise.all([
    client.invalidateQueries({ queryKey: purchasingKeys.orderDetail(companyId, result.order.id) }),
    client.invalidateQueries({ queryKey: purchasingKeys.orderLists(companyId) }),
    client.invalidateQueries({ queryKey: purchasingKeys.receipts(companyId, result.order.id) }),
    // Crossing into the inventory feature's keys, deliberately and narrowly.
    client.invalidateQueries({ queryKey: inventoryKeys.lists(companyId) }),
    client.invalidateQueries({ queryKey: inventoryKeys.movements(companyId) }),
    // Only the variants this delivery actually touched.
    ...[...variantIds].map((variantId) =>
      client.invalidateQueries({ queryKey: inventoryKeys.positions(companyId, variantId) }),
    ),
    ...result.inventory.map((position) =>
      client.invalidateQueries({ queryKey: inventoryKeys.detail(companyId, position.id) }),
    ),
    /*
     * And the reports a delivery moves: purchases, stock and the activity feed.
     * NOT the sales reports — nothing about selling changed.
     */
    invalidateReportsAfter(client, companyId, 'purchase'),
  ]);
}

export interface ReceiveMutationInput extends ReceiveInput {
  orderId: string;
}

export function useReceivePurchaseOrder(): PurchasingMutation<
  ReceiveMutationInput,
  ReceivingResult
> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<ReceivingResult, Error, ReceiveMutationInput>({
      mutationFn: ({ orderId, ...input }) => receivePurchaseOrder(orderId, input),
      onSuccess: async (result) => {
        client.setQueryData(purchasingKeys.orderDetail(companyId, result.order.id), result.order);
        await invalidateAfterReceive(client, companyId, result);
      },
      /**
       * NO AUTOMATIC RETRY, even though the idempotency key would make one safe.
       *
       * The key makes a retry harmless, not free: a silent retry behind a
       * spinner leaves the person holding the phone unable to tell a slow
       * network from a refused delivery. They retry deliberately, from a screen
       * that says what went wrong — and because the key is held across attempts,
       * that retry is the safe one.
       */
      retry: false,
    }),
  );
}

/**
 * What a return to the supplier invalidates: the order (returned counts), its
 * returns history, the stock that left, the ledger, and the purchase reports.
 * Same reach as a receive, for the same reasons.
 */
async function invalidateAfterReturn(
  client: QueryClient,
  companyId: string,
  result: PurchaseReturnResult,
): Promise<void> {
  const variantIds = new Set(result.inventory.map((position) => position.variantId));

  await Promise.all([
    client.invalidateQueries({ queryKey: purchasingKeys.orderDetail(companyId, result.order.id) }),
    client.invalidateQueries({ queryKey: purchasingKeys.orderLists(companyId) }),
    client.invalidateQueries({ queryKey: purchasingKeys.returns(companyId, result.order.id) }),
    client.invalidateQueries({ queryKey: inventoryKeys.lists(companyId) }),
    client.invalidateQueries({ queryKey: inventoryKeys.movements(companyId) }),
    ...[...variantIds].map((variantId) =>
      client.invalidateQueries({ queryKey: inventoryKeys.positions(companyId, variantId) }),
    ),
    ...result.inventory.map((position) =>
      client.invalidateQueries({ queryKey: inventoryKeys.detail(companyId, position.id) }),
    ),
    invalidateReportsAfter(client, companyId, 'purchase'),
  ]);
}

export interface PurchaseReturnMutationInput extends PurchaseReturnInput {
  orderId: string;
}

export function useReturnPurchaseOrder(): PurchasingMutation<
  PurchaseReturnMutationInput,
  PurchaseReturnResult
> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<PurchaseReturnResult, Error, PurchaseReturnMutationInput>({
      mutationFn: ({ orderId, ...input }) => returnPurchaseOrder(orderId, input),
      onSuccess: async (result) => {
        client.setQueryData(purchasingKeys.orderDetail(companyId, result.order.id), result.order);
        await invalidateAfterReturn(client, companyId, result);
      },
      // No automatic retry — same reasoning as receiving. The held idempotency
      // key makes the person's deliberate retry the safe one.
      retry: false,
    }),
  );
}
