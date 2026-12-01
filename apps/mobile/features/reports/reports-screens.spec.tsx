/**
 * The dashboard and the report screens.
 *
 * The real screens are rendered with the real design system and the real query
 * layer; only the HTTP transport is mocked. So a pass here means the screen
 * somebody actually opens works.
 *
 * The tests that matter most are the ones about HONESTY: that a section the
 * caller may not see is absent rather than zeroed, that a period with no trading
 * says so instead of drawing an empty chart, that one failing section does not
 * blank the others, and that a walk-in sale is never rendered as a customer.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import DashboardScreen from '@/app/(app)/(tabs)/index';
import ActivityReportScreen from '@/app/(app)/reports/activity';
import CustomerReportScreen from '@/app/(app)/reports/customers';
import InventoryReportScreen from '@/app/(app)/reports/inventory';
import ProductReportScreen from '@/app/(app)/reports/products';
import PurchaseReportScreen from '@/app/(app)/reports/purchases';
import SalesReportScreen from '@/app/(app)/reports/sales';
import { ApiError } from '@/lib/api';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    replace: mockReplace,
    back: mockBack,
    canGoBack: () => true,
  }),
  useLocalSearchParams: () => ({}),
}));

jest.mock('@/features/reports/api', () => ({
  fetchDashboard: jest.fn(),
  fetchSalesSummary: jest.fn(),
  fetchSalesTrend: jest.fn(),
  fetchPurchaseSummary: jest.fn(),
  fetchPurchaseTrend: jest.fn(),
  fetchOverviewTrend: jest.fn(),
  fetchTopProducts: jest.fn(),
  fetchTopCustomers: jest.fn(),
  fetchInventorySummary: jest.fn(),
  fetchTopStocked: jest.fn(),
  fetchMovementSummary: jest.fn(),
  fetchMovementTrend: jest.fn(),
  fetchProductSummary: jest.fn(),
  fetchCustomerSummary: jest.fn(),
  fetchActivity: jest.fn(),
}));

type ReportsApi = Record<string, jest.Mock>;

const api = jest.requireMock('@/features/reports/api') as Record<
  | 'fetchDashboard'
  | 'fetchSalesSummary'
  | 'fetchSalesTrend'
  | 'fetchPurchaseSummary'
  | 'fetchPurchaseTrend'
  | 'fetchOverviewTrend'
  | 'fetchTopProducts'
  | 'fetchTopCustomers'
  | 'fetchInventorySummary'
  | 'fetchTopStocked'
  | 'fetchMovementSummary'
  | 'fetchMovementTrend'
  | 'fetchProductSummary'
  | 'fetchCustomerSummary'
  | 'fetchActivity',
  jest.Mock
> &
  ReportsApi;

/* ------------------------------------------------------------------------- */
/* Fixtures — the same controlled figures the backend suite asserts on         */
/* ------------------------------------------------------------------------- */

const PERIOD = { from: '2026-07-26T00:00:00.000Z', to: '2026-08-26T00:00:00.000Z', tzOffsetMinutes: 330 };

const SALES_KPI = {
  fulfilledOrders: 3,
  unitsSold: 10,
  salesSubtotalPaise: 600000,
  averageOrderValuePaise: 200000,
  returnedOrders: 1,
  returnedUnits: 4,
  returnedSubtotalPaise: 100000,
  salesAfterReturnsPaise: 500000,
  walkInOrders: 1,
};

const PURCHASE_KPI = {
  ordered: { orders: 1, units: 15, subtotalPaise: 350000 },
  received: { receipts: 1, units: 6, subtotalPaise: 120000, averageReceiptValuePaise: 120000 },
};

const INVENTORY_SUMMARY = {
  positions: 4,
  totalUnits: 250,
  byLocation: [
    { location: 'SHOP' as const, positions: 2, units: 194, percentage: 77.6 },
    { location: 'GODOWN' as const, positions: 2, units: 56, percentage: 22.4 },
  ],
  zeroStockPositions: 0,
  variantsWithStock: 3,
  // Phase 12 reorder health. The transport is mocked here, so the schema's
  // defaults never run — the fixture has to carry them itself.
  lowStockPositions: 1,
  outOfStockPositions: 0,
  reorderPolicyPositions: 3,
};

const PRODUCT_KPI = {
  activeProducts: 1,
  activeVariants: 3,
  productsWithStock: 1,
  productsWithoutStock: 0,
  newProducts: 1,
};

const CUSTOMER_KPI = {
  activeCustomers: 2,
  newCustomers: 2,
  customersWithPurchases: 2,
  walkInOrders: 1,
  walkInSubtotalPaise: 100000,
};

function comparison(current: number, previous: number, changePercent: number | null) {
  return { current, previous, changePercent };
}

function dashboard(overrides: Record<string, unknown> = {}) {
  return {
    period: PERIOD,
    comparedTo: { ...PERIOD, from: '2026-06-26T00:00:00.000Z', to: '2026-07-26T00:00:00.000Z' },
    generatedAt: new Date().toISOString(),
    sales: {
      kpi: SALES_KPI,
      orders: comparison(3, 0, null),
      // No baseline: the previous period had nothing to compare against.
      subtotalPaise: comparison(600000, 0, null),
      units: comparison(10, 8, 25),
    },
    purchases: {
      kpi: PURCHASE_KPI,
      receivedUnits: comparison(6, 4, 50),
      receivedSubtotalPaise: comparison(120000, 100000, 20),
    },
    inventory: INVENTORY_SUMMARY,
    products: PRODUCT_KPI,
    customers: CUSTOMER_KPI,
    ...overrides,
  };
}

function trendPoints(values: number[]) {
  return values.map((value, index) => ({
    bucketStart: new Date(2026, 7, index + 1).toISOString(),
    orders: value === 0 ? 0 : 1,
    units: value === 0 ? 0 : 2,
    salesSubtotalPaise: value,
  }));
}

function salesTrend(values = [0, 200000, 0, 400000]) {
  return { period: PERIOD, bucket: 'DAY' as const, points: trendPoints(values) };
}

function purchaseTrend() {
  return {
    period: PERIOD,
    bucket: 'DAY' as const,
    points: [
      { bucketStart: new Date(2026, 7, 1).toISOString(), receipts: 1, units: 6, purchaseSubtotalPaise: 120000 },
    ],
  };
}

function overviewTrend() {
  return {
    period: PERIOD,
    bucket: 'DAY' as const,
    points: [
      {
        bucketStart: new Date(2026, 7, 1).toISOString(),
        salesSubtotalPaise: 600000,
        purchaseSubtotalPaise: 120000,
      },
    ],
  };
}

function topProducts(rows = [
  {
    productId: 'prod-1',
    variantId: null,
    articleNo: 'AIR-1024',
    articleName: 'Nike Air Max',
    unitsSold: 10,
    salesSubtotalPaise: 600000,
    unitsReturned: 4,
    netUnits: 6,
  },
]) {
  return { period: PERIOD, groupBy: 'product' as const, sortBy: 'units' as const, rows };
}

/** `phone` is optional on the wire, so the fixture must not infer it required. */
interface CustomerRowFixture {
  customerId: string;
  name: string;
  phone?: string;
  isActive: boolean;
  orders: number;
  unitsPurchased: number;
  salesSubtotalPaise: number;
}

function topCustomers(
  rows: CustomerRowFixture[] = [
    {
      customerId: 'cus-1',
      name: 'Priya Sharma',
      phone: '+91 98200 12345',
      isActive: true,
      orders: 1,
      unitsPurchased: 5,
      salesSubtotalPaise: 400000,
    },
  ],
) {
  return {
    period: PERIOD,
    sortBy: 'subtotal' as const,
    rows,
    walkInOrders: 1,
    walkInSubtotalPaise: 100000,
  };
}

function movementSummary() {
  return {
    period: PERIOD,
    rows: [
      { type: 'PURCHASE' as const, movements: 4, units: 256, netUnits: 256 },
      { type: 'SALE' as const, movements: 4, units: 10, netUnits: -10 },
      { type: 'TRANSFER_OUT' as const, movements: 0, units: 0, netUnits: 0 },
      { type: 'TRANSFER_IN' as const, movements: 0, units: 0, netUnits: 0 },
      { type: 'ADJUSTMENT' as const, movements: 0, units: 0, netUnits: 0 },
      { type: 'SALES_RETURN' as const, movements: 1, units: 4, netUnits: 4 },
      { type: 'PURCHASE_RETURN' as const, movements: 1, units: 3, netUnits: -3 },
    ],
    unitsReceived: 256,
    unitsIssued: 10,
    unitsReturned: 4,
    unitsReturnedToSupplier: 3,
    unitsTransferred: 0,
    netAdjustmentUnits: 0,
  };
}

function movementTrend() {
  return {
    period: PERIOD,
    bucket: 'DAY' as const,
    points: [
      { bucketStart: new Date(2026, 7, 1).toISOString(), received: 256, issued: 10, returned: 4, returnedToSupplier: 3, adjusted: 0 },
    ],
  };
}

function activityPage(items = [
  {
    id: 'sale-fulfilled:sale-1',
    type: 'SALE_FULFILLED' as const,
    at: new Date(2026, 7, 25, 10, 42).toISOString(),
    title: 'Sale SO-2026-000042 fulfilled',
    description: '5 units from Shop',
    referenceType: 'SALE' as const,
    referenceId: 'sale-1',
    performedBy: { id: 'user-1', name: 'Dhruw' },
    units: -5,
  },
  {
    id: 'movement:mv-1',
    type: 'STOCK_ADJUSTED' as const,
    at: new Date(2026, 7, 25, 9, 54).toISOString(),
    title: 'Stock adjusted',
    description: 'Nike Air Max — 2 units at Shop',
    referenceType: 'INVENTORY_MOVEMENT' as const,
    referenceId: null,
    performedBy: null,
    units: -2,
  },
]) {
  return {
    items,
    meta: { page: 1, limit: 20, total: items.length, totalPages: 1, hasMore: false },
  };
}

function page<T>(items: T[]) {
  return { items, meta: { page: 1, limit: 20, total: items.length, totalPages: 1, hasMore: false } };
}

function signedIn(permissions: readonly string[]): void {
  useAuthStore.setState({
    status: 'authenticated',
    user: {
      id: 'user-1',
      name: 'Dhruw Vaviya',
      email: 'dhruw@example.com',
      globalRole: 'MEMBER',
      isActive: true,
    },
  });
  useCompanyStore.setState({
    companies: [
      {
        company: { id: 'company-a', name: 'Stocker Dev', code: 'STOCKERDEV', isActive: true },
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

/** The operational half. STAFF sees stock and activity, not the takings. */
const STAFF = ['report:read', 'report:dashboard', 'report:inventory', 'report:activity'];

/** Everything. */
const MANAGER = [
  ...STAFF,
  'report:sales',
  'report:purchases',
  'report:products',
  'report:customers',
];

beforeEach(() => {
  mockPush.mockClear();
  mockReplace.mockClear();
  mockBack.mockClear();
  useCompanyStore.setState({
    companies: [],
    activeCompanyId: null,
    permissions: new Set<string>(),
  });
  for (const mock of Object.values(api)) mock.mockReset();

  api.fetchDashboard.mockResolvedValue(dashboard());
  api.fetchSalesSummary.mockResolvedValue(SALES_KPI);
  api.fetchSalesTrend.mockResolvedValue(salesTrend());
  api.fetchPurchaseSummary.mockResolvedValue(PURCHASE_KPI);
  api.fetchPurchaseTrend.mockResolvedValue(purchaseTrend());
  api.fetchOverviewTrend.mockResolvedValue(overviewTrend());
  api.fetchTopProducts.mockResolvedValue(topProducts());
  api.fetchTopCustomers.mockResolvedValue(topCustomers());
  api.fetchInventorySummary.mockResolvedValue(INVENTORY_SUMMARY);
  api.fetchTopStocked.mockResolvedValue([]);
  api.fetchMovementSummary.mockResolvedValue(movementSummary());
  api.fetchMovementTrend.mockResolvedValue(movementTrend());
  api.fetchProductSummary.mockResolvedValue(PRODUCT_KPI);
  api.fetchCustomerSummary.mockResolvedValue(CUSTOMER_KPI);
  api.fetchActivity.mockResolvedValue(activityPage());
});

/* ========================================================================= */
/* Dashboard                                                                 */
/* ========================================================================= */

describe('DashboardScreen', () => {
  it('greets the user and names the company', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<DashboardScreen />);

    expect(await screen.findByText('Stocker Dev')).toBeTruthy();
    expect(screen.getByText(/Good (morning|afternoon|evening), Dhruw/)).toBeTruthy();
  });

  it('shows the key figures', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<DashboardScreen />);

    // The chart's axis repeats the peak value, so the KPI figure is not unique
    // on the screen. Its presence is what matters, not its uniqueness.
    expect((await screen.findAllByText('₹6K')).length).toBeGreaterThan(0);
    expect(screen.getByText('3 fulfilled')).toBeTruthy();
    expect(screen.getAllByText('250').length).toBeGreaterThan(0);
  });

  it('OMITS the commercial sections for staff rather than zeroing them', async () => {
    // The server sends no `sales` key at all. A zeroed card would tell a
    // shop-floor user the company sold nothing today, which is a lie they
    // cannot detect.
    signedIn(STAFF);
    api.fetchDashboard.mockResolvedValue(
      dashboard({ sales: undefined, purchases: undefined, products: undefined, customers: undefined }),
    );

    await renderWithProviders(<DashboardScreen />);
    await screen.findByText('Stocker Dev');

    expect(screen.queryByText('Sales')).toBeNull();
    expect(screen.queryByText('Sales trend')).toBeNull();
    // What a shop floor legitimately sees.
    expect(await screen.findByText('Inventory')).toBeTruthy();
  });

  it('never asks for a report the caller may not see', async () => {
    signedIn(STAFF);
    api.fetchDashboard.mockResolvedValue(dashboard({ sales: undefined, purchases: undefined }));

    await renderWithProviders(<DashboardScreen />);
    await screen.findByText('Stocker Dev');

    // Not merely hidden at render time — never requested.
    expect(api.fetchSalesTrend).not.toHaveBeenCalled();
    expect(api.fetchTopProducts).not.toHaveBeenCalled();
  });

  it('says there is no baseline instead of inventing a percentage', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<DashboardScreen />);

    // `orders` compares 3 against 0, so `changePercent` is null.
    expect(await screen.findByText('No previous-period baseline')).toBeTruthy();
  });

  it('shows returns beside the sales figure, never subtracted into it', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<DashboardScreen />);

    expect(await screen.findByText('1 sale returned')).toBeTruthy();
    expect(screen.getByText(/sales after returns/)).toBeTruthy();
  });

  it('keeps other sections alive when one fails', async () => {
    // Section-level errors, not a blanked screen: throwing away four working
    // sections to report one broken one helps nobody.
    signedIn(MANAGER);
    api.fetchSalesTrend.mockRejectedValue(new ApiError('x', { code: 'INTERNAL_SERVER_ERROR' }));

    await renderWithProviders(<DashboardScreen />);

    expect(await screen.findByText('Sales trend unavailable')).toBeTruthy();
    // The stock summary beside it renders normally.
    expect(screen.getAllByText('250').length).toBeGreaterThan(0);
  });

  it('says a quiet period is quiet rather than drawing an empty chart', async () => {
    signedIn(MANAGER);
    api.fetchSalesTrend.mockResolvedValue(salesTrend([0, 0, 0, 0]));

    await renderWithProviders(<DashboardScreen />);

    expect(await screen.findByText('No sales yet')).toBeTruthy();
  });

  it('refetches with the new period when a preset is tapped', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<DashboardScreen />);
    await screen.findByText('Stocker Dev');

    const before = api.fetchDashboard.mock.calls.length;
    await fireEvent.press(screen.getByLabelText('Today'));

    await waitFor(() => {
      expect(api.fetchDashboard.mock.calls.length).toBeGreaterThan(before);
    });

    // The range is sent as two instants, not a preset name.
    const range = api.fetchDashboard.mock.calls.at(-1)?.[0] as { from: Date; to: Date };
    expect(range.to.getTime() - range.from.getTime()).toBe(86_400_000);
  });

  it('opens the related record from an activity row', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<DashboardScreen />);

    await fireEvent.press(await screen.findByLabelText(/Sale SO-2026-000042 fulfilled/));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/sales/[id]',
      params: { id: 'sale-1' },
    });
  });

  it('does not make a row a button when there is nowhere to go', async () => {
    // A bare ledger entry has no screen of its own. A row that navigated
    // nowhere would be worse than one that plainly does not navigate.
    signedIn(MANAGER);
    await renderWithProviders(<DashboardScreen />);

    // Awaits the ROW, not the header — the header renders before any query
    // resolves, so asserting on the feed straight after it is a race.
    expect(await screen.findByText('Stock adjusted')).toBeTruthy();
    // Present as text, absent as a button: there is no screen that opens a bare
    // ledger entry, and a row that navigated nowhere would be worse.
    expect(screen.queryByLabelText(/Stock adjusted/)).toBeNull();
  });

  it('offers only the report links the caller may open', async () => {
    signedIn(STAFF);
    api.fetchDashboard.mockResolvedValue(dashboard({ sales: undefined, purchases: undefined, products: undefined, customers: undefined }));

    await renderWithProviders(<DashboardScreen />);
    await screen.findByText('Stocker Dev');

    expect(screen.getByLabelText('Inventory report')).toBeTruthy();
    expect(screen.queryByLabelText('Sales report')).toBeNull();
    expect(screen.queryByLabelText('Customer report')).toBeNull();
  });

  it('leads with products and low stock, each opening its own screen', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<DashboardScreen />);

    await fireEvent.press(await screen.findByLabelText(/^Active products: 1/));
    expect(mockPush).toHaveBeenCalledWith('/products');

    // One low, none out: a warning to act on, not a failure.
    await fireEvent.press(screen.getByLabelText(/^Low stock alerts: 1/));
    expect(mockPush).toHaveBeenCalledWith('/inventory/low-stock');
    expect(screen.getByText('Need restocking')).toBeTruthy();
  });

  it('says no min stock is set rather than showing a reassuring zero', async () => {
    signedIn(MANAGER);
    api.fetchDashboard.mockResolvedValue(
      dashboard({
        inventory: {
          ...INVENTORY_SUMMARY,
          lowStockPositions: 0,
          outOfStockPositions: 0,
          reorderPolicyPositions: 0,
        },
      }),
    );

    await renderWithProviders(<DashboardScreen />);

    expect(await screen.findByText('No min stock set yet')).toBeTruthy();
    expect(screen.getByLabelText(/^Low stock alerts: —/)).toBeTruthy();
  });

  it('counts out of stock as an alert, and says how many are out', async () => {
    signedIn(MANAGER);
    api.fetchDashboard.mockResolvedValue(
      dashboard({
        inventory: { ...INVENTORY_SUMMARY, lowStockPositions: 1, outOfStockPositions: 2 },
      }),
    );

    await renderWithProviders(<DashboardScreen />);

    expect(await screen.findByLabelText(/^Low stock alerts: 3/)).toBeTruthy();
    expect(screen.getByText('2 out of stock')).toBeTruthy();
    // The detail is spoken too: "3" alone would not say that two are empty.
    expect(screen.getByLabelText('Low stock alerts: 3, 2 out of stock')).toBeTruthy();
  });

  it('shows a real zero when min stock is set and nothing is under it', async () => {
    signedIn(MANAGER);
    api.fetchDashboard.mockResolvedValue(
      dashboard({
        inventory: {
          ...INVENTORY_SUMMARY,
          lowStockPositions: 0,
          outOfStockPositions: 0,
          reorderPolicyPositions: 3,
        },
      }),
    );

    await renderWithProviders(<DashboardScreen />);

    expect(await screen.findByLabelText(/^Low stock alerts: 0/)).toBeTruthy();
    expect(screen.getByText('Nothing running low')).toBeTruthy();
  });

  it('puts products and low stock ahead of the sales figures', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<DashboardScreen />);
    await screen.findByLabelText(/^Sales:/);

    // Tree order is the order a screen reader walks, and the order on screen.
    const buttons = screen.getAllByRole('button');
    const indexOf = (name: RegExp): number => buttons.indexOf(screen.getByRole('button', { name }));

    const products = indexOf(/^Active products:/);
    const lowStock = indexOf(/^Low stock alerts:/);
    const sales = indexOf(/^Sales:/);

    expect(products).toBeGreaterThanOrEqual(0);
    expect(lowStock).toBeGreaterThanOrEqual(0);
    expect(products).toBeLessThan(sales);
    expect(lowStock).toBeLessThan(sales);
  });

  it('reads a card in full: the figure, its detail, then the comparison', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<DashboardScreen />);

    expect(
      await screen.findByLabelText('Sales: ₹6K, 3 fulfilled, No previous-period baseline'),
    ).toBeTruthy();
  });

  it('omits the products card when the caller may not see the catalog figures', async () => {
    signedIn(STAFF);
    api.fetchDashboard.mockResolvedValue(
      dashboard({ sales: undefined, purchases: undefined, products: undefined, customers: undefined }),
    );

    await renderWithProviders(<DashboardScreen />);
    await screen.findByLabelText(/^Low stock alerts:/);

    expect(screen.queryByLabelText(/^Active products:/)).toBeNull();
  });
});

/* ========================================================================= */
/* Sales report                                                              */
/* ========================================================================= */

describe('SalesReportScreen', () => {
  it('shows gross, returns and the netted figure under its own name', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<SalesReportScreen />);

    expect((await screen.findAllByText('₹6K')).length).toBeGreaterThan(0);
    expect(screen.getByText('Sales after returns')).toBeTruthy();
    expect(screen.getByText('₹5,000')).toBeTruthy();
    // Nothing is called revenue or profit.
    expect(screen.queryByText(/revenue/i)).toBeNull();
    expect(screen.queryByText(/profit/i)).toBeNull();
  });

  it('shows the returns column on a product ranking rather than netting it', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<SalesReportScreen />);

    expect(await screen.findByText('10 sold')).toBeTruthy();
    expect(screen.getByText('4 returned')).toBeTruthy();
  });

  it('accounts for walk-in sales the ranking cannot include', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<SalesReportScreen />);

    expect(await screen.findByText('1 walk-in sale')).toBeTruthy();
    expect(screen.getByText(/excluded from the ranking/)).toBeTruthy();
  });

  it('opens a customer from the ranking', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<SalesReportScreen />);

    await fireEvent.press(await screen.findByLabelText(/Priya Sharma/));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/customers/[id]',
      params: { id: 'cus-1' },
    });
  });
});

/* ========================================================================= */
/* Purchase report                                                           */
/* ========================================================================= */

describe('PurchaseReportScreen', () => {
  it('keeps ordered and received apart and says why they differ', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<PurchaseReportScreen />);

    // Awaits CONTENT, not a heading. `ReportSection` renders its title straight
    // away and fills in underneath, so waiting on "Received" would resolve
    // before the figures had arrived.
    expect(await screen.findByText(/never added together/)).toBeTruthy();
    expect(screen.getByText('Received')).toBeTruthy();
    expect(screen.getByText('Ordered')).toBeTruthy();
    expect(screen.getByText('Order value')).toBeTruthy();
  });

  it('states that the gap between sales and purchases is NOT profit', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<PurchaseReportScreen />);

    expect(await screen.findByText(/is not profit/)).toBeTruthy();
  });
});

/* ========================================================================= */
/* Inventory report                                                          */
/* ========================================================================= */

describe('InventoryReportScreen', () => {
  it('separates current stock from what moved in the period', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<InventoryReportScreen />);

    expect(await screen.findByText('On the shelves now')).toBeTruthy();
    expect(screen.getByText(/Not affected by the period below/)).toBeTruthy();
    expect(screen.getByText('What moved')).toBeTruthy();
  });

  it('reports customer returns and returns to suppliers separately', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<InventoryReportScreen />);

    expect(await screen.findByText('Customer returns')).toBeTruthy();
    expect(screen.getByText('Returned to supplier')).toBeTruthy();
    expect(screen.getByText('Sales return')).toBeTruthy();
    expect(screen.getByText('Purchase return')).toBeTruthy();
  });

  it('shows the location split with figures that add up', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<InventoryReportScreen />);

    // Per-location positions AND units, from the server's own aggregation. The
    // bar above shows the shape; somebody planning a stock take needs numbers.
    expect(await screen.findByText('2 positions · 194 units')).toBeTruthy();
    expect(screen.getByText('2 positions · 56 units')).toBeTruthy();
    // 194 + 56. The total is the server's, not a sum computed on screen, and it
    // legitimately appears twice — in the distribution bar and as a KPI.
    expect(screen.getAllByText('250').length).toBeGreaterThan(0);
  });

  it('offers the two attention figures as a way into the low-stock list', async () => {
    // Every other figure on this screen reports a state; these two are a
    // to-do list, so they are the only ones that navigate.
    signedIn(MANAGER);
    await renderWithProviders(<InventoryReportScreen />);

    // Awaited on a figure, not on the section title: the title renders while
    // the summary is still loading, so anchoring there would assert against a
    // grid that has not arrived yet.
    expect(await screen.findByText('Watching 3')).toBeTruthy();
    expect(screen.getByText('Low stock')).toBeTruthy();
    expect(screen.getByText('Out of stock')).toBeTruthy();
  });

  it('says when nothing is being watched, rather than showing a reassuring zero', async () => {
    signedIn(MANAGER);
    api.fetchInventorySummary.mockResolvedValue({
      ...INVENTORY_SUMMARY,
      lowStockPositions: 0,
      reorderPolicyPositions: 0,
    });

    await renderWithProviders(<InventoryReportScreen />);

    expect(await screen.findByText('No reorder points set')).toBeTruthy();
  });

  it('counts a transfer once rather than at both ends', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<InventoryReportScreen />);

    expect(await screen.findByText('Counted once, not at both ends')).toBeTruthy();
  });

  it('reads a figure that leads nowhere as one element, in full', async () => {
    // Not a button, so the card is a plain View. Unless that View is one
    // accessible element, VoiceOver never reads its label and TalkBack reads
    // the label and then every line of the card again.
    signedIn(MANAGER);
    await renderWithProviders(<InventoryReportScreen />);

    const cards = await screen.findAllByLabelText('Transferred: 0, Counted once, not at both ends');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveProp('accessible', true);
    expect(cards[0]).not.toHaveProp('accessibilityRole', 'button');
  });

  it('carries no valuation', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<InventoryReportScreen />);
    await screen.findByText('On the shelves now');

    expect(screen.queryByText(/stock value/i)).toBeNull();
  });

  it('never sends a period to the current-stock endpoint', async () => {
    // The endpoint refuses one, because there is no stock history to report.
    signedIn(MANAGER);
    await renderWithProviders(<InventoryReportScreen />);
    await screen.findByText('On the shelves now');

    // ONE argument, and it is the request options that carry the abort signal.
    // The point of the assertion is the absence of a second one: there is no
    // period to pass, and the endpoint refuses a range if it is given one.
    expect(api.fetchInventorySummary).toHaveBeenCalledTimes(1);
    expect(api.fetchInventorySummary.mock.calls[0]).toHaveLength(1);
  });
});

/* ========================================================================= */
/* Product report                                                            */
/* ========================================================================= */

describe('ProductReportScreen', () => {
  it('counts products and variants as separate figures', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<ProductReportScreen />);

    expect(await screen.findByText('Active products')).toBeTruthy();
    expect(screen.getByText('Active variants')).toBeTruthy();
    expect(screen.getByText('Articles')).toBeTruthy();
    expect(screen.getByText('Sizes and colours')).toBeTruthy();
  });

  it('regroups the ranking by variant on request', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<ProductReportScreen />);
    await screen.findByText('Active products');

    await fireEvent.press(screen.getByLabelText('By variant'));

    await waitFor(() => {
      expect(api.fetchTopProducts).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ groupBy: 'variant' }),
        expect.anything(),
      );
    });
  });

  it('does not invent a low-stock threshold', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<ProductReportScreen />);

    expect(await screen.findByText(/Low-stock warnings need a reorder level/)).toBeTruthy();
  });
});

/* ========================================================================= */
/* Customer report                                                           */
/* ========================================================================= */

describe('CustomerReportScreen', () => {
  it('counts walk-in sales without ranking them', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<CustomerReportScreen />);

    expect(await screen.findByText('Walk-in sales are counted, not ranked')).toBeTruthy();
    expect(screen.getByText('Walk-in sales')).toBeTruthy();
  });

  it('never renders a walk-in as a named customer row', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<CustomerReportScreen />);
    await screen.findByText('Priya Sharma');

    expect(screen.queryByLabelText(/1\. Walk-in/)).toBeNull();
  });

  it('re-sorts the ranking on request', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<CustomerReportScreen />);
    await screen.findByText('Priya Sharma');

    await fireEvent.press(screen.getByLabelText('Sort by units'));

    await waitFor(() => {
      expect(api.fetchTopCustomers).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ sortBy: 'units' }),
        expect.anything(),
      );
    });
  });

  it('marks an inactive customer instead of dropping the row', async () => {
    // The sales happened; dropping the row would make the totals stop adding up.
    signedIn(MANAGER);
    api.fetchTopCustomers.mockResolvedValue(
      topCustomers([
        {
          customerId: 'cus-2',
          name: 'Retired Buyer',
          isActive: false,
          orders: 2,
          unitsPurchased: 4,
          salesSubtotalPaise: 20000,
        },
      ]),
    );

    await renderWithProviders(<CustomerReportScreen />);

    expect(await screen.findByText('Retired Buyer')).toBeTruthy();
    expect(screen.getByText('Inactive')).toBeTruthy();
  });
});

/* ========================================================================= */
/* Activity                                                                  */
/* ========================================================================= */

describe('ActivityReportScreen', () => {
  it('lists events newest first with who did them', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<ActivityReportScreen />);

    expect(await screen.findByText('Sale SO-2026-000042 fulfilled')).toBeTruthy();
    expect(screen.getByText(/Dhruw/)).toBeTruthy();
  });

  it('filters to one kind', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<ActivityReportScreen />);
    await screen.findByText('Sale SO-2026-000042 fulfilled');

    await fireEvent.press(screen.getByLabelText('Purchases'));

    await waitFor(() => {
      expect(api.fetchActivity).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ kind: 'PURCHASE' }),
        expect.anything(),
      );
    });
  });

  it('says plainly that the feed is bounded', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<ActivityReportScreen />);

    expect(await screen.findByText(/most recent 200 events/)).toBeTruthy();
  });

  it('handles an empty period without an error', async () => {
    signedIn(MANAGER);
    api.fetchActivity.mockResolvedValue(page([]));

    await renderWithProviders(<ActivityReportScreen />);

    expect(await screen.findByText('Nothing happened in this period')).toBeTruthy();
  });
});
