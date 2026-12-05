/**
 * Phase 13 on screen: the position detail, the grouped history, and the
 * stale-count review.
 *
 * Real screens, real query layer, real design system; only the HTTP transport is
 * mocked. The assertions are about what a person at a shelf can see and do —
 * not about which components rendered.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react-native';

import InventoryDetailScreen from '@/app/(app)/inventory/[id]';
import MovementHistoryScreen from '@/app/(app)/inventory/movements';
import StockOperationScreen from '@/app/(app)/inventory/operation';
import { ApiError } from '@/lib/api';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { Inventory, InventoryDetail, Movement } from './types';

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
  fetchInventoryDetail: jest.fn(),
  fetchLowStock: jest.fn(),
  fetchMovements: jest.fn(),
  fetchPositionMovements: jest.fn(),
  fetchVariantPositions: jest.fn(),
  updateReorderSettings: jest.fn(),
  stockIn: jest.fn(),
  stockOut: jest.fn(),
  stockReturn: jest.fn(),
  stockAdjust: jest.fn(),
  stockTransfer: jest.fn(),
}));

type ApiMocks = Record<
  | 'fetchInventoryDetail'
  | 'fetchMovements'
  | 'fetchPositionMovements'
  | 'fetchVariantPositions'
  | 'stockAdjust'
  | 'stockOut',
  jest.Mock
>;

const api = jest.requireMock('@/features/inventory/api') as ApiMocks;
const allMocks = Object.values(jest.requireMock('@/features/inventory/api') as Record<string, jest.Mock>);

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
    quantity: 12,
    product: PRODUCT,
    updatedAt: '2026-08-24T09:00:00.000Z',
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
    idempotencyKey: 'in-000001',
    performedBy: { id: 'user-1', name: 'Ada Lovelace' },
    createdAt: '2026-08-24T09:00:00.000Z',
    product: PRODUCT,
    ...overrides,
  };
}

function transferLegs(key: string, quantity = 5): [Movement, Movement] {
  return [
    movement({
      id: `${key}-out`,
      type: 'TRANSFER_OUT',
      quantity,
      location: 'SHOP',
      counterpartLocation: 'GODOWN',
      inventoryBefore: 12,
      inventoryAfter: 12 - quantity,
      idempotencyKey: key,
    }),
    movement({
      id: `${key}-in`,
      type: 'TRANSFER_IN',
      quantity,
      location: 'GODOWN',
      counterpartLocation: 'SHOP',
      inventoryBefore: 36,
      inventoryAfter: 36 + quantity,
      idempotencyKey: key,
    }),
  ];
}

function detail(overrides: Partial<InventoryDetail> = {}): InventoryDetail {
  return { inventory: position(), recentMovements: [movement()], ...overrides };
}

function page<T>(rows: T[], total = rows.length) {
  return { items: rows, meta: { page: 1, limit: 25, total, totalPages: 1, hasMore: false } };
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

const STAFF = [
  'inventory:read',
  'inventory:history',
  'inventory:stock_in',
  'inventory:stock_out',
];

const MANAGER = [
  ...STAFF,
  'inventory:adjust',
  'inventory:transfer',
  'inventory:return',
  'inventory:reorder_settings',
  'purchase:create',
];

beforeEach(() => {
  for (const mock of allMocks) mock.mockReset();
  mockPush.mockReset();
  mockReplace.mockReset();
  mockBack.mockReset();
  mockParams = { id: 'inv-shop' };

  api.fetchInventoryDetail.mockResolvedValue(detail());
  api.fetchVariantPositions.mockResolvedValue([
    position(),
    position({ id: 'inv-godown', location: 'GODOWN', quantity: 36 }),
  ]);
  api.fetchMovements.mockResolvedValue(page([movement()]));
  api.fetchPositionMovements.mockResolvedValue(page([movement()]));
});

/* ========================================================================== */
/* Multi-location view                                                        */
/* ========================================================================== */

describe('all locations, on the position screen', () => {
  it('shows every location and the total', async () => {
    signedIn(STAFF);

    await renderWithProviders(<InventoryDetailScreen />);
    await screen.findByText('ALL LOCATIONS');

    expect(screen.getByText('Godown')).toBeTruthy();
    expect(screen.getByText('36')).toBeTruthy();
    // The question that follows "how many at the Shop?" every time.
    expect(screen.getByText('Total')).toBeTruthy();
    expect(screen.getByText('48')).toBeTruthy();
  });

  it('opens another location from the list', async () => {
    signedIn(STAFF);

    await renderWithProviders(<InventoryDetailScreen />);
    await fireEvent.press(await screen.findByLabelText('Godown, 36 units'));

    expect(mockPush).toHaveBeenCalledWith('/inventory/inv-godown');
  });

  it('does not offer to navigate to the position already open', async () => {
    signedIn(STAFF);

    await renderWithProviders(<InventoryDetailScreen />);
    await screen.findByText('ALL LOCATIONS');

    // A row that navigates to the screen you are on is a dead end wearing a
    // button's clothes.
    expect(screen.queryByLabelText('Shop, 12 units')).toBeNull();
  });

  it('renders the position without waiting for the other locations', async () => {
    // A slow second request must not blank the number somebody came to read.
    signedIn(STAFF);
    api.fetchVariantPositions.mockReturnValue(new Promise(() => undefined));

    await renderWithProviders(<InventoryDetailScreen />);

    expect(await screen.findByText('units on hand')).toBeTruthy();
    expect(screen.queryByText('ALL LOCATIONS')).toBeNull();
  });
});

/* ========================================================================== */
/* Action hierarchy                                                           */
/* ========================================================================== */

describe('quick actions', () => {
  it('gives STAFF the two everyday operations and nothing supervisory', async () => {
    signedIn(STAFF);

    await renderWithProviders(<InventoryDetailScreen />);
    await screen.findByText('ACTIONS');

    expect(screen.getByLabelText('Stock in')).toBeTruthy();
    expect(screen.getByLabelText('Stock out')).toBeTruthy();
    // Hidden because the server would refuse them, not instead of the server
    // refusing them.
    expect(screen.queryByLabelText('Transfer')).toBeNull();
    expect(screen.queryByLabelText('Adjustment')).toBeNull();
  });

  it('gives a MANAGER the supervisory ones too', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<InventoryDetailScreen />);
    await screen.findByText('ACTIONS');

    expect(screen.getByLabelText('Transfer')).toBeTruthy();
    expect(screen.getByLabelText('Adjustment')).toBeTruthy();
    expect(screen.getByLabelText('Customer return')).toBeTruthy();
  });

  it('opens the operation form with the position already chosen', async () => {
    signedIn(STAFF);

    await renderWithProviders(<InventoryDetailScreen />);
    await fireEvent.press(await screen.findByLabelText('Stock out'));

    // The variant and location are known, so the form only has to ask for a
    // quantity.
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/operation',
      params: { kind: 'stock-out', variantId: 'var-1', location: 'SHOP' },
    });
  });

  it('shows nothing at all to somebody who may only read', async () => {
    signedIn(['inventory:read']);

    await renderWithProviders(<InventoryDetailScreen />);
    await screen.findByText('units on hand');

    expect(screen.queryByText('ACTIONS')).toBeNull();
  });
});

/* ========================================================================== */
/* Replenishment shortcut                                                     */
/* ========================================================================== */

describe('creating a purchase order from a low position', () => {
  it('is offered only when the position needs attention', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<InventoryDetailScreen />);
    await screen.findByText('units on hand');

    // A healthy position has nothing to reorder.
    expect(screen.queryByLabelText('Create purchase order')).toBeNull();
  });

  it('prefills the variant and the suggested quantity, and submits nothing', async () => {
    signedIn(MANAGER);
    api.fetchInventoryDetail.mockResolvedValue(
      detail({
        inventory: position({
          quantity: 4,
          stockState: 'LOW',
          reorderPoint: 20,
          reorderTarget: 50,
          suggestedReplenishment: 46,
        }),
      }),
    );

    await renderWithProviders(<InventoryDetailScreen />);
    await fireEvent.press(await screen.findByLabelText('Create purchase order'));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/purchases/new',
      params: expect.objectContaining({
        variantId: 'var-1',
        // The order form reads the variant's price, size and colour from here.
        productId: 'prod-1',
        // The SERVER's suggestion. Never a number this screen invented.
        quantity: '46',
      }),
    });
  });

  it('leaves the quantity blank rather than guessing one', async () => {
    signedIn(MANAGER);
    api.fetchInventoryDetail.mockResolvedValue(
      detail({
        inventory: position({ quantity: 0, stockState: 'OUT_OF_STOCK', reorderPoint: 20 }),
      }),
    );

    await renderWithProviders(<InventoryDetailScreen />);
    await fireEvent.press(await screen.findByLabelText('Create purchase order'));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/purchases/new',
      params: expect.objectContaining({ quantity: '' }),
    });
  });

  it('is hidden from somebody who may not raise orders', async () => {
    signedIn(STAFF);
    api.fetchInventoryDetail.mockResolvedValue(
      detail({ inventory: position({ quantity: 4, stockState: 'LOW', reorderPoint: 20 }) }),
    );

    await renderWithProviders(<InventoryDetailScreen />);
    await screen.findByText('units on hand');

    expect(screen.queryByLabelText('Create purchase order')).toBeNull();
  });
});

/* ========================================================================== */
/* Grouped movement history                                                   */
/* ========================================================================== */

describe('movement history', () => {
  it('shows a transfer as one operation, not two', async () => {
    signedIn(STAFF);
    mockParams = {};
    api.fetchMovements.mockResolvedValue(page(transferLegs('xfer-1', 5)));

    await renderWithProviders(<MovementHistoryScreen />);

    // One row, one quantity. Two rows reading "-5" and "+5" invite the reading
    // that ten units were involved, and that is the thing being prevented.
    //
    // Asserted on the DELTAS rather than on the type labels: "Transfer out" is
    // also the caption of a filter chip above the list, which legitimately
    // stays on screen.
    const rows = await screen.findAllByText('Transfer');
    expect(rows).toHaveLength(1);
    expect(screen.getByText('Shop → Godown')).toBeTruthy();
    expect(screen.queryByText('-5')).toBeNull();
    expect(screen.queryByText('+5')).toBeNull();
  });

  it('shows both running balances on the grouped row', async () => {
    signedIn(STAFF);
    mockParams = {};
    api.fetchMovements.mockResolvedValue(page(transferLegs('xfer-2', 5)));

    await renderWithProviders(<MovementHistoryScreen />);

    // What somebody reconciling actually wants, and what a single leg cannot
    // show: where each end stood before and after.
    expect(await screen.findByText('Shop 12 → 7 · Godown 36 → 41')).toBeTruthy();
  });

  it('shows a lone leg rather than hiding it', async () => {
    signedIn(STAFF);
    mockParams = {};
    const [out] = transferLegs('xfer-3');
    api.fetchMovements.mockResolvedValue(page([out]));

    await renderWithProviders(<MovementHistoryScreen />);

    /*
     * A page boundary or a position-scoped feed can legitimately contain one
     * leg. It is still a true entry.
     *
     * Asserted on the per-leg DELTA rather than the type caption: "Transfer
     * out" is also a filter chip above the feed, and an unscoped text query
     * matches both — which `findBy` reports as a timeout rather than as the
     * ambiguity it is.
     */
    expect(await screen.findByText('-5')).toBeTruthy();
  });

  it('asks the server for a date range rather than filtering on the client', async () => {
    signedIn(STAFF);
    mockParams = {};

    await renderWithProviders(<MovementHistoryScreen />);
    await screen.findByText('Movement history');

    await fireEvent.press(screen.getByLabelText('7 days'));

    await waitFor(() => {
      const last = api.fetchMovements.mock.calls.at(-1)?.[0] as { from?: string | null };
      expect(typeof last?.from).toBe('string');
    });
  });

  it('sends no bound for "all time"', async () => {
    signedIn(STAFF);
    mockParams = {};

    await renderWithProviders(<MovementHistoryScreen />);
    await screen.findByText('Movement history');

    const first = api.fetchMovements.mock.calls[0]?.[0] as { from?: string | null };
    expect(first?.from).toBeNull();
  });

  it('offers to clear a date filter, since it is not visible as text', async () => {
    signedIn(STAFF);
    mockParams = {};

    await renderWithProviders(<MovementHistoryScreen />);
    await screen.findByText('Movement history');
    await fireEvent.press(screen.getByLabelText('7 days'));

    expect(await screen.findByLabelText('Clear filters')).toBeTruthy();
  });

  it('names the actor and the time on every row', async () => {
    // An audit trail whose rows do not say who is a pretty list.
    signedIn(STAFF);
    mockParams = {};

    await renderWithProviders(<MovementHistoryScreen />);

    expect(await screen.findByText(/Ada Lovelace/)).toBeTruthy();
  });
});

/* ========================================================================== */
/* The stale-count review                                                     */
/* ========================================================================== */

describe('a count refused because the shelf moved', () => {
  function conflict(): ApiError {
    return new ApiError('The stock changed while you were counting. Reload and count again.', {
      code: 'INVENTORY_CONFLICT',
      status: 409,
      details: [
        {
          field: 'physicalQuantity',
          constraints: ['expected 12', 'current 8', 'counted 11', 'location SHOP'],
        },
      ],
    });
  }

  async function openAdjustment(): Promise<void> {
    signedIn(MANAGER);
    mockParams = { kind: 'adjustment', variantId: 'var-1', location: 'SHOP' };

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByLabelText('Counted quantity');
  }

  it('lays out all three figures instead of a bare apology', async () => {
    api.stockAdjust.mockRejectedValue(conflict());
    await openAdjustment();

    await fireEvent.changeText(screen.getByLabelText('Counted quantity'), '11');
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Cycle count');
    await fireEvent.press(screen.getByLabelText('Save count'));

    expect(await screen.findByText('Stock changed while you were counting')).toBeTruthy();

    // Each figure read as one labelled row — see the panel's own note. Targeted
    // by label rather than by bare text, because "12" also appears elsewhere on
    // the form and a loose match would pass for the wrong reason.
    expect(screen.getByLabelText('Shown when you started: 12')).toBeTruthy();
    expect(screen.getByLabelText('Current stock: 8')).toBeTruthy();
    expect(screen.getByLabelText('You counted: 11')).toBeTruthy();
  });

  it('offers no way to apply the count anyway', async () => {
    /*
     * THE POINT OF THE COMPARE-AND-SET. An "apply anyway" button would let
     * somebody overwrite a newer quantity with a count taken before it — the
     * exact silent data loss the guard exists to prevent.
     */
    api.stockAdjust.mockRejectedValue(conflict());
    await openAdjustment();

    await fireEvent.changeText(screen.getByLabelText('Counted quantity'), '11');
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Cycle count');
    await fireEvent.press(screen.getByLabelText('Save count'));
    await screen.findByText('Stock changed while you were counting');

    expect(screen.queryByLabelText(/apply anyway/i)).toBeNull();
    expect(screen.queryByLabelText(/overwrite/i)).toBeNull();
    expect(screen.queryByLabelText(/force/i)).toBeNull();
  });

  it('says plainly that nothing was changed', async () => {
    api.stockAdjust.mockRejectedValue(conflict());
    await openAdjustment();

    await fireEvent.changeText(screen.getByLabelText('Counted quantity'), '11');
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Cycle count');
    await fireEvent.press(screen.getByLabelText('Save count'));

    expect(await screen.findByText(/Nothing was changed/)).toBeTruthy();
  });

  it('refetches the current stock when asked to reload', async () => {
    api.stockAdjust.mockRejectedValue(conflict());
    await openAdjustment();

    await fireEvent.changeText(screen.getByLabelText('Counted quantity'), '11');
    await fireEvent.changeText(screen.getByLabelText('Reason'), 'Cycle count');
    await fireEvent.press(screen.getByLabelText('Save count'));
    await screen.findByText('Stock changed while you were counting');

    const before = api.fetchVariantPositions.mock.calls.length;
    await fireEvent.press(screen.getByLabelText('Reload current stock'));

    await waitFor(() => {
      expect(api.fetchVariantPositions.mock.calls.length).toBeGreaterThan(before);
    });
    // And the panel goes with the figures it described.
    await waitFor(() => {
      expect(screen.queryByText('Stock changed while you were counting')).toBeNull();
    });
  });
});

/* ========================================================================== */
/* Insufficient stock                                                         */
/* ========================================================================== */

describe('a stock-out larger than the shelf holds', () => {
  it('says how many there are and how many were asked for', async () => {
    signedIn(STAFF);
    mockParams = { kind: 'stock-out', variantId: 'var-1', location: 'SHOP' };
    api.stockOut.mockRejectedValue(
      new ApiError('Only 4 available at Shop.', {
        code: 'INSUFFICIENT_STOCK',
        status: 409,
        details: [
          {
            field: 'quantity',
            constraints: ['requested 30', 'available 4', 'location SHOP'],
          },
        ],
      }),
    );

    await renderWithProviders(<StockOperationScreen />);
    await screen.findByLabelText('Quantity issued');

    await fireEvent.changeText(screen.getByLabelText('Quantity issued'), '30');
    await fireEvent.press(screen.getByLabelText('Remove stock'));

    // Not "Something went wrong". The sentence tells somebody what to do next.
    const message = await screen.findByText(/Only 4 units available at Shop/);
    expect(message).toBeTruthy();
    expect(within(message).queryByText(/went wrong/i)).toBeNull();
  });
});
