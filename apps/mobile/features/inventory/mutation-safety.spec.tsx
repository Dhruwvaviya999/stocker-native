/**
 * Mutation safety (sections 2, 11, 12, 36, 37, 40, 69, 77, 78 and 80).
 *
 * THE RULE UNDER TEST, in one sentence: stock only ever changes when the server
 * says it did, and the app never claims to know more than it does.
 *
 * The real screen, the real form, the real idempotency plumbing and the real
 * network monitor run; only the HTTP transport is mocked. The tests that matter
 * most are the ones about a SECOND request: a double tap, a retry after a
 * timeout, and a submission attempted with no connection are three ways to move
 * stock twice, and none of them may.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import StockOperationScreen from '@/app/(app)/inventory/operation';
import { setNetworkState } from '@/jest.setup';
import { ApiError } from '@/lib/api';
import { resetNetworkMonitorForTests, startNetworkMonitor } from '@/lib/network';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { Inventory, Movement, StockMutationResult } from './types';

let mockParams: Record<string, string> = {};

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => mockParams,
}));

jest.mock('@/features/inventory/api', () => ({
  fetchInventory: jest.fn(),
  fetchMovements: jest.fn(),
  fetchVariantPositions: jest.fn(),
  fetchInventoryDetail: jest.fn(),
  stockIn: jest.fn(),
  stockOut: jest.fn(),
  stockReturn: jest.fn(),
  stockAdjust: jest.fn(),
  stockTransfer: jest.fn(),
}));

const api = jest.requireMock('@/features/inventory/api') as Record<string, jest.Mock>;

const PRODUCT = {
  productId: 'prod-1',
  articleNo: 'AIR-1024',
  articleName: 'Nike Air Max',
  variantId: 'var-1',
  sku: 'AIR-1024-9-BLACK',
  sizeType: 'BIG' as const,
  size: '9',
  color: 'Black',
};

function position(overrides: Partial<Inventory> = {}): Inventory {
  return {
    id: 'inv-shop',
    location: 'SHOP',
    quantity: 23,
    product: PRODUCT,
    updatedAt: '2026-08-24T09:00:00.000Z',
    // Phase 12 fields. A healthy position with no reorder policy — the state
    // every position had before thresholds existed, so these fixtures keep
    // asserting what they were written to assert.
    stockState: 'NORMAL',
    reorderPoint: null,
    reorderTarget: null,
    isReorderEnabled: true,
    suggestedReplenishment: null,
    ...overrides,
  };
}

function movement(overrides: Partial<Movement> = {}): Movement {
  return {
    id: 'mv-1',
    type: 'PURCHASE',
    quantity: 10,
    location: 'SHOP',
    inventoryBefore: 23,
    inventoryAfter: 33,
    idempotencyKey: 'stock-in-abc12345',
    performedBy: { id: 'user-1', name: 'Ada Lovelace' },
    createdAt: '2026-08-24T09:00:00.000Z',
    product: PRODUCT,
    ...overrides,
  };
}

function result(overrides: Partial<StockMutationResult> = {}): StockMutationResult {
  return {
    inventory: [position({ quantity: 33 })],
    movements: [movement()],
    replayed: false,
    ...overrides,
  };
}

function signedIn(): void {
  useAuthStore.setState({
    status: 'authenticated',
    verified: true,
    user: {
      id: 'user-1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      globalRole: 'MEMBER',
      isActive: true,
    },
  });
  useCompanyStore.setState({
    companies: [],
    activeCompanyId: 'company-a',
    permissions: new Set([
      'inventory:read',
      'inventory:history',
      'inventory:stock_in',
      'inventory:stock_out',
    ]),
  });
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let stopMonitor: (() => void) | null = null;

beforeEach(async () => {
  mockParams = { kind: 'stock-in', variantId: 'var-1', location: 'SHOP' };
  for (const mock of Object.values(api)) mock.mockReset();
  api.fetchVariantPositions?.mockResolvedValue([position()]);

  // The app's root owns the monitor; a screen rendered alone has no root.
  stopMonitor = startNetworkMonitor();
  await Promise.resolve();
});

afterEach(() => {
  stopMonitor?.();
  stopMonitor = null;
  resetNetworkMonitorForTests();
});

/** Fills in a quantity and taps the action. */
async function submit(quantity = '10'): Promise<void> {
  await fireEvent.changeText(screen.getByPlaceholderText('0'), quantity);
  await fireEvent.press(screen.getByLabelText('Add stock'));
}

/* -------------------------------------------------------------------------- */
/* Double submission                                                          */
/* -------------------------------------------------------------------------- */

describe('a second tap', () => {
  it('cannot start a second movement while the first is in flight', async () => {
    // Two taps on a slow network is the easiest way in the whole app to book
    // stock twice, and the server would accept both — they are different
    // requests only if the key differs, and here it would not, but the honest
    // fix is not to send the second at all.
    signedIn();
    const pending = deferred<StockMutationResult>();
    api.stockIn?.mockReturnValue(pending.promise);

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await submit();
    await fireEvent.press(screen.getByLabelText('Add stock'));
    await fireEvent.press(screen.getByLabelText('Add stock'));

    expect(api.stockIn).toHaveBeenCalledTimes(1);

    pending.resolve(result());
    await waitFor(() => {
      expect(screen.queryByLabelText('Add stock')).toBeNull();
    });
  });
});

/* -------------------------------------------------------------------------- */
/* Idempotency                                                                */
/* -------------------------------------------------------------------------- */

describe('idempotency keys', () => {
  it('reuses the same key when the user retries a failed submission', async () => {
    // THE WHOLE MECHANISM. A key minted per attempt would make the retry after
    // a timeout a second movement.
    signedIn();
    api.stockIn
      ?.mockRejectedValueOnce(new ApiError('x', { code: 'TIMEOUT' }))
      .mockResolvedValueOnce(result());

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await submit();
    await screen.findByText("Couldn't confirm the add stock");

    await fireEvent.press(screen.getByLabelText('Add stock'));
    await waitFor(() => {
      expect(api.stockIn).toHaveBeenCalledTimes(2);
    });

    const first = api.stockIn?.mock.calls[0]?.[0] as { idempotencyKey: string };
    const second = api.stockIn?.mock.calls[1]?.[0] as { idempotencyKey: string };
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
  });

  it('shows a plain explanation when the server reports a reused key', async () => {
    // A legitimate retry never sees this. It means the key was already used for
    // a DIFFERENT operation, so the earlier one stands and this one did nothing.
    signedIn();
    api.stockIn?.mockRejectedValue(
      new ApiError('Idempotency key reuse', { code: 'IDEMPOTENCY_KEY_REUSED', status: 409 }),
    );

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await submit();

    expect(await screen.findByText(/different operation reusing an earlier reference/)).toBeTruthy();
    expect(screen.getByText('Nothing was changed. You can safely try again.')).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* Honest outcomes                                                            */
/* -------------------------------------------------------------------------- */

describe('what the screen claims about the outcome', () => {
  it('says nothing changed when the server refused', async () => {
    signedIn();
    api.stockIn?.mockRejectedValue(
      new ApiError('Not enough stock', { code: 'INSUFFICIENT_STOCK', status: 409 }),
    );

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await submit();

    expect(await screen.findByText('Nothing was changed. You can safely try again.')).toBeTruthy();
    expect(screen.queryByText(/Couldn't confirm/)).toBeNull();
  });

  it('refuses to say "failed" when the answer was simply lost', async () => {
    signedIn();
    api.stockIn?.mockRejectedValue(new ApiError('timed out', { code: 'TIMEOUT' }));

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await submit();

    expect(await screen.findByText("Couldn't confirm the add stock")).toBeTruthy();
    expect(screen.queryByText(/Nothing was changed/)).toBeNull();
  });

  it('says nothing changed when the request never left the device', async () => {
    // The one transport failure that IS certain. Reporting it as unknown would
    // send somebody to count a shelf for no reason.
    signedIn();
    api.stockIn?.mockImplementation(() =>
      Promise.reject(new ApiError('offline', { code: 'NETWORK_ERROR', dispatchedOffline: true })),
    );

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await submit();

    expect(await screen.findByText('Nothing was changed. You can safely try again.')).toBeTruthy();
  });

  it('says "Stock updated" only after the server confirmed it', async () => {
    signedIn();
    const pending = deferred<StockMutationResult>();
    api.stockIn?.mockReturnValue(pending.promise);

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await submit();

    // In flight: no claim of success anywhere on the screen.
    expect(screen.queryByText(/Recorded/i)).toBeNull();

    pending.resolve(result());
    await waitFor(() => {
      expect(screen.queryByPlaceholderText('0')).toBeNull();
    });
  });
});

/* -------------------------------------------------------------------------- */
/* Offline                                                                    */
/* -------------------------------------------------------------------------- */

describe('with no connection', () => {
  it('blocks the submission and explains why, rather than queuing it', async () => {
    // The worst possible behaviour in this whole application would be to accept
    // this tap, say "done", and never send it.
    signedIn();
    api.stockIn?.mockResolvedValue(result());

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await waitFor(() => {
      setNetworkState({ isConnected: false, isInternetReachable: false });
    });

    expect(await screen.findByText(/Stock changes are recorded on the server/)).toBeTruthy();

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');
    await fireEvent.press(screen.getByLabelText('Add stock'));

    expect(api.stockIn).not.toHaveBeenCalled();
  });

  it('keeps everything the user typed, so nothing has to be entered twice', async () => {
    signedIn();

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '20');
    await waitFor(() => {
      setNetworkState({ isConnected: false, isInternetReachable: false });
    });
    await screen.findByText(/Stock changes are recorded on the server/);

    expect(screen.getByPlaceholderText('0').props.value).toBe('20');
  });

  it('lets the operation through again once the connection returns', async () => {
    signedIn();
    api.stockIn?.mockResolvedValue(result());

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await waitFor(() => {
      setNetworkState({ isConnected: false });
    });
    await screen.findByText(/Stock changes are recorded on the server/);

    await waitFor(() => {
      setNetworkState({ isConnected: true, isInternetReachable: true });
    });
    await waitFor(() => {
      expect(screen.queryByText(/Stock changes are recorded on the server/)).toBeNull();
    });

    await submit();

    await waitFor(() => {
      expect(api.stockIn).toHaveBeenCalledTimes(1);
    });
  });
});

/* -------------------------------------------------------------------------- */
/* Form recovery                                                              */
/* -------------------------------------------------------------------------- */

describe('form recovery', () => {
  it('keeps the quantity after a failed submission', async () => {
    // Section 36, stated literally: "Stock In, quantity = 20, network fails —
    // the form should remain populated."
    signedIn();
    api.stockIn?.mockRejectedValue(new ApiError('boom', { code: 'NETWORK_ERROR' }));

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await submit('20');
    await screen.findByText("Couldn't confirm the add stock");

    expect(screen.getByPlaceholderText('0').props.value).toBe('20');
    // And the button is live again, so the retry is one tap.
    expect(screen.getByLabelText('Add stock')).toBeTruthy();
  });
});
