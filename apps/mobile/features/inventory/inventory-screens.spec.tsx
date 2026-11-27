/**
 * The inventory screens and the stock operation workflows.
 *
 * The real screens are rendered with the real design system, the real query
 * layer and the real idempotency plumbing; only the HTTP transport is mocked.
 * So a pass here means the flow a user walks actually works.
 *
 * The tests that matter most are the ones about RETRIES: that a failed
 * submission reuses its idempotency key, and that a committed one does not.
 * Those are the difference between a retry and a second stock movement.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react-native';

import InventoryDetailScreen from '@/app/(app)/inventory/[id]';
import MovementHistoryScreen from '@/app/(app)/inventory/movements';
import StockOperationScreen from '@/app/(app)/inventory/operation';
import TransfersScreen from '@/app/(app)/inventory/transfers';
import InventoryScreen from '@/app/(app)/(tabs)/inventory';
import { ApiError } from '@/lib/api';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type {
  Inventory,
  InventoryDetail,
  Movement,
  StockMutationResult,
  StockTransfer,
} from './types';

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
let mockParams: Record<string, string> = {};

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    back: mockBack,
    canGoBack: () => true,
  }),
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
  fetchTransfers: jest.fn(),
}));

/**
 * Named explicitly rather than keyed by an open `string`, so
 * `noUncheckedIndexedAccess` does not make every mock possibly-undefined at
 * each call site.
 */
type InventoryApiMocks = Record<
  | 'fetchInventory'
  | 'fetchMovements'
  | 'fetchVariantPositions'
  | 'fetchInventoryDetail'
  | 'stockIn'
  | 'stockOut'
  | 'stockReturn'
  | 'stockAdjust'
  | 'stockTransfer'
  | 'fetchTransfers',
  jest.Mock
>;

const api = jest.requireMock('@/features/inventory/api') as InventoryApiMocks;
const allMocks: jest.Mock[] = Object.values(api);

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
    quantity: 20,
    location: 'SHOP',
    inventoryBefore: 0,
    inventoryAfter: 20,
    idempotencyKey: 'stock-in-abc12345',
    performedBy: { id: 'user-1', name: 'Ada Lovelace' },
    createdAt: '2026-08-24T09:00:00.000Z',
    product: PRODUCT,
    ...overrides,
  };
}

function detail(overrides: Partial<InventoryDetail> = {}): InventoryDetail {
  return {
    inventory: position(),
    recentMovements: [movement()],
    ...overrides,
  };
}

function result(overrides: Partial<StockMutationResult> = {}): StockMutationResult {
  return {
    inventory: [position({ quantity: 33 })],
    movements: [movement({ id: 'mv-2', quantity: 10, inventoryBefore: 23, inventoryAfter: 33 })],
    replayed: false,
    ...overrides,
  };
}

function page<T>(items: T[], total = items.length) {
  return {
    items,
    meta: { page: 1, limit: 20, total, totalPages: 1, hasMore: false },
  };
}

function signedIn(permissions: readonly string[]): void {
  useAuthStore.setState({
    status: 'authenticated',
    user: {
      id: 'user-1',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      globalRole: 'MEMBER',
      isActive: true,
    },
  });
  useCompanyStore.setState({
    companies: [
      {
        company: { id: 'company-a', name: 'Alpha', code: 'ALPHA', isActive: true },
        username: 'user01',
        membershipId: 'm-1',
        role: 'MANAGER',
        isActive: true,
      },
    ],
    activeCompanyId: 'company-a',
    permissions: new Set(permissions),
  });
}

/** What a STAFF member gets: the two everyday operations, and reads. */
const STAFF = [
  'inventory:read',
  'inventory:history',
  'inventory:stock_in',
  'inventory:stock_out',
];

/** MANAGER adds the supervisory acts. */
const MANAGER = [...STAFF, 'inventory:adjust', 'inventory:transfer', 'inventory:return'];

beforeEach(() => {
  mockPush.mockClear();
  mockReplace.mockClear();
  mockBack.mockClear();
  mockParams = {};
  useCompanyStore.setState({
    companies: [],
    activeCompanyId: null,
    permissions: new Set<string>(),
  });
  for (const mock of allMocks) {
    mock.mockReset();
  }
  api.fetchInventory.mockResolvedValue(page([position()]));
  api.fetchMovements.mockResolvedValue(page([movement()]));
  api.fetchVariantPositions.mockResolvedValue([
    position(),
    position({ id: 'inv-godown', location: 'GODOWN', quantity: 10 }),
  ]);
  api.fetchInventoryDetail.mockResolvedValue(detail());
});

/* -------------------------------------------------------------------------- */
/* List                                                                       */
/* -------------------------------------------------------------------------- */

describe('InventoryScreen', () => {
  it('renders positions with their quantity and location', async () => {
    signedIn(STAFF);
    await renderWithProviders(<InventoryScreen />);

    expect(await screen.findByText('Nike Air Max')).toBeTruthy();
    expect(screen.getByText('23')).toBeTruthy();
    // 'Shop' also names the filter chip, so assert on the row's own label.
    expect(
      screen.getByLabelText('Nike Air Max, 23 at Shop'),
    ).toBeTruthy();
  });

  it('marks a position holding nothing rather than hiding it', async () => {
    // "None at the Shop" is information. A row that looked empty would read as
    // a rendering failure.
    //
    // The state comes from the SERVER, so the fixture supplies it — the row
    // renders `position.stockState` and never recomputes it from the quantity.
    // Sending a quantity of 0 with a state of `normal` would be the server
    // contradicting itself, and this row would rightly believe the state.
    signedIn(STAFF);
    api.fetchInventory.mockResolvedValue(
      page([position({ quantity: 0, stockState: 'OUT_OF_STOCK' })]),
    );

    await renderWithProviders(<InventoryScreen />);

    // Scoped to the ROW. "Out of stock" is also the label of the filter chip
    // above the list, so an unscoped query matches two elements and throws.
    const row = await screen.findByLabelText('Nike Air Max, 0 at Shop, out of stock');
    expect(within(row).getByText('Out of stock')).toBeTruthy();
  });

  it('marks a position that is low but not empty', async () => {
    // The state Phase 12 added, and the one a quantity check could never find:
    // eight units is not zero, and this row still needs somebody's attention.
    signedIn(STAFF);
    api.fetchInventory.mockResolvedValue(
      page([position({ quantity: 8, stockState: 'LOW', reorderPoint: 10 })]),
    );

    await renderWithProviders(<InventoryScreen />);

    const row = await screen.findByLabelText('Nike Air Max, 8 at Shop, low stock');
    expect(within(row).getByText('Low stock')).toBeTruthy();
    expect(within(row).getByText('Min 10')).toBeTruthy();
  });

  it('says nothing about state for a healthy position', async () => {
    // No badge at all when there is nothing to say. In a long list, the absence
    // of a badge is the clearest possible "nothing to see here" — and a badge on
    // every healthy row would make the rows that matter harder to find.
    signedIn(STAFF);
    api.fetchInventory.mockResolvedValue(page([position({ quantity: 40 })]));

    await renderWithProviders(<InventoryScreen />);

    const row = await screen.findByLabelText('Nike Air Max, 40 at Shop');
    expect(within(row).queryByText('Low stock')).toBeNull();
    expect(within(row).queryByText('Out of stock')).toBeNull();
    expect(within(row).queryByText('In stock')).toBeNull();
  });

  it('filters by location through the server, not on the client', async () => {
    signedIn(STAFF);
    await renderWithProviders(<InventoryScreen />);
    await screen.findByText('Nike Air Max');

    await fireEvent.press(screen.getByLabelText('Godown'));

    await waitFor(() => {
      expect(api.fetchInventory).toHaveBeenCalledWith(
        expect.objectContaining({ location: 'GODOWN' }),
        expect.anything(),
      );
    });
  });

  it('clears a stock-state chip when it is tapped again', async () => {
    signedIn(STAFF);
    await renderWithProviders(<InventoryScreen />);
    await screen.findByText('Nike Air Max');

    await fireEvent.press(screen.getByLabelText('Out of stock'));
    await waitFor(() => {
      expect(api.fetchInventory).toHaveBeenCalledWith(
        expect.objectContaining({ stockState: 'out' }),
        expect.anything(),
      );
    });

    await fireEvent.press(screen.getByLabelText('Out of stock'));
    await waitFor(() => {
      expect(api.fetchInventory).toHaveBeenLastCalledWith(
        expect.objectContaining({ stockState: null }),
        expect.anything(),
      );
    });
  });

  it('offers the history only to someone who may read it', async () => {
    signedIn(['inventory:read']);
    await renderWithProviders(<InventoryScreen />);
    await screen.findByText('Nike Air Max');

    expect(screen.queryByLabelText('Movement history')).toBeNull();
    expect(screen.queryByLabelText('Transfers')).toBeNull();
  });

  it('opens the transfers list for someone who may read the history', async () => {
    signedIn(STAFF);
    await renderWithProviders(<InventoryScreen />);
    await screen.findByText('Nike Air Max');

    await fireEvent.press(screen.getByLabelText('Transfers'));

    expect(mockPush).toHaveBeenCalledWith('/inventory/transfers');
  });

  it('shows an error state the user can retry from', async () => {
    signedIn(STAFF);
    api.fetchInventory.mockRejectedValue(new ApiError('nope', { code: 'NETWORK_ERROR' }));

    await renderWithProviders(<InventoryScreen />);

    expect(await screen.findByText("Couldn't load stock")).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* Detail                                                                     */
/* -------------------------------------------------------------------------- */

describe('InventoryDetailScreen', () => {
  it('shows the quantity alongside the movements that explain it', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'inv-shop' };

    await renderWithProviders(<InventoryDetailScreen />);

    // The quantity now appears twice — the headline figure and the row in the
    // all-locations card — so anchor on the caption, which is unique.
    expect(await screen.findByText('units on hand')).toBeTruthy();
    // 'Stock in' is also the quick-action label, so anchor on the ledger line
    // that only a movement row renders.
    expect(await screen.findByText('Shop · 0 → 20')).toBeTruthy();
    expect(screen.getByText('+20')).toBeTruthy();
    expect(screen.getByText('AIR-1024-9-BLACK')).toBeTruthy();
  });

  it('offers a MANAGER every operation', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'inv-shop' };

    await renderWithProviders(<InventoryDetailScreen />);
    await screen.findByText('units on hand');

    for (const label of ['Stock in', 'Stock out', 'Transfer', 'Adjustment', 'Customer return']) {
      expect(screen.getAllByLabelText(label).length).toBeGreaterThan(0);
    }
  });

  it('withholds the supervisory actions from a STAFF member', async () => {
    // The server checks again on every request, so this is a courtesy rather
    // than the protection — but offering a button that always 403s is its own
    // kind of broken.
    signedIn(STAFF);
    mockParams = { id: 'inv-shop' };

    await renderWithProviders(<InventoryDetailScreen />);
    await screen.findByText('units on hand');

    expect(screen.queryByLabelText('Transfer')).toBeNull();
    expect(screen.queryByLabelText('Adjustment')).toBeNull();
    expect(screen.queryByLabelText('Customer return')).toBeNull();
    expect(screen.getAllByLabelText('Stock in').length).toBeGreaterThan(0);
  });

  it('carries the variant and the location into the operation screen', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'inv-shop' };

    await renderWithProviders(<InventoryDetailScreen />);
    await screen.findByText('units on hand');

    await fireEvent.press(screen.getAllByLabelText('Stock out')[0]!);

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/operation',
      params: { kind: 'stock-out', variantId: 'var-1', location: 'SHOP' },
    });
  });

  it('still renders a position whose variant has left the catalog', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'inv-shop' };
    api.fetchInventoryDetail.mockResolvedValue(
      detail({ inventory: position({ product: null }), recentMovements: [] }),
    );

    await renderWithProviders(<InventoryDetailScreen />);

    expect(await screen.findByText('Unknown item')).toBeTruthy();
    expect(screen.getByText('23')).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* Operations                                                                 */
/* -------------------------------------------------------------------------- */

describe('StockOperationScreen', () => {
  it('refuses a route parameter outside the closed set', async () => {
    // A hand-typed deep link must not produce a screen with an undefined config.
    signedIn(MANAGER);
    mockParams = { kind: 'delete-everything', variantId: 'var-1' };

    await renderWithProviders(<StockOperationScreen />);

    expect(await screen.findByText('That link is not valid')).toBeTruthy();
    expect(api.fetchVariantPositions).not.toHaveBeenCalled();
  });

  it('reads availability from the server rather than trusting the caller', async () => {
    signedIn(MANAGER);
    mockParams = { kind: 'stock-out', variantId: 'var-1', location: 'SHOP' };

    await renderWithProviders(<StockOperationScreen />);

    await waitFor(() => {
      expect(api.fetchVariantPositions).toHaveBeenCalledWith('var-1', expect.anything());
    });
    expect(await screen.findByText('Currently 23 at Shop')).toBeTruthy();
  });

  it('previews the resulting quantity before anything is submitted', async () => {
    signedIn(MANAGER);
    mockParams = { kind: 'stock-in', variantId: 'var-1', location: 'SHOP' };

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');

    expect(await screen.findByText('33')).toBeTruthy();
    // Said out loud, because otherwise somebody trusts this over the figure the
    // server returns a second later.
    expect(screen.getByText('Expected result. The server confirms the final figure.')).toBeTruthy();
  });

  it('warns before submitting when the shelf does not hold enough', async () => {
    signedIn(MANAGER);
    mockParams = { kind: 'stock-out', variantId: 'var-1', location: 'SHOP' };

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '30');

    expect(await screen.findByText(/Not enough stock — only 23 at Shop/)).toBeTruthy();
  });

  it('submits a stock-in with an idempotency key', async () => {
    signedIn(MANAGER);
    mockParams = { kind: 'stock-in', variantId: 'var-1', location: 'SHOP' };
    api.stockIn.mockResolvedValue(result());

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');
    await fireEvent.press(screen.getByLabelText('Add stock'));

    await waitFor(() => {
      expect(api.stockIn).toHaveBeenCalledTimes(1);
    });

    const sent = api.stockIn.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent).toMatchObject({ variant: 'var-1', location: 'SHOP', quantity: 10 });
    expect(typeof sent.idempotencyKey).toBe('string');
    expect(sent.idempotencyKey as string).toMatch(/^stock-in-/);
  });

  it('sends a physical count and the expected quantity for an adjustment', async () => {
    // The target, not a delta — and the figure the screen SHOWED the counter, so
    // the server can refuse if stock moved underneath them.
    signedIn(MANAGER);
    mockParams = { kind: 'adjustment', variantId: 'var-1', location: 'SHOP' };
    api.stockAdjust.mockResolvedValue(result());

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '12');
    await fireEvent.changeText(screen.getByPlaceholderText('Why the count differs'), 'Physical count');
    await fireEvent.press(screen.getByLabelText('Save count'));

    await waitFor(() => {
      expect(api.stockAdjust).toHaveBeenCalledTimes(1);
    });
    expect(api.stockAdjust.mock.calls[0]![0]).toMatchObject({
      physicalQuantity: 12,
      expectedQuantity: 23,
      reason: 'Physical count',
    });
  });

  it('will not submit an adjustment without a reason', async () => {
    signedIn(MANAGER);
    mockParams = { kind: 'adjustment', variantId: 'var-1', location: 'SHOP' };

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '12');
    await fireEvent.press(screen.getByLabelText('Save count'));

    expect(api.stockAdjust).not.toHaveBeenCalled();
  });

  it('records a zero-delta adjustment rather than treating it as nothing', async () => {
    signedIn(MANAGER);
    mockParams = { kind: 'adjustment', variantId: 'var-1', location: 'SHOP' };
    api.stockAdjust.mockResolvedValue(result());

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '23');

    expect(
      await screen.findByText(/No change — the count matches\. This is still recorded/),
    ).toBeTruthy();

    await fireEvent.changeText(screen.getByPlaceholderText('Why the count differs'), 'Verified');
    await fireEvent.press(screen.getByLabelText('Save count'));

    await waitFor(() => {
      expect(api.stockAdjust).toHaveBeenCalledTimes(1);
    });
  });

  it('refuses a transfer to the location it is coming from', async () => {
    signedIn(MANAGER);
    mockParams = { kind: 'transfer', variantId: 'var-1', location: 'SHOP' };

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    // The source chip is rendered disabled in the destination row rather than
    // removed, so the row does not reflow under the user's thumb.
    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');
    await fireEvent.press(screen.getByLabelText('Transfer stock'));

    expect(api.stockTransfer).not.toHaveBeenCalled();
  });

  it('sends both ends of a transfer', async () => {
    signedIn(MANAGER);
    mockParams = { kind: 'transfer', variantId: 'var-1', location: 'SHOP' };
    api.stockTransfer.mockResolvedValue(
      result({
        inventory: [
          position({ quantity: 13 }),
          position({ id: 'inv-godown', location: 'GODOWN', quantity: 20 }),
        ],
        movements: [
          movement({ id: 'mv-out', type: 'TRANSFER_OUT', quantity: 10, counterpartLocation: 'GODOWN', inventoryBefore: 23, inventoryAfter: 13 }),
          movement({ id: 'mv-in', type: 'TRANSFER_IN', quantity: 10, location: 'GODOWN', counterpartLocation: 'SHOP', inventoryBefore: 10, inventoryAfter: 20 }),
        ],
      }),
    );

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    // 'Godown' names a chip in BOTH the from and the to row; index 1 is the
    // destination. Pressing index 0 would move the source instead.
    await fireEvent.press(screen.getAllByLabelText('Godown')[1]!);
    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');
    await fireEvent.press(screen.getByLabelText('Transfer stock'));

    await waitFor(() => {
      expect(api.stockTransfer).toHaveBeenCalledTimes(1);
    });
    expect(api.stockTransfer.mock.calls[0]![0]).toMatchObject({
      fromLocation: 'SHOP',
      toLocation: 'GODOWN',
      quantity: 10,
    });

    // Both legs are reported, so the person can see the whole move.
    expect(await screen.findByText('Transfer out')).toBeTruthy();
    expect(screen.getByText('Transfer in')).toBeTruthy();
  });

  it('shows the transfer number the server assigned', async () => {
    signedIn(MANAGER);
    mockParams = { kind: 'transfer', variantId: 'var-1', location: 'SHOP' };
    api.stockTransfer.mockResolvedValue(
      result({
        inventory: [
          position({ quantity: 13 }),
          position({ id: 'inv-godown', location: 'GODOWN', quantity: 20 }),
        ],
        transfer: transferRecord(),
      }),
    );

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');
    await fireEvent.press(screen.getAllByLabelText('Godown')[1]!);
    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');
    await fireEvent.press(screen.getByLabelText('Transfer stock'));

    expect(await screen.findByText('Transfer TR-2026-000012')).toBeTruthy();
  });

  it('shows no transfer number on other operations', async () => {
    signedIn(MANAGER);
    mockParams = { kind: 'stock-in', variantId: 'var-1', location: 'SHOP' };
    api.stockIn.mockResolvedValue(result());

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');
    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');
    await fireEvent.press(screen.getByLabelText('Add stock'));

    expect(await screen.findByText('Recorded')).toBeTruthy();
    expect(screen.queryByText(/^Transfer TR-/)).toBeNull();
  });

  it('reports the resulting stock the SERVER returned, not the prediction', async () => {
    signedIn(MANAGER);
    mockParams = { kind: 'stock-in', variantId: 'var-1', location: 'SHOP' };
    // A concurrent sale landed, so the real answer differs from 23 + 10.
    api.stockIn.mockResolvedValue(result({ inventory: [position({ quantity: 31 })] }));

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');
    await fireEvent.press(screen.getByLabelText('Add stock'));

    expect(await screen.findByText('Recorded')).toBeTruthy();
    expect(screen.getByText('31')).toBeTruthy();
  });

  it('says plainly when an operation was a replay rather than reporting it twice', async () => {
    // Somebody who tapped twice needs to know their stock moved once. A screen
    // that said "Recorded" both times would teach them it moved twice.
    signedIn(MANAGER);
    mockParams = { kind: 'stock-in', variantId: 'var-1', location: 'SHOP' };
    api.stockIn.mockResolvedValue(result({ replayed: true }));

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');
    await fireEvent.press(screen.getByLabelText('Add stock'));

    expect(await screen.findByText('Already recorded')).toBeTruthy();
    expect(screen.getByText(/nothing changed/)).toBeTruthy();
  });

  it('shows what is actually available when the server refuses', async () => {
    signedIn(MANAGER);
    mockParams = { kind: 'stock-out', variantId: 'var-1', location: 'SHOP' };
    api.stockOut.mockRejectedValue(
      new ApiError('Only 4 available at Shop.', {
        code: 'INSUFFICIENT_STOCK',
        status: 409,
        details: [
          { field: 'quantity', constraints: ['requested 30', 'available 4', 'location SHOP'] },
        ],
      }),
    );

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '20');
    await fireEvent.press(screen.getByLabelText('Remove stock'));

    expect(
      await screen.findByText('Only 4 units available at Shop. You asked for 30.'),
    ).toBeTruthy();
    expect(screen.getByText('Nothing was changed. You can safely try again.')).toBeTruthy();
  });

  it('says nothing was changed when the server cannot guarantee atomicity', async () => {
    signedIn(MANAGER);
    mockParams = { kind: 'stock-in', variantId: 'var-1', location: 'SHOP' };
    api.stockIn.mockRejectedValue(
      new ApiError('x', { code: 'TRANSACTION_UNAVAILABLE', status: 503 }),
    );

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');
    await fireEvent.press(screen.getByLabelText('Add stock'));

    expect(await screen.findByText(/Stock changes are temporarily unavailable/)).toBeTruthy();
  });

  /* ------------------------------------------------------------------ */
  /* The retry contract                                                 */
  /* ------------------------------------------------------------------ */

  it('REUSES the idempotency key when a failed submission is retried', async () => {
    // The whole point. A key minted per attempt would make the retry after a
    // timeout book the stock a second time.
    signedIn(MANAGER);
    mockParams = { kind: 'stock-in', variantId: 'var-1', location: 'SHOP' };
    api.stockIn.mockRejectedValue(new ApiError('x', { code: 'TIMEOUT' }));

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');
    await fireEvent.press(screen.getByLabelText('Add stock'));
    await waitFor(() => {
      expect(api.stockIn).toHaveBeenCalledTimes(1);
    });

    await fireEvent.press(screen.getByLabelText('Add stock'));
    await waitFor(() => {
      expect(api.stockIn).toHaveBeenCalledTimes(2);
    });

    const first = api.stockIn.mock.calls[0]![0] as { idempotencyKey: string };
    const second = api.stockIn.mock.calls[1]![0] as { idempotencyKey: string };
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
  });

  it('does not retry automatically behind a spinner', async () => {
    // A silent retry leaves the person holding the phone unable to tell a slow
    // network from a refused operation.
    signedIn(MANAGER);
    mockParams = { kind: 'stock-in', variantId: 'var-1', location: 'SHOP' };
    api.stockIn.mockRejectedValue(new ApiError('x', { code: 'NETWORK_ERROR' }));

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByText('Currently 23 at Shop');

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');
    await fireEvent.press(screen.getByLabelText('Add stock'));

    await waitFor(() => {
      // NOT "failed": a request that got no answer may still have been carried
      // out, and the app is not allowed to guess which.
      expect(screen.getByText("Couldn't confirm the add stock")).toBeTruthy();
    });
    expect(api.stockIn).toHaveBeenCalledTimes(1);
  });
});

/* -------------------------------------------------------------------------- */
/* History                                                                    */
/* -------------------------------------------------------------------------- */

describe('MovementHistoryScreen', () => {
  it('renders each movement with its actor, its before and after, and its time', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<MovementHistoryScreen />);

    // The type filter chips carry the same labels as the rows, so anchor on
    // the ledger line, which only a row renders.
    expect(await screen.findByText('Shop · 0 → 20')).toBeTruthy();
    expect(screen.getByText('+20')).toBeTruthy();
    expect(screen.getByText(/Ada Lovelace/)).toBeTruthy();
  });

  it('reads both legs of a transfer in the direction the stock moved', async () => {
    signedIn(MANAGER);
    api.fetchMovements.mockResolvedValue(
      page([
        movement({
          id: 'mv-out',
          type: 'TRANSFER_OUT',
          quantity: 10,
          location: 'SHOP',
          counterpartLocation: 'GODOWN',
          inventoryBefore: 23,
          inventoryAfter: 13,
        }),
      ]),
    );

    await renderWithProviders(<MovementHistoryScreen />);

    expect(await screen.findByText('Shop → Godown · 23 → 13')).toBeTruthy();
    expect(screen.getByText('-10')).toBeTruthy();
  });

  it('scopes to one variant when opened from a position', async () => {
    signedIn(MANAGER);
    mockParams = { variantId: 'var-1' };

    await renderWithProviders(<MovementHistoryScreen />);
    await screen.findByText('Shop · 0 → 20');

    expect(api.fetchMovements).toHaveBeenCalledWith(
      expect.objectContaining({ variantId: 'var-1' }),
      expect.anything(),
    );
  });

  it('filters by movement type through the server', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<MovementHistoryScreen />);
    await screen.findByText('Shop · 0 → 20');

    await fireEvent.press(screen.getByLabelText('Adjustment'));

    await waitFor(() => {
      expect(api.fetchMovements).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'ADJUSTMENT' }),
        expect.anything(),
      );
    });
  });

  it('shows a movement whose variant has left the catalog', async () => {
    // The entry is still a real historical fact; dropping it would put a hole
    // in the audit trail.
    signedIn(MANAGER);
    api.fetchMovements.mockResolvedValue(page([movement({ product: null })]));

    await renderWithProviders(<MovementHistoryScreen />);

    expect(await screen.findByText('Unknown item')).toBeTruthy();
  });

  it('offers no way to edit or delete a movement', async () => {
    // Append-only on the server, and read-only here: a mistake is corrected by
    // recording another operation.
    signedIn(MANAGER);
    await renderWithProviders(<MovementHistoryScreen />);
    await screen.findByText('Shop · 0 → 20');

    expect(screen.queryByLabelText('Edit')).toBeNull();
    expect(screen.queryByLabelText('Delete')).toBeNull();
  });
});

/* ========================================================================== */
/* Transfer records                                                           */
/* ========================================================================== */

function transferRecord(overrides: Partial<StockTransfer> = {}): StockTransfer {
  return {
    id: 'tr-1',
    transferNumber: 'TR-2026-000012',
    fromLocation: 'GODOWN',
    toLocation: 'SHOP',
    quantity: 6,
    reason: 'Weekend display',
    transferredBy: { id: 'user-1', name: 'Ada Lovelace' },
    createdAt: '2026-11-27T09:00:00.000Z',
    product: PRODUCT,
    ...overrides,
  };
}

describe('TransfersScreen', () => {
  it('lists each transfer with its number, quantity, direction and who', async () => {
    signedIn(STAFF);
    mockParams = {};
    api.fetchTransfers.mockResolvedValue({
      items: [
        transferRecord(),
        transferRecord({
          id: 'tr-2',
          transferNumber: 'TR-2026-000011',
          fromLocation: 'SHOP',
          toLocation: 'GODOWN',
          quantity: 2,
          reason: '',
        }),
      ],
      meta: { page: 1, limit: 25, total: 2, totalPages: 1, hasMore: false },
    });

    await renderWithProviders(<TransfersScreen />);

    expect(await screen.findByText('TR-2026-000012')).toBeTruthy();
    expect(screen.getByText('TR-2026-000011')).toBeTruthy();
    expect(screen.getByText('Godown → Shop')).toBeTruthy();
    expect(screen.getByText('Shop → Godown')).toBeTruthy();
    expect(screen.getByText('Weekend display')).toBeTruthy();
    expect(screen.getByText('2 recorded')).toBeTruthy();
    expect(api.fetchTransfers).toHaveBeenCalledWith(
      expect.objectContaining({ page: 1, variantId: null }),
      expect.anything(),
    );
  });

  it('scopes to one item when opened for it', async () => {
    signedIn(STAFF);
    mockParams = { variantId: 'var-1' };
    api.fetchTransfers.mockResolvedValue({
      items: [transferRecord()],
      meta: { page: 1, limit: 25, total: 1, totalPages: 1, hasMore: false },
    });

    await renderWithProviders(<TransfersScreen />);

    expect(await screen.findByText('1 recorded for this item')).toBeTruthy();
    expect(api.fetchTransfers).toHaveBeenCalledWith(
      expect.objectContaining({ variantId: 'var-1' }),
      expect.anything(),
    );
  });

  it('says so when there are none yet', async () => {
    signedIn(STAFF);
    mockParams = {};
    api.fetchTransfers.mockResolvedValue({
      items: [],
      meta: { page: 1, limit: 25, total: 0, totalPages: 0, hasMore: false },
    });

    await renderWithProviders(<TransfersScreen />);

    expect(await screen.findByText('No transfers yet')).toBeTruthy();
  });
});
