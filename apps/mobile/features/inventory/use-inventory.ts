/**
 * React bindings for the inventory engine.
 *
 * ALL inventory data is React Query state. None of it goes into Zustand — a
 * stock level duplicated into a global store is a number that disagrees with
 * the server the moment somebody else moves stock, and this is the one kind of
 * data where a stale copy leads to a wrong physical action.
 *
 * Every hook is keyed by the active company, so a switch reads a different
 * cache entry rather than briefly showing the previous tenant's stock.
 */

import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseInfiniteQueryResult,
  type UseMutationResult,
  type UseQueryResult,
} from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';

import { invalidateReportsAfter } from '@/features/reports/use-reports';
import { getUserMessage, normalizeError } from '@/lib/api';
import { inventoryKeys, notificationKeys } from '@/lib/query';
import { useActiveCompanyId } from '@/store/company-store';

import {
  fetchInventory,
  fetchInventoryDetail,
  fetchLowStock,
  fetchMovements,
  fetchPositionMovements,
  fetchProductPositions,
  fetchTransfer,
  fetchTransfers,
  fetchVariantPositions,
  recordOpeningStock,
  stockAdjust,
  stockIn,
  stockOut,
  stockReturn,
  stockTransfer,
  stockTransferBatch,
  updateReorderSettings,
  type LowStockQuery,
  type OpeningStockInput,
  type Page,
  type ReorderSettingsInput,
  type StockAdjustmentInput,
  type StockMoveInput,
  type StockTransferBatchInput,
  type StockTransferInput,
} from './api';
import { createIdempotencyKey } from './idempotency';
import type {
  Inventory,
  InventoryDetail,
  InventoryFilters,
  InventoryLocation,
  Movement,
  MovementFilters,
  PersistedStockState,
  StockMutationResult,
  StockTransfer,
} from './types';

/** One screenful. Twenty rows fills a phone twice over without over-fetching. */
const INVENTORY_PAGE_SIZE = 20;
const MOVEMENT_PAGE_SIZE = 25;

function toErrorMessage(error: Error | null): string | null {
  return error === null ? null : getUserMessage(normalizeError(error));
}

export type InventoryMutationResult<TVariables> = UseMutationResult<
  StockMutationResult,
  Error,
  TVariables
> & {
  readonly errorMessage: string | null;
};

function withErrorMessage<TVariables>(
  mutation: UseMutationResult<StockMutationResult, Error, TVariables>,
): InventoryMutationResult<TVariables> {
  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

/**
 * What every stock operation invalidates, and nothing more.
 *
 * A movement changes:
 *   - the LISTS, because a quantity moved and the list may be sorted or
 *     filtered on it
 *   - THIS variant's positions, because that is what the operation touched
 *   - the affected position DETAILS, because each shows a quantity and a
 *     recent-movement feed
 *   - the movement FEED, because a new entry belongs at the top of it
 *
 * It does NOT change the catalog, the other variants' positions, or any other
 * company's anything. Invalidating `inventoryKeys.all` would be one line
 * shorter and would refetch every screen the user has visited — including the
 * positions of variants nothing happened to.
 */
async function invalidateAfterMutation(
  client: QueryClient,
  companyId: string,
  result: StockMutationResult,
  variantId: string,
): Promise<void> {
  const affected = new Set<string>([variantId]);
  for (const movement of result.movements) {
    if (movement.product !== null) affected.add(movement.product.variantId);
  }

  await Promise.all([
    client.invalidateQueries({ queryKey: inventoryKeys.lists(companyId) }),
    client.invalidateQueries({ queryKey: inventoryKeys.movements(companyId) }),
    ...[...affected].map((id) =>
      client.invalidateQueries({ queryKey: inventoryKeys.positions(companyId, id) }),
    ),
    // Only the positions this operation actually returned — a transfer touches
    // two, every other operation exactly one.
    ...result.inventory.map((position) =>
      client.invalidateQueries({ queryKey: inventoryKeys.detail(companyId, position.id) }),
    ),
    /*
     * And the reports a manual stock operation moves: the stock figures, the
     * movement summary and the activity feed.
     *
     * NOT the sales or purchase reports. No money changed hands — an adjustment
     * corrects a count and a transfer moves stock across the yard, and neither
     * is a commercial event.
     */
    invalidateReportsAfter(client, companyId, 'stock'),
  ]);
}

/* -------------------------------------------------------------------------- */
/* Idempotency                                                                */
/* -------------------------------------------------------------------------- */

export interface IdempotencyKeyHandle {
  /** Stable across every render and every retry of the same user intent. */
  readonly current: string;
  /** Call ONLY after a committed operation, to start a genuinely new one. */
  readonly renew: () => void;
}

/**
 * One idempotency key per user intent, held across retries.
 *
 * THIS IS THE WHOLE MECHANISM. A key minted inside the mutation function would
 * be different on every attempt, so the retry after a timeout would book the
 * stock a second time — precisely what idempotency exists to prevent. Holding it
 * in state means the first attempt and the fifth carry the same key, and the
 * server replays instead of repeating. State rather than a ref because the key is
 * read during render: renewing it re-renders, so the next attempt carries the
 * new key.
 *
 * `renew` is deliberately manual. Rotating automatically on success would be
 * wrong for a screen that stays open: the user's next tap is a NEW intent only
 * if they meant it to be, and the form is the only thing that knows.
 */
export function useIdempotencyKey(operation: string): IdempotencyKeyHandle {
  const [key, setKey] = useState(() => createIdempotencyKey(operation));

  const renew = useCallback(() => {
    setKey(createIdempotencyKey(operation));
  }, [operation]);

  return { current: key, renew };
}

/* -------------------------------------------------------------------------- */
/* Reads                                                                      */
/* -------------------------------------------------------------------------- */

export interface InventoryListResult {
  positions: Inventory[];
  total: number;
  query: UseInfiniteQueryResult<unknown, Error>;
}

/**
 * The inventory list, paginated server-side and appended as the user scrolls.
 *
 * The filter object is part of the query key, so changing a filter starts a new
 * cached list rather than refetching the old one, and going back to a previous
 * filter is instant.
 */
export function useInventoryList(filters: InventoryFilters): InventoryListResult {
  const companyId = useActiveCompanyId();

  const query = useInfiniteQuery({
    queryKey: inventoryKeys.list(companyId ?? 'none', filters),
    queryFn: ({ pageParam, signal }) =>
      fetchInventory({ ...filters, page: pageParam, limit: INVENTORY_PAGE_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage: Page<Inventory>) =>
      lastPage.meta.hasMore ? lastPage.meta.page + 1 : undefined,
    enabled: companyId !== null,
  });

  // Flattened once per data change rather than on every render — a few hundred
  // rows re-concatenated on each keystroke is wasted work and a new array
  // identity that would re-render the whole list.
  const positions = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );

  return {
    positions,
    total: query.data?.pages[0]?.meta.total ?? 0,
    query: query as UseInfiniteQueryResult<unknown, Error>,
  };
}

export interface MovementListResult {
  movements: Movement[];
  total: number;
  query: UseInfiniteQueryResult<unknown, Error>;
}

export function useMovementList(filters: MovementFilters): MovementListResult {
  const companyId = useActiveCompanyId();

  const query = useInfiniteQuery({
    queryKey: inventoryKeys.movementList(companyId ?? 'none', filters),
    queryFn: ({ pageParam, signal }) =>
      fetchMovements({ ...filters, page: pageParam, limit: MOVEMENT_PAGE_SIZE }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage: Page<Movement>) =>
      lastPage.meta.hasMore ? lastPage.meta.page + 1 : undefined,
    enabled: companyId !== null,
  });

  const movements = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );

  return {
    movements,
    total: query.data?.pages[0]?.meta.total ?? 0,
    query: query as UseInfiniteQueryResult<unknown, Error>,
  };
}

export interface TransferListResult {
  transfers: StockTransfer[];
  total: number;
  query: UseInfiniteQueryResult<unknown, Error>;
}

/** Transfer records, newest first; optionally one variant's. */
export function useTransferList(variantId: string | null): TransferListResult {
  const companyId = useActiveCompanyId();

  const query = useInfiniteQuery({
    queryKey: inventoryKeys.transfers(companyId ?? 'none', { variantId }),
    queryFn: ({ pageParam, signal }) =>
      fetchTransfers({ page: pageParam, limit: MOVEMENT_PAGE_SIZE, variantId }, { signal }),
    initialPageParam: 1,
    getNextPageParam: (lastPage: Page<StockTransfer>) =>
      lastPage.meta.hasMore ? lastPage.meta.page + 1 : undefined,
    enabled: companyId !== null,
  });

  const transfers = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );

  return {
    transfers,
    total: query.data?.pages[0]?.meta.total ?? 0,
    query: query as UseInfiniteQueryResult<unknown, Error>,
  };
}

/** One transfer record, with every line. */
export function useTransfer(transferId: string | undefined): UseQueryResult<StockTransfer, Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: inventoryKeys.transfer(companyId ?? 'none', transferId ?? 'none'),
    queryFn: ({ signal }) => fetchTransfer(transferId ?? '', { signal }),
    enabled: companyId !== null && transferId !== undefined && transferId !== '',
  });
}

export function useInventoryDetail(
  inventoryId: string | undefined,
): UseQueryResult<InventoryDetail, Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: inventoryKeys.detail(companyId ?? 'none', inventoryId ?? 'none'),
    queryFn: ({ signal }) => fetchInventoryDetail(inventoryId ?? '', { signal }),
    enabled: companyId !== null && inventoryId !== undefined && inventoryId !== '',
  });
}

/**
 * Every location a variant is held at.
 *
 * `staleTime: 0` and a refetch on mount, deliberately. This is what an operation
 * form shows as "available", and a cached availability figure is how somebody
 * confidently ships stock that is no longer there. The server is the authority
 * on this number, and it is cheap to ask.
 */
export function useVariantPositions(
  variantId: string | undefined,
): UseQueryResult<Inventory[], Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: inventoryKeys.positions(companyId ?? 'none', variantId ?? 'none'),
    queryFn: ({ signal }) => fetchVariantPositions(variantId ?? '', { signal }),
    enabled: companyId !== null && variantId !== undefined && variantId !== '',
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

/**
 * `useVariantPositions` for several variants at once, one result per id in the
 * order given. The same cache entries and the same freshness, so a screen
 * listing a sale's lines and one showing a single item never disagree.
 */
export function useVariantsPositions(
  variantIds: readonly string[],
): UseQueryResult<Inventory[], Error>[] {
  const companyId = useActiveCompanyId();

  return useQueries({
    queries: variantIds.map((variantId) => ({
      queryKey: inventoryKeys.positions(companyId ?? 'none', variantId),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        fetchVariantPositions(variantId, { signal }),
      enabled: companyId !== null && variantId !== '',
      staleTime: 0,
      refetchOnMount: 'always' as const,
    })),
  });
}

/**
 * Every position one product has, at any location.
 *
 * KEYED UNDER `inventoryKeys.lists`, so every stock operation's invalidation
 * refreshes it: the opening-stock screen must stop offering a position the
 * moment one is created, by this screen or by anybody else.
 */
export function useProductPositions(
  productId: string | undefined,
): UseQueryResult<Inventory[], Error> {
  const companyId = useActiveCompanyId();

  return useQuery({
    queryKey: inventoryKeys.list(companyId ?? 'none', { productPositions: productId ?? 'none' }),
    queryFn: ({ signal }) => fetchProductPositions(productId ?? '', { signal }),
    enabled: companyId !== null && productId !== undefined && productId !== '',
    staleTime: 0,
    refetchOnMount: 'always',
  });
}

/**
 * One position's own history, paginated (Phase 13).
 *
 * A SEPARATE HOOK from `useMovementList` rather than a parameter on it, because
 * the two answer different questions and must not share a cache entry: this one
 * is "what happened to this shelf", and its entries chain from zero to the
 * quantity shown above them.
 */
export function usePositionMovements(
  inventoryId: string | undefined,
  filters: MovementFilters,
): MovementListResult {
  const companyId = useActiveCompanyId();

  const query = useInfiniteQuery({
    queryKey: inventoryKeys.positionMovements(companyId ?? 'none', inventoryId ?? 'none', filters),
    queryFn: ({ pageParam, signal }) =>
      fetchPositionMovements(
        inventoryId ?? '',
        { ...filters, page: pageParam, limit: MOVEMENT_PAGE_SIZE },
        { signal },
      ),
    initialPageParam: 1,
    getNextPageParam: (lastPage: Page<Movement>) =>
      lastPage.meta.hasMore ? lastPage.meta.page + 1 : undefined,
    enabled: companyId !== null && inventoryId !== undefined && inventoryId !== '',
  });

  const movements = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );

  return {
    movements,
    total: query.data?.pages[0]?.meta.total ?? 0,
    query: query as UseInfiniteQueryResult<unknown, Error>,
  };
}

/* -------------------------------------------------------------------------- */
/* Low stock (Phase 12)                                                       */
/* -------------------------------------------------------------------------- */

export interface LowStockFilters {
  /** `null` means both attention states, which is the screen's default. */
  state: PersistedStockState | null;
  location: InventoryLocation | null;
  search: string;
}

export const EMPTY_LOW_STOCK_FILTERS: LowStockFilters = {
  state: null,
  location: null,
  search: '',
};

export function countActiveLowStockFilters(filters: LowStockFilters): number {
  return [filters.state, filters.location].filter((value) => value !== null).length;
}

export interface LowStockListResult {
  positions: Inventory[];
  total: number;
  query: UseInfiniteQueryResult<unknown, Error>;
}

/**
 * Positions needing attention.
 *
 * KEYED UNDER `inventoryKeys.lists`, which is what every stock operation
 * already invalidates. A stock-out that empties a shelf refreshes this screen
 * without anybody having to remember it exists — and forgetting would leave the
 * low-stock list showing a shelf as healthy right after the movement that
 * emptied it.
 */
export function useLowStockList(filters: LowStockFilters): LowStockListResult {
  const companyId = useActiveCompanyId();

  const query = useInfiniteQuery({
    queryKey: inventoryKeys.lowStock(companyId ?? 'none', filters),
    queryFn: ({ pageParam, signal }) =>
      fetchLowStock(
        { ...filters, page: pageParam, limit: INVENTORY_PAGE_SIZE } satisfies LowStockQuery,
        { signal },
      ),
    initialPageParam: 1,
    getNextPageParam: (lastPage: Page<Inventory>) =>
      lastPage.meta.hasMore ? lastPage.meta.page + 1 : undefined,
    enabled: companyId !== null,
  });

  const positions = useMemo(
    () => query.data?.pages.flatMap((page) => page.items) ?? [],
    [query.data],
  );

  return {
    positions,
    total: query.data?.pages[0]?.meta.total ?? 0,
    query: query as UseInfiniteQueryResult<unknown, Error>,
  };
}

export type ReorderSettingsMutation = UseMutationResult<
  InventoryDetail,
  Error,
  ReorderSettingsInput
> & {
  readonly errorMessage: string | null;
};

/**
 * Sets the reorder policy on one position.
 *
 * NOT a stock operation: no idempotency key, no movement, nothing to replay.
 * It still invalidates the lists, because changing a threshold can change a
 * position's state without a unit moving — raise the point above the current
 * quantity and the position is low the moment the response arrives.
 *
 * It also invalidates the NOTIFICATION list and count, because that same policy
 * change can raise an alert. Not invalidating them would leave a badge showing
 * a stale zero next to a screen that has just said "Low stock".
 */
export function useUpdateReorderSettings(inventoryId: string): ReorderSettingsMutation {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  const mutation = useMutation<InventoryDetail, Error, ReorderSettingsInput>({
    mutationFn: (input) => updateReorderSettings(inventoryId, input),
    onSuccess: async (detail) => {
      // The response IS the new detail, so it goes straight into the cache —
      // the screen the person is looking at updates without a second round trip.
      client.setQueryData(inventoryKeys.detail(companyId, inventoryId), detail);

      await Promise.all([
        client.invalidateQueries({ queryKey: inventoryKeys.lists(companyId) }),
        client.invalidateQueries({ queryKey: notificationKeys.company(companyId) }),
        // 'stock', not a new impact kind: a reorder threshold changes the
        // low-stock counts on the inventory report and the dashboard, which is
        // exactly the set 'stock' already names.
        invalidateReportsAfter(client, companyId, 'stock'),
      ]);
    },
    retry: false,
  });

  return { ...mutation, errorMessage: toErrorMessage(mutation.error) };
}

/* -------------------------------------------------------------------------- */
/* Operations                                                                 */
/* -------------------------------------------------------------------------- */

function useStockMutation<TVariables extends { variant: string }>(
  mutationFn: (input: TVariables) => Promise<StockMutationResult>,
): InventoryMutationResult<TVariables> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<StockMutationResult, Error, TVariables>({
      mutationFn,
      onSuccess: async (result, variables) => {
        await invalidateAfterMutation(client, companyId, result, variables.variant);
      },
      /**
       * NO AUTOMATIC RETRY, even though every request carries an idempotency
       * key that would make one safe.
       *
       * The key makes a retry harmless, not free: a silent retry behind a
       * spinner leaves the person holding the phone unable to tell a slow
       * network from a refused operation. They retry deliberately, from a
       * screen that says what went wrong — and because the key is held across
       * attempts, that retry is the safe one.
       */
      retry: false,
    }),
  );
}

export function useStockIn(): InventoryMutationResult<StockMoveInput> {
  return useStockMutation(stockIn);
}

export function useStockOut(): InventoryMutationResult<StockMoveInput> {
  return useStockMutation(stockOut);
}

export function useStockReturn(): InventoryMutationResult<StockMoveInput> {
  return useStockMutation(stockReturn);
}

export function useStockAdjust(): InventoryMutationResult<StockAdjustmentInput> {
  return useStockMutation(stockAdjust);
}

export function useStockTransfer(): InventoryMutationResult<StockTransferInput> {
  return useStockMutation(stockTransfer);
}

/**
 * Opening stock for one product, many positions at once. Invalidates what any
 * stock operation does; every line's variant is in the result's movements.
 */
export function useOpeningStock(): InventoryMutationResult<OpeningStockInput> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<StockMutationResult, Error, OpeningStockInput>({
      mutationFn: recordOpeningStock,
      onSuccess: (result, variables) => {
        // Started, not awaited, as for a batch transfer.
        void invalidateAfterMutation(client, companyId, result, variables.lines[0]?.variant ?? '');
      },
      /*
       * A position refused as already stocked, or a key already spent, means
       * this device's picture of the product is behind: somebody stocked a
       * position, or an earlier attempt from this screen landed. Refreshing the
       * positions turns those lines read-only, with the figure they now hold.
       */
      onError: (error) => {
        const code = normalizeError(error).code;
        if (code !== 'INVENTORY_CONFLICT' && code !== 'IDEMPOTENCY_KEY_REUSED') return;
        void client.invalidateQueries({ queryKey: inventoryKeys.lists(companyId) });
        void client.invalidateQueries({ queryKey: inventoryKeys.movements(companyId) });
      },
      // No automatic retry, for the reason given on `useStockMutation`.
      retry: false,
    }),
  );
}

/**
 * Several variants as one transfer. Invalidates what any stock operation does;
 * every line's variant is in the result's movements, so all their positions
 * refresh.
 */
export function useStockTransferBatch(): InventoryMutationResult<StockTransferBatchInput> {
  const client = useQueryClient();
  const companyId = useActiveCompanyId() ?? 'none';

  return withErrorMessage(
    useMutation<StockMutationResult, Error, StockTransferBatchInput>({
      mutationFn: stockTransferBatch,
      onSuccess: (result, variables) => {
        // Started, not awaited. The transfer is recorded the moment this
        // answer arrives; waiting on every list's refetch would hold the
        // person on a finished form for as long as the slowest one took.
        void invalidateAfterMutation(client, companyId, result, variables.lines[0]?.variant ?? '');

        // The record the server just returned IS the confirmation, so the
        // detail screen opens on it instead of asking again. Seeded AFTER the
        // invalidation has started: the key sits under the movements subtree,
        // and seeding first would mark it stale and refetch it at once.
        if (result.transfer !== undefined && result.transfer !== null) {
          client.setQueryData(inventoryKeys.transfer(companyId, result.transfer.id), result.transfer);
        }
      },
      /*
       * Two refusals mean this device's figures are behind. A short line was
       * refused against stock the availability beside each line no longer
       * shows. A reused key means an earlier attempt from this form WAS
       * recorded, so stock moved and the transfers list has a new entry that
       * nothing here has fetched. Fire and forget, like the success path.
       */
      onError: (error, variables) => {
        const code = normalizeError(error).code;
        if (code !== 'INSUFFICIENT_STOCK' && code !== 'IDEMPOTENCY_KEY_REUSED') return;

        for (const line of variables.lines) {
          void client.invalidateQueries({
            queryKey: inventoryKeys.positions(companyId, line.variant),
          });
        }
        if (code === 'IDEMPOTENCY_KEY_REUSED') {
          void client.invalidateQueries({ queryKey: inventoryKeys.movements(companyId) });
        }
      },
      // No automatic retry, for the reason given on `useStockMutation`.
      retry: false,
    }),
  );
}
