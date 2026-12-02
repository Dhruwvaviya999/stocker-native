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

import { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';

import InventoryDetailScreen from '@/app/(app)/inventory/[id]';
import MovementHistoryScreen from '@/app/(app)/inventory/movements';
import StockOperationScreen from '@/app/(app)/inventory/operation';
import TransfersScreen from '@/app/(app)/inventory/transfers';
import TransferDetailScreen from '@/app/(app)/inventory/transfers/[id]';
import NewTransferScreen from '@/app/(app)/inventory/transfers/new';
import InventoryScreen from '@/app/(app)/(tabs)/inventory';
import { ApiError } from '@/lib/api';
import { inventoryKeys } from '@/lib/query';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import { formatMovementTime } from './movement-display';
import type {
  Inventory,
  InventoryDetail,
  Movement,
  StockMutationResult,
  StockTransfer,
} from './types';

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockDismissTo = jest.fn();
const mockBack = jest.fn();
let mockParams: Record<string, string> = {};
/** False for a screen opened straight from a link, with nothing behind it. */
let mockCanGoBack = true;

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    dismissTo: mockDismissTo,
    back: mockBack,
    canGoBack: () => mockCanGoBack,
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
  stockTransferBatch: jest.fn(),
  fetchTransfers: jest.fn(),
  fetchTransfer: jest.fn(),
}));

/** The wording the transfer form last handed the shared picker. */
let mockPickerWording: { addedLabel?: string } = {};

/*
 * The real picker searches the catalog; here it offers two fixed variants, so
 * the transfer form is exercised without standing up the catalog too. It keeps
 * the wording it was given, which the real one shows on an added variant and
 * on an empty catalog.
 */
jest.mock('@/features/purchasing/variant-picker', () => {
  const { Pressable, Text } = jest.requireActual<typeof import('react-native')>('react-native');
  const picks = [
    {
      variantId: 'var-1',
      sku: 'AIR-1024-9-BLACK',
      articleNo: 'AIR-1024',
      articleName: 'Nike Air Max',
      size: '9',
      color: 'Black',
      sizeType: 'BIG',
      purchasePricePaise: 300000,
    },
    {
      variantId: 'var-2',
      sku: 'AIR-1024-10-BLACK',
      articleNo: 'AIR-1024',
      articleName: 'Nike Air Max',
      size: '10',
      color: 'Black',
      sizeType: 'BIG',
      purchasePricePaise: 300000,
    },
  ];
  return {
    VariantPicker: ({
      visible,
      onPick,
      excludeVariantIds = [],
      addedLabel,
    }: {
      visible: boolean;
      onPick: (picked: unknown) => void;
      excludeVariantIds?: readonly string[];
      addedLabel?: string;
    }) => {
      mockPickerWording = { addedLabel };
      return visible
        ? picks
            .filter((pick) => !excludeVariantIds.includes(pick.variantId))
            .map((pick) => (
              <Pressable
                key={pick.variantId}
                accessibilityRole="button"
                accessibilityLabel={`Pick ${pick.variantId}`}
                onPress={() => onPick(pick)}
              >
                <Text>{pick.sku}</Text>
              </Pressable>
            ))
        : null;
    },
  };
});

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
  | 'stockTransferBatch'
  | 'fetchTransfers'
  | 'fetchTransfer',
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
const STAFF = ['inventory:read', 'inventory:history', 'inventory:stock_in', 'inventory:stock_out'];

/** MANAGER adds the supervisory acts. */
const MANAGER = [...STAFF, 'inventory:adjust', 'inventory:transfer', 'inventory:return'];

beforeEach(() => {
  mockPush.mockClear();
  mockReplace.mockClear();
  mockDismissTo.mockClear();
  mockBack.mockClear();
  mockParams = {};
  mockCanGoBack = true;
  mockPickerWording = {};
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
    expect(screen.getByLabelText('Nike Air Max, size 9, Black, BIG, 23 at Shop')).toBeTruthy();
  });

  it('offers stock in and out on each row, opening the same operation form', async () => {
    signedIn(STAFF);
    await renderWithProviders(<InventoryScreen />);

    await fireEvent.press(
      await screen.findByLabelText('Stock in, Nike Air Max, size 9, Black, BIG at Shop'),
    );
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/operation',
      params: { kind: 'stock-in', variantId: 'var-1', location: 'SHOP' },
    });

    await fireEvent.press(
      screen.getByLabelText('Stock out, Nike Air Max, size 9, Black, BIG at Shop'),
    );
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/operation',
      params: { kind: 'stock-out', variantId: 'var-1', location: 'SHOP' },
    });
  });

  it('keeps the row itself a link to the position when actions are shown', async () => {
    signedIn(STAFF);
    await renderWithProviders(<InventoryScreen />);

    await fireEvent.press(
      await screen.findByLabelText('Nike Air Max, size 9, Black, BIG, 23 at Shop'),
    );
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/[id]',
      params: { id: 'inv-shop' },
    });
  });

  it('offers no row actions to someone who may only look', async () => {
    signedIn(['inventory:read']);
    await renderWithProviders(<InventoryScreen />);
    await screen.findByText('Nike Air Max');

    expect(screen.queryByLabelText(/^Stock in, /)).toBeNull();
    expect(screen.queryByLabelText(/^Stock out, /)).toBeNull();
  });

  it.each([
    ['inventory:stock_in', 'Stock in', 'stock-in', /^Stock out, /],
    ['inventory:stock_out', 'Stock out', 'stock-out', /^Stock in, /],
  ] as const)(
    'offers only the operation %s allows',
    async (permission, offered, kind, withheld) => {
      // Each action follows its own permission. A row that showed both as soon
      // as either was allowed would offer a button that always 403s.
      signedIn(['inventory:read', permission]);
      await renderWithProviders(<InventoryScreen />);

      await fireEvent.press(
        await screen.findByLabelText(`${offered}, Nike Air Max, size 9, Black, BIG at Shop`),
      );
      expect(screen.queryByLabelText(withheld)).toBeNull();
      expect(mockPush).toHaveBeenCalledWith({
        pathname: '/inventory/operation',
        params: { kind, variantId: 'var-1', location: 'SHOP' },
      });
    },
  );

  it('offers no actions on a row whose variant has left the catalog', async () => {
    // Nothing to book stock against. The row still opens the position.
    signedIn(STAFF);
    api.fetchInventory.mockResolvedValue(page([position({ product: null })]));

    await renderWithProviders(<InventoryScreen />);

    const row = await screen.findByLabelText('Unknown item, 23 at Shop');
    expect(screen.queryByLabelText(/^Stock in, /)).toBeNull();
    expect(screen.queryByLabelText(/^Stock out, /)).toBeNull();

    await fireEvent.press(row);
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/[id]',
      params: { id: 'inv-shop' },
    });
  });

  it('names the variant on each row and action, so two sizes of one article never sound alike', async () => {
    // Positions are per variant. Without the variant, sizes 9 and 10 at the
    // Shop would read out as the same item with the same two buttons.
    signedIn(STAFF);
    api.fetchInventory.mockResolvedValue(
      page([
        position(),
        position({
          id: 'inv-shop-10',
          quantity: 4,
          product: { ...PRODUCT, variantId: 'var-2', sku: 'AIR-1024-10-BLACK', size: '10' },
        }),
      ]),
    );

    await renderWithProviders(<InventoryScreen />);

    expect(
      await screen.findByLabelText('Nike Air Max, size 9, Black, BIG, 23 at Shop'),
    ).toBeTruthy();
    expect(screen.getByLabelText('Nike Air Max, size 10, Black, BIG, 4 at Shop')).toBeTruthy();

    const stockOut = screen
      .getAllByLabelText(/^Stock out, /)
      .map((button) => button.props.accessibilityLabel as string);
    expect(stockOut).toEqual([
      'Stock out, Nike Air Max, size 9, Black, BIG at Shop',
      'Stock out, Nike Air Max, size 10, Black, BIG at Shop',
    ]);

    // And each one acts on its own variant.
    await fireEvent.press(
      screen.getByLabelText('Stock in, Nike Air Max, size 10, Black, BIG at Shop'),
    );
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/operation',
      params: { kind: 'stock-in', variantId: 'var-2', location: 'SHOP' },
    });
  });

  it('names a variant with no size or colour by its SKU', async () => {
    signedIn(STAFF);
    api.fetchInventory.mockResolvedValue(
      page([
        position({
          product: { ...PRODUCT, sku: 'AIR-1024-STD', size: undefined, color: undefined },
        }),
      ]),
    );

    await renderWithProviders(<InventoryScreen />);

    expect(await screen.findByLabelText('Nike Air Max, AIR-1024-STD, 23 at Shop')).toBeTruthy();
    expect(screen.getByLabelText('Stock in, Nike Air Max, AIR-1024-STD at Shop')).toBeTruthy();
  });

  it('points an empty inventory at the products, where stock is booked in', async () => {
    signedIn(STAFF);
    api.fetchInventory.mockResolvedValue(page([]));

    await renderWithProviders(<InventoryScreen />);

    expect(await screen.findByText('No stock recorded yet')).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Go to products' }));
    expect(mockPush).toHaveBeenCalledWith('/products');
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
    const row = await screen.findByLabelText(
      'Nike Air Max, size 9, Black, BIG, 0 at Shop, out of stock',
    );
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

    const row = await screen.findByLabelText(
      'Nike Air Max, size 9, Black, BIG, 8 at Shop, low stock',
    );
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

    const row = await screen.findByLabelText('Nike Air Max, size 9, Black, BIG, 40 at Shop');
    expect(within(row).queryByText('Low stock')).toBeNull();
    expect(within(row).queryByText('Out of stock')).toBeNull();
    expect(within(row).queryByText('In stock')).toBeNull();
  });

  /** Opens the filter sheet from the search bar. */
  async function openFilters() {
    await fireEvent.press(screen.getByLabelText('Filter and sort'));
    await screen.findByText('Sort by');
  }

  it('filters by location through the server, not on the client', async () => {
    signedIn(STAFF);
    await renderWithProviders(<InventoryScreen />);
    await screen.findByText('Nike Air Max');

    await openFilters();
    await fireEvent.press(screen.getByLabelText('Godown'));
    await fireEvent.press(screen.getByRole('button', { name: 'Apply' }));

    await waitFor(() => {
      expect(api.fetchInventory).toHaveBeenCalledWith(
        expect.objectContaining({ location: 'GODOWN' }),
        expect.anything(),
      );
    });
  });

  it('counts the filters on, on the search bar, and clears them from the sheet', async () => {
    signedIn(STAFF);
    await renderWithProviders(<InventoryScreen />);
    await screen.findByText('Nike Air Max');

    await openFilters();
    await fireEvent.press(screen.getByLabelText('Out of stock'));
    await fireEvent.press(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      expect(api.fetchInventory).toHaveBeenCalledWith(
        expect.objectContaining({ stockState: 'out' }),
        expect.anything(),
      );
    });
    expect(screen.getByLabelText('Filter and sort')).toHaveAccessibilityValue({ text: '1 on' });

    await openFilters();
    await fireEvent.press(screen.getByRole('button', { name: 'Clear' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      expect(api.fetchInventory).toHaveBeenLastCalledWith(
        expect.objectContaining({ stockState: null }),
        expect.anything(),
      );
    });
    expect(screen.getByLabelText('Filter and sort')).not.toHaveAccessibilityValue({ text: '1 on' });
  });

  it('offers the history only to someone who may read it', async () => {
    signedIn(['inventory:read']);
    await renderWithProviders(<InventoryScreen />);
    await screen.findByText('Nike Air Max');

    expect(screen.queryByLabelText('Movement history')).toBeNull();
    expect(screen.queryByLabelText('Transfers')).toBeNull();
  });

  it('leaves transfers to the movement history, even for someone who may read it', async () => {
    // A fourth header icon squeezed the large title on a narrow phone. The
    // transfers list opens from the movement history instead.
    signedIn(STAFF);
    await renderWithProviders(<InventoryScreen />);
    await screen.findByText('Nike Air Max');

    expect(screen.getByLabelText('Movement history')).toBeTruthy();
    expect(screen.queryByLabelText('Transfers')).toBeNull();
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
    await fireEvent.changeText(
      screen.getByPlaceholderText('Why the count differs'),
      'Physical count',
    );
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

    expect(await screen.findByText(/No change — the count matches\./)).toBeTruthy();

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
          movement({
            id: 'mv-out',
            type: 'TRANSFER_OUT',
            quantity: 10,
            counterpartLocation: 'GODOWN',
            inventoryBefore: 23,
            inventoryAfter: 13,
          }),
          movement({
            id: 'mv-in',
            type: 'TRANSFER_IN',
            quantity: 10,
            location: 'GODOWN',
            counterpartLocation: 'SHOP',
            inventoryBefore: 10,
            inventoryAfter: 20,
          }),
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

  it('opens the numbered transfers from its header', async () => {
    // Where the transfers list lives: a transfer is its TRANSFER movements
    // under one number, and both screens need the history permission.
    signedIn(STAFF);
    await renderWithProviders(<MovementHistoryScreen />);
    await screen.findByText('Shop · 0 → 20');

    await fireEvent.press(screen.getByRole('button', { name: 'Transfers' }));

    expect(mockPush).toHaveBeenCalledWith('/inventory/transfers');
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
    lines: [{ quantity: 6, product: PRODUCT }],
    totalQuantity: 6,
    reason: 'Weekend display',
    transferredBy: { id: 'user-1', name: 'Ada Lovelace' },
    createdAt: '2026-11-27T09:00:00.000Z',
    ...overrides,
  };
}

/**
 * A client that keeps what it caches.
 *
 * The default test client collects an unobserved entry at once, which is right
 * for speed but erases what a test needs to inspect after the screen that
 * wrote it has moved on. `Infinity` schedules no collection timer at all, so it
 * does not keep the Jest worker alive either.
 */
function keepingQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity, staleTime: 0 },
      mutations: { retry: false, gcTime: 0 },
    },
  });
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
          lines: [
            { quantity: 1, product: PRODUCT },
            { quantity: 1, product: { ...PRODUCT, variantId: 'var-2', size: '10' } },
          ],
          totalQuantity: 2,
          reason: '',
        }),
      ],
      meta: { page: 1, limit: 25, total: 2, totalPages: 1, hasMore: false },
    });

    await renderWithProviders(<TransfersScreen />);

    expect(await screen.findByText('TR-2026-000012')).toBeTruthy();
    expect(screen.getByText('TR-2026-000011')).toBeTruthy();
    expect(screen.getByText('Godown → Shop')).toBeTruthy();
    // A multi-item transfer names its items and says how many.
    expect(screen.getByText('Shop → Godown · 2 items')).toBeTruthy();
    expect(screen.getByText(/Nike Air Max · 10 · Black · BIG × 1/)).toBeTruthy();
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

  it('says no NUMBERED transfers yet, and points at the history for earlier ones', async () => {
    // Moves made before transfers were numbered are only in the ledger. "No
    // transfers yet" would tell a company that has moved stock for months that
    // it never has.
    signedIn(STAFF);
    mockParams = {};
    api.fetchTransfers.mockResolvedValue({
      items: [],
      meta: { page: 1, limit: 25, total: 0, totalPages: 0, hasMore: false },
    });

    await renderWithProviders(<TransfersScreen />);

    expect(await screen.findByText('No numbered transfers yet')).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Movement history' }));

    // Back to the history below, not a second copy stacked on top.
    expect(mockDismissTo).toHaveBeenCalledWith('/inventory/movements');
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('reads each row out with what moved, which way, who and when', async () => {
    signedIn(STAFF);
    mockParams = {};
    api.fetchTransfers.mockResolvedValue({
      items: [transferRecord()],
      meta: { page: 1, limit: 25, total: 1, totalPages: 1, hasMore: false },
    });

    await renderWithProviders(<TransfersScreen />);

    const row = await screen.findByLabelText(/^Transfer TR-2026-000012/);
    expect(row.props.accessibilityLabel).toBe(
      'Transfer TR-2026-000012, 6 units, Nike Air Max · 9 · Black · BIG, ' +
        `from Godown to Shop, by Ada Lovelace, ${formatMovementTime('2026-11-27T09:00:00.000Z')}`,
    );
  });

  it('goes to the Inventory tab when opened from a link, with nothing to go back to', async () => {
    signedIn(STAFF);
    mockParams = {};
    mockCanGoBack = false;
    api.fetchTransfers.mockResolvedValue({
      items: [transferRecord()],
      meta: { page: 1, limit: 25, total: 1, totalPages: 1, hasMore: false },
    });

    await renderWithProviders(<TransfersScreen />);
    await screen.findByText('TR-2026-000012');

    await fireEvent.press(screen.getByLabelText('Go back'));

    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/inventory');
  });
});

describe('TransfersScreen actions', () => {
  it('opens a transfer from its row', async () => {
    signedIn(STAFF);
    mockParams = {};
    api.fetchTransfers.mockResolvedValue({
      items: [transferRecord()],
      meta: { page: 1, limit: 25, total: 1, totalPages: 1, hasMore: false },
    });

    await renderWithProviders(<TransfersScreen />);
    await fireEvent.press(await screen.findByLabelText(/^Transfer TR-2026-000012/));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/transfers/[id]',
      params: { id: 'tr-1' },
    });
  });

  it('offers a new transfer only to someone who may transfer', async () => {
    signedIn(STAFF);
    mockParams = {};
    api.fetchTransfers.mockResolvedValue({
      items: [],
      meta: { page: 1, limit: 25, total: 0, totalPages: 0, hasMore: false },
    });

    await renderWithProviders(<TransfersScreen />);
    await screen.findByText('No numbered transfers yet');
    expect(screen.queryByRole('button', { name: 'New transfer' })).toBeNull();
  });
});

describe('TransferDetailScreen', () => {
  it('shows the number, the total and every line', async () => {
    signedIn(STAFF);
    mockParams = { id: 'tr-1' };
    api.fetchTransfer.mockResolvedValue(
      transferRecord({
        lines: [
          { quantity: 4, product: PRODUCT },
          { quantity: 2, product: { ...PRODUCT, variantId: 'var-2', size: '10' } },
        ],
        totalQuantity: 6,
      }),
    );

    await renderWithProviders(<TransferDetailScreen />);

    expect(await screen.findByText('TR-2026-000012')).toBeTruthy();
    expect(screen.getByText('6 units')).toBeTruthy();
    expect(screen.getByLabelText('Nike Air Max · 9 · Black · BIG, 4')).toBeTruthy();
    expect(screen.getByLabelText('Nike Air Max · 10 · Black · BIG, 2')).toBeTruthy();
  });

  it('keeps showing the record when a later refresh of it fails', async () => {
    // A transfer is never edited, so a record on hand is still exactly what
    // was recorded. Swapping it for an error because a refresh failed would
    // take away the number somebody may be reading out.
    signedIn(STAFF);
    mockParams = { id: 'tr-1' };
    const queryClient = keepingQueryClient();
    const key = inventoryKeys.transfer('company-a', 'tr-1');

    // Seen once...
    api.fetchTransfer.mockResolvedValueOnce(transferRecord());
    const first = await renderWithProviders(<TransferDetailScreen />, { queryClient });
    await screen.findByText('TR-2026-000012');
    await first.unmount();

    // ...and the next refresh of it failed.
    api.fetchTransfer.mockRejectedValue(
      new ApiError('x', { code: 'INTERNAL_SERVER_ERROR', status: 500 }),
    );
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: key });
    });
    expect(api.fetchTransfer).toHaveBeenCalledTimes(2);
    expect(queryClient.getQueryState(key)?.status).toBe('error');

    // Opened again: the record, not the error. Asserted on the FIRST render,
    // which is when the query already reports that failure.
    await renderWithProviders(<TransferDetailScreen />, { queryClient });

    expect(screen.getByText('TR-2026-000012')).toBeTruthy();
    expect(screen.getByText('6 units')).toBeTruthy();
    expect(screen.queryByText("Couldn't load this transfer")).toBeNull();
  });

  it('shows the error only when there is no record to show', async () => {
    signedIn(STAFF);
    mockParams = { id: 'tr-1' };
    api.fetchTransfer.mockRejectedValue(
      new ApiError('x', { code: 'INTERNAL_SERVER_ERROR', status: 500 }),
    );

    await renderWithProviders(<TransferDetailScreen />);

    expect(await screen.findByText("Couldn't load this transfer")).toBeTruthy();
  });
});

describe('NewTransferScreen', () => {
  const twoLineResult = (): StockMutationResult => ({
    inventory: [position({ location: 'GODOWN', quantity: 32 })],
    movements: [],
    replayed: false,
    transfer: transferRecord({ id: 'tr-9', transferNumber: 'TR-2026-000013' }),
  });

  async function addBothItems(): Promise<void> {
    await fireEvent.press(screen.getByRole('button', { name: 'Add item' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Pick var-1' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add item' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Pick var-2' }));
  }

  beforeEach(() => {
    mockParams = {};
    api.fetchVariantPositions.mockResolvedValue([
      position({ location: 'SHOP', quantity: 3 }),
      position({ id: 'inv-godown', location: 'GODOWN', quantity: 36 }),
    ]);
  });

  /*
   * The form does not wait for the refreshes a submit starts, and the query
   * layer delivers each result on a zero-delay timer, so the last one can land
   * after a test has finished and React reports an update outside `act`. One
   * more zero-delay timer, awaited inside `act`, fires after them.
   */
  afterEach(async () => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  });

  it('refuses someone who may not transfer', async () => {
    signedIn(STAFF);

    await renderWithProviders(<NewTransferScreen />);

    expect(screen.getByText('Not available')).toBeTruthy();
  });

  it('moves several items as one transfer, then opens it', async () => {
    signedIn(MANAGER);
    api.stockTransferBatch.mockResolvedValue(twoLineResult());

    await renderWithProviders(<NewTransferScreen />);
    await addBothItems();

    // Availability at the source, per line, before anything is typed.
    await waitFor(() => {
      expect(screen.getAllByText('36 at Godown')).toHaveLength(2);
    });

    await fireEvent.changeText(screen.getAllByLabelText(/^Quantity for/)[0]!, '4');
    await fireEvent.changeText(screen.getAllByLabelText(/^Quantity for/)[1]!, '2');
    expect(screen.getByText('6 units · 2 items · Godown → Shop')).toBeTruthy();

    await fireEvent.press(screen.getByRole('button', { name: 'Transfer items' }));

    await waitFor(() => {
      expect(api.stockTransferBatch).toHaveBeenCalledTimes(1);
    });
    expect(api.stockTransferBatch.mock.calls[0]![0]).toEqual({
      fromLocation: 'GODOWN',
      toLocation: 'SHOP',
      lines: [
        { variant: 'var-1', quantity: 4 },
        { variant: 'var-2', quantity: 2 },
      ],
      idempotencyKey: expect.any(String),
    });
    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith({
        pathname: '/inventory/transfers/[id]',
        params: { id: 'tr-9' },
      });
    });
  });

  it('sends the other direction when chosen', async () => {
    signedIn(MANAGER);
    api.stockTransferBatch.mockResolvedValue(twoLineResult());

    await renderWithProviders(<NewTransferScreen />);
    await fireEvent.press(screen.getByRole('radio', { name: 'Shop → Godown' }));
    await addBothItems();
    await fireEvent.changeText(screen.getAllByLabelText(/^Quantity for/)[0]!, '1');
    await fireEvent.changeText(screen.getAllByLabelText(/^Quantity for/)[1]!, '1');
    await fireEvent.press(screen.getByRole('button', { name: 'Transfer items' }));

    await waitFor(() => {
      expect(api.stockTransferBatch).toHaveBeenCalledTimes(1);
    });
    expect(api.stockTransferBatch.mock.calls[0]![0]).toMatchObject({
      fromLocation: 'SHOP',
      toLocation: 'GODOWN',
    });
  });

  it('sends nothing until every item has a quantity', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<NewTransferScreen />);
    await addBothItems();
    await fireEvent.changeText(screen.getAllByLabelText(/^Quantity for/)[0]!, '4');
    await fireEvent.press(screen.getByRole('button', { name: 'Transfer items' }));

    expect(screen.getByText('Enter a quantity of at least 1 for every item.')).toBeTruthy();
    expect(api.stockTransferBatch).not.toHaveBeenCalled();
  });

  it('points at the short item when the server refuses', async () => {
    signedIn(MANAGER);
    api.stockTransferBatch.mockRejectedValue(
      new ApiError('Only 2 available at Godown.', {
        code: 'INSUFFICIENT_STOCK',
        status: 409,
        details: [
          {
            field: 'quantity',
            constraints: [
              'requested 5',
              'available 2',
              'location GODOWN',
              'line 1',
              'variant var-2',
            ],
          },
        ],
      }),
    );

    await renderWithProviders(<NewTransferScreen />);
    await addBothItems();
    await fireEvent.changeText(screen.getAllByLabelText(/^Quantity for/)[0]!, '4');
    await fireEvent.changeText(screen.getAllByLabelText(/^Quantity for/)[1]!, '5');
    await waitFor(() => {
      expect(screen.getAllByText('36 at Godown')).toHaveLength(2);
    });
    api.fetchVariantPositions.mockClear();
    await fireEvent.press(screen.getByRole('button', { name: 'Transfer items' }));

    expect(await screen.findByText('Only 2 at Godown. Lower this quantity.')).toBeTruthy();
    // Named by size as well: both lines are Nike Air Max.
    expect(
      screen.getByText(
        'Nike Air Max · 10 · Black · BIG: Only 2 units available at Godown. You asked for 5.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Nothing was moved. Fix the item above and try again.')).toBeTruthy();
    expect(mockReplace).not.toHaveBeenCalled();

    // The figures beside each line were what the server just refused against,
    // so every line asks again.
    await waitFor(() => {
      expect(api.fetchVariantPositions).toHaveBeenCalledWith('var-1', expect.anything());
      expect(api.fetchVariantPositions).toHaveBeenCalledWith('var-2', expect.anything());
    });
  });

  it('says it is safe to try again when the refusal names no item', async () => {
    // Nothing above is marked, so "fix the item above" would send somebody
    // looking for a mistake that is not there.
    signedIn(MANAGER);
    api.stockTransferBatch.mockRejectedValue(
      new ApiError('That variant is inactive.', { code: 'VARIANT_INACTIVE', status: 409 }),
    );

    await renderWithProviders(<NewTransferScreen />);
    await addBothItems();
    await fireEvent.changeText(screen.getAllByLabelText(/^Quantity for/)[0]!, '4');
    await fireEvent.changeText(screen.getAllByLabelText(/^Quantity for/)[1]!, '2');
    await fireEvent.press(screen.getByRole('button', { name: 'Transfer items' }));

    expect(
      await screen.findByText('That variant is inactive, so stock cannot be moved for it.'),
    ).toBeTruthy();
    expect(screen.getByText('Nothing was moved. You can safely try again.')).toBeTruthy();
    expect(screen.queryByText(/Fix the item above/)).toBeNull();
  });

  it('names each line by its size too, so two sizes of one article never read alike', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<NewTransferScreen />);
    await addBothItems();

    expect(screen.getByLabelText('Quantity for Nike Air Max · 9 · Black · BIG')).toBeTruthy();
    expect(screen.getByLabelText('Quantity for Nike Air Max · 10 · Black · BIG')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Remove Nike Air Max · 9 · Black · BIG' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: 'Remove Nike Air Max · 10 · Black · BIG' }),
    ).toBeTruthy();
    // The visible label stays short; the name is already printed above it.
    expect(screen.getAllByText('Quantity')).toHaveLength(2);
  });

  it("says it couldn't check a line's stock rather than checking forever", async () => {
    signedIn(MANAGER);
    api.fetchVariantPositions.mockRejectedValue(
      new ApiError('x', { code: 'INTERNAL_SERVER_ERROR', status: 500 }),
    );

    await renderWithProviders(<NewTransferScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Add item' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Pick var-1' }));

    expect(await screen.findByText("Couldn't check Godown")).toBeTruthy();
    expect(screen.queryByText('Checking Godown…')).toBeNull();
  });

  it('opens the recorded transfer at once, on the record the server returned', async () => {
    signedIn(MANAGER);
    api.stockTransferBatch.mockResolvedValue(twoLineResult());
    const queryClient = keepingQueryClient();

    await renderWithProviders(<NewTransferScreen />, { queryClient });
    await addBothItems();
    await waitFor(() => {
      expect(screen.getAllByText('36 at Godown')).toHaveLength(2);
    });

    // Every refresh the transfer sets off hangs from here. Waiting on them
    // would hold the person on a form whose work is already done.
    api.fetchVariantPositions.mockClear();
    api.fetchVariantPositions.mockImplementation(() => new Promise(() => {}));

    await fireEvent.changeText(screen.getAllByLabelText(/^Quantity for/)[0]!, '4');
    await fireEvent.changeText(screen.getAllByLabelText(/^Quantity for/)[1]!, '2');
    await fireEvent.press(screen.getByRole('button', { name: 'Transfer items' }));

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith({
        pathname: '/inventory/transfers/[id]',
        params: { id: 'tr-9' },
      });
    });
    // The refresh was started, just not waited on.
    await waitFor(() => {
      expect(api.fetchVariantPositions).toHaveBeenCalledWith('var-1', expect.anything());
    });

    // The detail opens on the POST's own record: cached, and not marked stale
    // by the invalidation that ran just before it.
    const key = inventoryKeys.transfer('company-a', 'tr-9');
    expect(queryClient.getQueryData(key)).toEqual(twoLineResult().transfer);
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
  });

  it('warns that an earlier attempt was recorded when the server says the key is spent', async () => {
    // The first send timed out but committed. The person changed a quantity and
    // sent again under the same key, which the server rightly refuses. "Nothing
    // was moved" would be false: stock moved, once.
    signedIn(MANAGER);
    api.stockTransferBatch
      .mockRejectedValueOnce(new ApiError('timed out', { code: 'TIMEOUT' }))
      .mockRejectedValueOnce(
        new ApiError('Idempotency key reuse', { code: 'IDEMPOTENCY_KEY_REUSED', status: 409 }),
      )
      .mockResolvedValueOnce(twoLineResult());

    await renderWithProviders(<NewTransferScreen />);
    await addBothItems();
    const size9 = 'Quantity for Nike Air Max · 9 · Black · BIG';
    const size10 = 'Quantity for Nike Air Max · 10 · Black · BIG';
    await fireEvent.changeText(screen.getByLabelText(size9), '4');
    await fireEvent.changeText(screen.getByLabelText(size10), '2');
    await fireEvent.press(screen.getByRole('button', { name: 'Transfer items' }));
    expect(await screen.findByText("Couldn't confirm the transfer")).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText(size10), '3');
    await fireEvent.press(screen.getByRole('button', { name: 'Transfer items' }));

    expect(await screen.findByText(/already recorded before the connection dropped/)).toBeTruthy();
    expect(screen.queryByText(/Nothing was moved/)).toBeNull();

    const keys = (): string[] =>
      api.stockTransferBatch.mock.calls.map(
        (call) => (call[0] as { idempotencyKey: string }).idempotencyKey,
      );
    expect(keys()[1]).toBe(keys()[0]);

    // An edit does not undo the earlier transfer, so it does not clear the warning.
    await fireEvent.changeText(screen.getByLabelText(size10), '2');
    expect(screen.getByText(/already recorded before the connection dropped/)).toBeTruthy();

    // Checked, and a second transfer really is wanted: it goes under its own key.
    await fireEvent.press(screen.getByRole('button', { name: 'Send as a new transfer' }));
    await waitFor(() => {
      expect(screen.queryByText(/already recorded/)).toBeNull();
    });
    await fireEvent.press(screen.getByRole('button', { name: 'Transfer items' }));

    await waitFor(() => {
      expect(api.stockTransferBatch).toHaveBeenCalledTimes(3);
    });
    expect(keys()[2]).not.toBe(keys()[1]);
    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith({
        pathname: '/inventory/transfers/[id]',
        params: { id: 'tr-9' },
      });
    });
  });

  it('opens the transfers list from that warning, and refreshes what it shows', async () => {
    signedIn(MANAGER);
    api.stockTransferBatch.mockRejectedValue(
      new ApiError('Idempotency key reuse', { code: 'IDEMPOTENCY_KEY_REUSED', status: 409 }),
    );
    const queryClient = keepingQueryClient();
    // A list fetched before the earlier attempt landed, and so missing it.
    const listKey = inventoryKeys.transfers('company-a', { variantId: null });
    queryClient.setQueryData(listKey, { pages: [], pageParams: [] });

    await renderWithProviders(<NewTransferScreen />, { queryClient });
    await addBothItems();
    await fireEvent.changeText(screen.getAllByLabelText(/^Quantity for/)[0]!, '4');
    await fireEvent.changeText(screen.getAllByLabelText(/^Quantity for/)[1]!, '2');
    await waitFor(() => {
      expect(screen.getAllByText('36 at Godown')).toHaveLength(2);
    });
    api.fetchVariantPositions.mockClear();
    await fireEvent.press(screen.getByRole('button', { name: 'Transfer items' }));

    await fireEvent.press(await screen.findByRole('button', { name: 'Open transfers' }));
    expect(mockDismissTo).toHaveBeenCalledWith('/inventory/transfers');
    expect(mockReplace).not.toHaveBeenCalled();

    // Stock moved and a transfer was numbered without this device hearing of
    // it: the list is refetched when it opens, and both lines ask again.
    expect(queryClient.getQueryState(listKey)?.isInvalidated).toBe(true);
    await waitFor(() => {
      expect(api.fetchVariantPositions).toHaveBeenCalledWith('var-1', expect.anything());
      expect(api.fetchVariantPositions).toHaveBeenCalledWith('var-2', expect.anything());
    });
  });

  it('borrows the purchasing picker with transfer wording', async () => {
    // Not "On order", and no talk of purchase orders on an empty catalog.
    signedIn(MANAGER);

    await renderWithProviders(<NewTransferScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Add item' }));

    expect(mockPickerWording).toEqual({ addedLabel: 'Added' });
  });

  it('goes to the transfers list when opened from a link, with nothing to go back to', async () => {
    signedIn(MANAGER);
    mockCanGoBack = false;

    await renderWithProviders(<NewTransferScreen />);
    await fireEvent.press(screen.getByLabelText('Go back'));

    expect(mockBack).not.toHaveBeenCalled();
    expect(mockReplace).toHaveBeenCalledWith('/inventory/transfers');
  });
});
