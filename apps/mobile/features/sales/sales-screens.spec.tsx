/**
 * The sales screens and the fulfilment workflow.
 *
 * The real screens are rendered with the real design system, the real query
 * layer and the real idempotency plumbing; only the HTTP transport is mocked. So
 * a pass here means the flow a user walks actually works.
 *
 * The tests that matter most are the ones about FULFILMENT: that the
 * confirmation step exists, that a failed submission reuses its idempotency key,
 * that a replay is reported as one, and that nothing on the drafting path claims
 * to have moved stock. Those are the difference between a retry and a second
 * issue of the goods.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react-native';

import SalesScreen from '@/app/(app)/(tabs)/sales';
import CustomerDetailScreen from '@/app/(app)/customers/[id]';
import CustomersScreen from '@/app/(app)/customers';
import EditSaleScreen from '@/app/(app)/sales/edit';
import FulfilScreen from '@/app/(app)/sales/fulfil';
import NewSaleScreen from '@/app/(app)/sales/new';
import ReturnScreen from '@/app/(app)/sales/return';
import SaleDetailScreen from '@/app/(app)/sales/[id]';
import { ApiError } from '@/lib/api';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { Customer, SaleDetail, SaleListItem, SaleStockResult } from './types';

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

jest.mock('@/features/sales/api', () => ({
  fetchCustomers: jest.fn(),
  fetchCustomer: jest.fn(),
  fetchCustomerSales: jest.fn(),
  createCustomer: jest.fn(),
  updateCustomer: jest.fn(),
  setCustomerStatus: jest.fn(),
  deactivateCustomer: jest.fn(),
  fetchSales: jest.fn(),
  fetchSale: jest.fn(),
  createSale: jest.fn(),
  updateSale: jest.fn(),
  confirmSale: jest.fn(),
  cancelSale: jest.fn(),
  fulfilSale: jest.fn(),
  returnSale: jest.fn(),
}));

/** The catalog transport, for the variant picker on the creation screen. */
jest.mock('@/features/catalog/api', () => ({
  fetchProducts: jest.fn(),
  fetchProduct: jest.fn(),
  fetchCategories: jest.fn(),
  fetchBrands: jest.fn(),
  createCategory: jest.fn(),
  updateCategory: jest.fn(),
  setCategoryStatus: jest.fn(),
  createBrand: jest.fn(),
  updateBrand: jest.fn(),
  setBrandStatus: jest.fn(),
  createProduct: jest.fn(),
  updateProduct: jest.fn(),
  setProductStatus: jest.fn(),
  addProductVariant: jest.fn(),
  updateProductVariant: jest.fn(),
  deactivateProductVariant: jest.fn(),
}));

/** The inventory transport, for the availability hint on the fulfilment screen. */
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

type SalesApiMocks = Record<
  | 'fetchCustomers'
  | 'fetchCustomer'
  | 'fetchCustomerSales'
  | 'createCustomer'
  | 'updateCustomer'
  | 'setCustomerStatus'
  | 'deactivateCustomer'
  | 'fetchSales'
  | 'fetchSale'
  | 'createSale'
  | 'updateSale'
  | 'confirmSale'
  | 'cancelSale'
  | 'fulfilSale'
  | 'returnSale',
  jest.Mock
>;

const api = jest.requireMock('@/features/sales/api') as SalesApiMocks;
// Named keys as well as the index signature: under `noUncheckedIndexedAccess` a
// bare `Record<string, jest.Mock>` makes every lookup possibly undefined.
const catalogApi = jest.requireMock('@/features/catalog/api') as Record<'fetchProducts', jest.Mock> &
  Record<string, jest.Mock>;
const inventoryApi = jest.requireMock('@/features/inventory/api') as Record<
  'fetchVariantPositions',
  jest.Mock
> &
  Record<string, jest.Mock>;
const allMocks: jest.Mock[] = [
  ...Object.values(api),
  ...Object.values(catalogApi),
  ...Object.values(inventoryApi),
];

const VARIANT = {
  variantId: 'var-1',
  productId: 'prod-1',
  articleNo: 'AIR-1024',
  articleName: 'Nike Air Max',
  sku: 'AIR-1024-9-BLACK',
  sizeType: 'BIG' as const,
  size: '9',
  color: 'Black',
};

/** That variant's row in a fulfilment or return table, as a screen reader names it. */
const LINE = /^Nike Air Max · 9 · Black · BIG,/;

function customer(overrides: Partial<Customer> = {}): Customer {
  return {
    id: 'cus-1',
    name: 'Priya Sharma',
    phone: '+91 98200 12345',
    email: 'priya@example.com',
    isActive: true,
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    ...overrides,
  };
}

function listItem(overrides: Partial<SaleListItem> = {}): SaleListItem {
  return {
    id: 'sale-1',
    salesOrderNumber: 'SO-2026-000042',
    customer: { id: 'cus-1', name: 'Priya Sharma', phone: '+91 98200 12345', isActive: true },
    status: 'CONFIRMED',
    orderDate: '2026-08-24T00:00:00.000Z',
    itemCount: 1,
    totalQuantity: 2,
    subtotalPaise: 900000,
    createdAt: '2026-08-24T00:00:00.000Z',
    ...overrides,
  };
}

function detail(overrides: Partial<SaleDetail> = {}): SaleDetail {
  return {
    ...listItem(),
    updatedAt: '2026-08-24T00:00:00.000Z',
    items: [
      {
        id: 'line-1',
        variant: VARIANT,
        quantity: 2,
        unitSellingPricePaise: 450000,
        lineTotalPaise: 900000,
      },
    ],
    ...overrides,
  };
}

function stockResult(overrides: Partial<SaleStockResult> = {}): SaleStockResult {
  return {
    sale: detail({
      status: 'FULFILLED',
      fulfillment: {
        location: 'SHOP',
        by: { id: 'user-1', name: 'Dhruw' },
        at: '2026-08-24T10:42:00.000Z',
        idempotencyKey: 'fulfil-abc12345',
        movementIds: ['mv-1'],
      },
    }),
    inventory: [{ id: 'inv-1', variantId: 'var-1', location: 'SHOP', quantity: 6 }],
    movementIds: ['mv-1'],
    replayed: false,
    ...overrides,
  };
}

function page<T>(items: T[], total = items.length) {
  return { items, meta: { page: 1, limit: 20, total, totalPages: 1, hasMore: false } };
}

function signedIn(permissions: readonly string[]): void {
  useAuthStore.setState({
    status: 'authenticated',
    user: {
      id: 'user-1',
      name: 'Dhruw',
      email: 'dhruw@example.com',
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

/**
 * What STAFF gets. Selling IS the shop floor's job, so STAFF owns a sale end to
 * end — including fulfilling it. What STAFF cannot do is UNDO one.
 */
const STAFF = [
  'customer:read',
  'customer:create',
  'customer:update',
  'sale:read',
  'sale:create',
  'sale:update',
  'sale:confirm',
  'sale:fulfill',
  'sale:history',
];

/** MANAGER adds the reversals: cancelling a committed sale, and taking goods back. */
const MANAGER = [...STAFF, 'sale:cancel', 'sale:return'];

const ADMIN = [...MANAGER, 'customer:delete'];

/** Read-only, for proving that actions are withheld rather than merely refused. */
const VIEWER = ['customer:read', 'sale:read', 'sale:history'];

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
  api.fetchCustomers.mockResolvedValue(page([customer()]));
  api.fetchCustomer.mockResolvedValue(customer());
  api.fetchCustomerSales.mockResolvedValue(page([listItem()]));
  api.fetchSales.mockResolvedValue(page([listItem()]));
  api.fetchSale.mockResolvedValue(detail());
  catalogApi.fetchProducts.mockResolvedValue(page([]));
  inventoryApi.fetchVariantPositions.mockResolvedValue([
    { id: 'inv-1', variantId: 'var-1', location: 'SHOP', quantity: 8 },
  ]);
});

/* ========================================================================= */
/* Sales list                                                                */
/* ========================================================================= */

describe('SalesScreen', () => {
  it('renders sales with number, customer, units and status', async () => {
    signedIn(STAFF);
    await renderWithProviders(<SalesScreen />);

    expect(await screen.findByText('SO-2026-000042')).toBeTruthy();
    expect(screen.getByText('Priya Sharma')).toBeTruthy();
    expect(screen.getByText(/2 units/)).toBeTruthy();
    // The status chip and the row badge share a label, so scope to the row.
    expect(screen.getByLabelText('SO-2026-000042, Confirmed')).toBeTruthy();
  });

  it('names a walk-in sale rather than leaving the line blank', async () => {
    signedIn(STAFF);
    api.fetchSales.mockResolvedValue(page([listItem({ customer: null })]));

    await renderWithProviders(<SalesScreen />);

    expect(await screen.findByText('Walk-in customer')).toBeTruthy();
  });

  it('filters by status through the server, not on the client', async () => {
    signedIn(STAFF);
    await renderWithProviders(<SalesScreen />);
    await screen.findByText('SO-2026-000042');

    await fireEvent.press(screen.getByLabelText('Fulfilled'));

    await waitFor(() => {
      expect(api.fetchSales).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'FULFILLED' }),
        expect.anything(),
      );
    });
  });

  it('clears a status chip when it is tapped again', async () => {
    signedIn(STAFF);
    await renderWithProviders(<SalesScreen />);
    await screen.findByText('SO-2026-000042');

    await fireEvent.press(screen.getByLabelText('Draft'));
    await waitFor(() => {
      expect(api.fetchSales).toHaveBeenCalledWith(expect.objectContaining({ status: 'DRAFT' }), expect.anything());
    });

    await fireEvent.press(screen.getByLabelText('Draft'));
    await waitFor(() => {
      expect(api.fetchSales).toHaveBeenLastCalledWith(expect.objectContaining({ status: null }), expect.anything());
    });
  });

  it('offers creation only to someone who may create', async () => {
    signedIn(VIEWER);
    await renderWithProviders(<SalesScreen />);
    await screen.findByText('SO-2026-000042');

    expect(screen.queryByRole('button', { name: 'New sale' })).toBeNull();
  });

  it('offers New sale to someone who may create', async () => {
    // The twin of the test above, which passes for any label that does not
    // match: without this, renaming the button would leave it testing nothing.
    signedIn(STAFF);
    await renderWithProviders(<SalesScreen />);
    await screen.findByText('SO-2026-000042');

    expect(await screen.findByRole('button', { name: 'New sale' })).toBeTruthy();
  });
});

/* ========================================================================= */
/* Sale detail                                                               */
/* ========================================================================= */

describe('SaleDetailScreen', () => {
  /** The line's row, as a screen reader names it: label first, then its figures. */
  const ROW = /^Nike Air Max · 9 · Black · BIG,/;

  beforeEach(() => {
    mockParams = { id: 'sale-1' };
  });

  it('shows each line as a compact row under its article', async () => {
    signedIn(STAFF);
    await renderWithProviders(<SaleDetailScreen />);

    expect(
      await screen.findByLabelText('Nike Air Max · 9 · Black · BIG, 2 pieces, ₹9,000'),
    ).toBeTruthy();
    // One rate for the whole article, so it is said once, on its heading.
    expect(screen.getByText('AIR-1024 · ₹4,500 each')).toBeTruthy();
    expect(screen.getByLabelText('Subtotal, 1 item, 2 pieces, ₹9,000')).toBeTruthy();
    // At a glance in the summary, and again under the table.
    expect(screen.getAllByText('1 item · 2 pcs')).toHaveLength(2);
  });

  it("keeps an article's sizes together in size order, each with its rate when they differ", async () => {
    signedIn(STAFF);
    api.fetchSale.mockResolvedValue(
      detail({
        itemCount: 3,
        totalQuantity: 4,
        subtotalPaise: 1_449_900,
        items: [
          {
            id: 'line-10',
            variant: { ...VARIANT, variantId: 'var-10', sku: 'AIR-1024-10-BLACK', size: '10' },
            quantity: 1,
            unitSellingPricePaise: 420_000,
            lineTotalPaise: 420_000,
          },
          {
            id: 'line-puma',
            variant: {
              ...VARIANT,
              variantId: 'var-puma',
              productId: 'prod-2',
              articleNo: 'CLS-2048',
              articleName: 'Puma Classic',
              sku: 'CLS-2048-8-WHITE',
              size: '8',
              color: 'White',
            },
            quantity: 1,
            unitSellingPricePaise: 129_900,
            lineTotalPaise: 129_900,
          },
          {
            id: 'line-9',
            variant: VARIANT,
            quantity: 2,
            unitSellingPricePaise: 450_000,
            lineTotalPaise: 900_000,
          },
        ],
      }),
    );

    await renderWithProviders(<SaleDetailScreen />);
    await screen.findByLabelText(ROW);

    expect(
      screen
        .getAllByLabelText(/^(Nike Air Max|Puma Classic) · /)
        .map((row) => String(row.props.accessibilityLabel)),
    ).toEqual([
      'Nike Air Max · 9 · Black · BIG, 2 pieces, ₹4,500 each, ₹9,000',
      'Nike Air Max · 10 · Black · BIG, 1 piece, ₹4,200 each, ₹4,200',
      'Puma Classic · 8 · White · BIG, 1 piece, ₹1,299',
    ]);
    // Two rates for one article: the heading gives none, each size its own.
    expect(screen.getByText('AIR-1024')).toBeTruthy();
    expect(screen.getByText('₹4,200 each')).toBeTruthy();
    expect(screen.getByLabelText('Nike Air Max, AIR-1024, 3 pieces, ₹13,200')).toBeTruthy();
  });

  it('folds an article away to its heading, and back', async () => {
    signedIn(STAFF);
    await renderWithProviders(<SaleDetailScreen />);
    const heading = await screen.findByRole('button', { name: /^Nike Air Max, AIR-1024,/ });

    await fireEvent.press(heading);
    expect(screen.queryByLabelText(ROW)).toBeNull();

    await fireEvent.press(heading);
    expect(screen.getByLabelText(ROW)).toBeTruthy();
  });

  it('puts the date, the phone and the confirmation in the summary', async () => {
    signedIn(STAFF);
    api.fetchSale.mockResolvedValue(detail({ confirmedAt: '2026-08-24T10:42:00.000Z' }));

    await renderWithProviders(<SaleDetailScreen />);
    await screen.findByLabelText(ROW);

    expect(screen.getByText('Sale date')).toBeTruthy();
    expect(screen.getByText('Phone')).toBeTruthy();
    expect(screen.getByText('+91 98200 12345')).toBeTruthy();
    // The status badge, and the fact with its time.
    expect(screen.getAllByText('Confirmed')).toHaveLength(2);
  });

  it('offers Fulfil and Cancel on a CONFIRMED sale — and never Edit', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<SaleDetailScreen />);
    await screen.findByLabelText(ROW);

    expect(screen.getByLabelText('Fulfil sale')).toBeTruthy();
    expect(screen.getByLabelText('Cancel sale')).toBeTruthy();
    expect(screen.queryByLabelText('Edit sale')).toBeNull();
    expect(screen.queryByLabelText('Confirm sale')).toBeNull();
  });

  it('offers Edit, Confirm and Cancel on a DRAFT — and never Fulfil', async () => {
    signedIn(MANAGER);
    api.fetchSale.mockResolvedValue(detail({ status: 'DRAFT' }));

    await renderWithProviders(<SaleDetailScreen />);
    await screen.findByLabelText(ROW);

    expect(screen.getByLabelText('Edit sale')).toBeTruthy();
    expect(screen.getByLabelText('Confirm sale')).toBeTruthy();
    expect(screen.getByLabelText('Cancel sale')).toBeTruthy();
    // Goods leave only against an agreed sale.
    expect(screen.queryByLabelText('Fulfil sale')).toBeNull();
  });

  it('will not offer Cancel once the goods have gone, but will offer Return', async () => {
    signedIn(MANAGER);
    api.fetchSale.mockResolvedValue(detail({ status: 'FULFILLED' }));

    await renderWithProviders(<SaleDetailScreen />);
    await screen.findByLabelText(ROW);

    expect(screen.queryByLabelText('Cancel sale')).toBeNull();
    expect(screen.getByLabelText('Return sale')).toBeTruthy();
  });

  it('offers nothing at all on a terminal sale', async () => {
    signedIn(ADMIN);
    api.fetchSale.mockResolvedValue(detail({ status: 'RETURNED' }));

    await renderWithProviders(<SaleDetailScreen />);
    await screen.findByLabelText(ROW);

    for (const label of ['Edit sale', 'Confirm sale', 'Cancel sale', 'Fulfil sale', 'Return sale']) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
  });

  it('withholds Return from staff, who may sell but not undo', async () => {
    signedIn(STAFF);
    api.fetchSale.mockResolvedValue(detail({ status: 'FULFILLED' }));

    await renderWithProviders(<SaleDetailScreen />);
    await screen.findByLabelText(ROW);

    expect(screen.queryByLabelText('Return sale')).toBeNull();
  });

  it('shows the fulfilment record, its location and its reference', async () => {
    signedIn(MANAGER);
    api.fetchSale.mockResolvedValue(
      detail({
        status: 'FULFILLED',
        fulfillment: {
          location: 'SHOP',
          by: { id: 'user-1', name: 'Dhruw' },
          at: '2026-08-24T10:42:00.000Z',
          idempotencyKey: 'fulfil-abc12345',
          movementIds: ['mv-1'],
        },
      }),
    );

    await renderWithProviders(<SaleDetailScreen />);

    expect(await screen.findByText('STOCK MOVEMENTS')).toBeTruthy();
    expect(screen.getByText('Fulfilled from Shop')).toBeTruthy();
    // The whole sale left, so the count is the sale's.
    expect(screen.getByText('−2')).toBeTruthy();
    expect(screen.getByText(/· by Dhruw$/)).toBeTruthy();
    // Published so somebody can read it back when a movement is queried.
    expect(screen.getByText('Ref fulfil-abc12345')).toBeTruthy();
  });

  it('shows a return under the fulfilment it undid', async () => {
    signedIn(MANAGER);
    api.fetchSale.mockResolvedValue(
      detail({
        status: 'RETURNED',
        fulfillment: {
          location: 'SHOP',
          by: { id: 'user-1', name: 'Dhruw' },
          at: '2026-08-24T10:42:00.000Z',
          idempotencyKey: 'fulfil-abc12345',
          movementIds: ['mv-1'],
        },
        returnRecord: {
          location: 'GODOWN',
          by: null,
          at: '2026-08-25T09:00:00.000Z',
          notes: 'Wrong size',
          idempotencyKey: 'return-def67890',
          movementIds: ['mv-2'],
        },
      }),
    );

    await renderWithProviders(<SaleDetailScreen />);

    expect(await screen.findByText('Returned to Godown')).toBeTruthy();
    expect(screen.getByText('+2')).toBeTruthy();
    expect(screen.getByText(/· by Unknown user$/)).toBeTruthy();
    expect(screen.getByText('Wrong size')).toBeTruthy();
    expect(screen.getByText('Ref return-def67890')).toBeTruthy();
    expect(screen.getByText('Fulfilled from Shop')).toBeTruthy();
  });

  it('shows no stock movements before the goods have gone', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<SaleDetailScreen />);
    await screen.findByLabelText(ROW);

    expect(screen.queryByText('STOCK MOVEMENTS')).toBeNull();
  });

  it('confirms through the confirm route', async () => {
    signedIn(MANAGER);
    api.fetchSale.mockResolvedValue(detail({ status: 'DRAFT' }));
    api.confirmSale.mockResolvedValue(detail({ status: 'CONFIRMED' }));

    await renderWithProviders(<SaleDetailScreen />);
    await screen.findByLabelText(ROW);

    await fireEvent.press(screen.getByLabelText('Confirm sale'));

    await waitFor(() => {
      expect(api.confirmSale).toHaveBeenCalledTimes(1);
    });
    // First argument only: React Query hands a mutation function its context as
    // a second argument, which the real transport ignores.
    expect(api.confirmSale.mock.calls[0]![0]).toBe('sale-1');
  });

  it("shows the server's own wording when an action is refused", async () => {
    signedIn(MANAGER);
    api.fetchSale.mockResolvedValue(detail({ status: 'DRAFT' }));
    api.confirmSale.mockRejectedValue(
      new ApiError('A sale that is cancelled cannot be confirmed.', {
        code: 'SALE_INVALID_STATUS',
        status: 409,
      }),
    );

    await renderWithProviders(<SaleDetailScreen />);
    await screen.findByLabelText(ROW);

    await fireEvent.press(screen.getByLabelText('Confirm sale'));

    expect(
      await screen.findByText('A sale that is cancelled cannot be confirmed.'),
    ).toBeTruthy();
  });
});

/* ========================================================================= */
/* Creation                                                                  */
/* ========================================================================= */

describe('NewSaleScreen', () => {
  it('will not submit without an item', async () => {
    signedIn(STAFF);

    await renderWithProviders(<NewSaleScreen />);

    await fireEvent.press(screen.getByLabelText('Save draft'));

    expect(api.createSale).not.toHaveBeenCalled();
    expect(await screen.findByText('Add at least one item.')).toBeTruthy();
  });

  it('shows the three sections of the flow', async () => {
    signedIn(STAFF);

    await renderWithProviders(<NewSaleScreen />);

    expect(await screen.findByText('1 · CUSTOMER')).toBeTruthy();
    expect(screen.getByText(/2 · ITEMS/)).toBeTruthy();
    expect(screen.getByText('3 · NOTES')).toBeTruthy();
  });

  it('defaults to a walk-in', async () => {
    signedIn(STAFF);

    await renderWithProviders(<NewSaleScreen />);

    const picker = await screen.findByLabelText('Choose customer');
    expect(picker).toHaveAccessibilityValue({ text: 'Walk-in customer' });
  });

  it('says that saving moves no stock', async () => {
    signedIn(STAFF);

    await renderWithProviders(<NewSaleScreen />);

    expect(await screen.findByText(/No stock moves until the sale is fulfilled/)).toBeTruthy();
  });

  it('offers only active customers, because the server refuses the rest', async () => {
    signedIn(STAFF);

    await renderWithProviders(<NewSaleScreen />);
    await fireEvent.press(screen.getByLabelText('Choose customer'));

    await waitFor(() => {
      expect(api.fetchCustomers).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: true }),
        expect.anything(),
      );
    });
  });
});

/* ========================================================================= */
/* Editing: the items table and the rate                                     */
/* ========================================================================= */

describe('EditSaleScreen', () => {
  const LABEL = 'Nike Air Max · 9 · Black · BIG';
  const LABEL_10 = 'Nike Air Max · 10 · Black · BIG';

  /** A draft with two sizes of one article, both at the catalog's ₹4,500. */
  function twoSizes(): SaleDetail {
    return detail({
      status: 'DRAFT',
      itemCount: 2,
      totalQuantity: 3,
      subtotalPaise: 1_350_000,
      items: [
        {
          id: 'line-1',
          variant: VARIANT,
          quantity: 2,
          unitSellingPricePaise: 450_000,
          lineTotalPaise: 900_000,
        },
        {
          id: 'line-2',
          variant: { ...VARIANT, variantId: 'var-10', sku: 'AIR-1024-10-BLACK', size: '10' },
          quantity: 1,
          unitSellingPricePaise: 450_000,
          lineTotalPaise: 450_000,
        },
      ],
    });
  }

  function rateButton(label: string, rate: string) {
    return screen.getByRole('button', { name: `Rate for ${label}, ${rate}` });
  }

  /** Taps a line's rate and types a new one into the sheet. */
  async function typeRate(label: string, rate: string, current = '₹4,500'): Promise<void> {
    await fireEvent.press(rateButton(label, current));
    await fireEvent.changeText(await screen.findByLabelText('Rate'), rate);
  }

  /** The items the form sent to the server. */
  function savedItems(): unknown {
    const input = api.updateSale.mock.calls[0]?.[1] as { items?: unknown } | undefined;
    return input?.items;
  }

  beforeEach(() => {
    mockParams = { id: 'sale-1' };
    api.fetchSale.mockResolvedValue(detail({ status: 'DRAFT' }));
    api.updateSale.mockResolvedValue(detail({ status: 'DRAFT' }));
  });

  it('lists the lines as a table with only the quantity typed', async () => {
    signedIn(STAFF);
    await renderWithProviders(<EditSaleScreen />);

    expect((await screen.findByLabelText(`Quantity for ${LABEL}`)).props.value).toBe('2');
    // The rate is shown, not a field on every row.
    expect(rateButton(LABEL, '₹4,500')).toBeTruthy();
    expect(screen.queryByLabelText(/^Unit price for /)).toBeNull();
    expect(screen.getByLabelText('Subtotal, 1 item, 2 pieces, ₹9,000')).toBeTruthy();
  });

  it('gives a line a new rate from its rate, and saves it', async () => {
    signedIn(STAFF);
    await renderWithProviders(<EditSaleScreen />);
    await screen.findByLabelText(`Quantity for ${LABEL}`);

    await typeRate(LABEL, '4200');
    // One size of the article: nothing to apply it to beyond this line.
    expect(screen.queryByRole('switch')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Apply' }));

    expect(await screen.findByRole('button', { name: `Rate for ${LABEL}, ₹4,200` })).toBeTruthy();
    expect(screen.getByLabelText('Subtotal, 1 item, 2 pieces, ₹8,400')).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Save changes'));

    await waitFor(() => {
      expect(api.updateSale).toHaveBeenCalledTimes(1);
    });
    expect(savedItems()).toEqual([{ variant: 'var-1', quantity: 2, unitSellingPricePaise: 420_000 }]);
  });

  it('changes only the size that was tapped, by default', async () => {
    signedIn(STAFF);
    api.fetchSale.mockResolvedValue(twoSizes());
    await renderWithProviders(<EditSaleScreen />);
    await screen.findByLabelText(`Quantity for ${LABEL_10}`);

    await typeRate(LABEL_10, '4100');
    await fireEvent.press(screen.getByRole('button', { name: 'Apply' }));

    expect(await screen.findByRole('button', { name: `Rate for ${LABEL_10}, ₹4,100` })).toBeTruthy();
    expect(rateButton(LABEL, '₹4,500')).toBeTruthy();
  });

  it('gives every size of the article the same rate at once', async () => {
    signedIn(STAFF);
    api.fetchSale.mockResolvedValue(twoSizes());
    await renderWithProviders(<EditSaleScreen />);
    await screen.findByLabelText(`Quantity for ${LABEL}`);

    await typeRate(LABEL, '4000');
    await fireEvent.press(screen.getByRole('switch', { name: 'Same rate for all 2 sizes' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Apply' }));

    expect(await screen.findByRole('button', { name: `Rate for ${LABEL}, ₹4,000` })).toBeTruthy();
    expect(rateButton(LABEL_10, '₹4,000')).toBeTruthy();
    expect(screen.getByLabelText('Subtotal, 2 items, 3 pieces, ₹12,000')).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Save changes'));

    await waitFor(() => {
      expect(api.updateSale).toHaveBeenCalledTimes(1);
    });
    expect(savedItems()).toEqual([
      { variant: 'var-1', quantity: 2, unitSellingPricePaise: 400_000 },
      { variant: 'var-10', quantity: 1, unitSellingPricePaise: 400_000 },
    ]);
  });

  it('will not apply a rate that is not a price', async () => {
    signedIn(STAFF);
    await renderWithProviders(<EditSaleScreen />);
    await screen.findByLabelText(`Quantity for ${LABEL}`);

    await typeRate(LABEL, '');
    await fireEvent.press(screen.getByRole('button', { name: 'Apply' }));
    expect(await screen.findByText('Rate is required.')).toBeTruthy();

    await fireEvent.changeText(screen.getByLabelText('Rate'), '42.505');
    expect(
      await screen.findByText('Enter the rate as a number, up to two decimal places.'),
    ).toBeTruthy();

    // Still open, and the line keeps its rate.
    await fireEvent.press(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('button', { name: `Rate for ${LABEL}, ₹4,500` })).toBeTruthy();
  });

  it('says what to fix when a quantity is missing', async () => {
    signedIn(STAFF);
    await renderWithProviders(<EditSaleScreen />);

    await fireEvent.changeText(await screen.findByLabelText(`Quantity for ${LABEL}`), '');
    await fireEvent.press(screen.getByLabelText('Save changes'));

    expect(await screen.findByText('Every line needs a whole quantity of at least 1.')).toBeTruthy();
    expect(api.updateSale).not.toHaveBeenCalled();
  });
});

/* ========================================================================= */
/* Fulfilment                                                                */
/* ========================================================================= */

describe('FulfilScreen', () => {
  beforeEach(() => {
    mockParams = { id: 'sale-1' };
  });

  it('refuses to render for a sale that cannot be fulfilled', async () => {
    signedIn(STAFF);
    api.fetchSale.mockResolvedValue(detail({ status: 'DRAFT' }));

    await renderWithProviders(<FulfilScreen />);

    expect(await screen.findByText('This sale cannot be fulfilled')).toBeTruthy();
  });

  it('offers NO per-line quantities, because the whole sale moves at once', async () => {
    // The surprise for anybody who has used the receiving screen, so it is said
    // out loud as well as being structurally absent.
    signedIn(STAFF);

    await renderWithProviders(<FulfilScreen />);
    await screen.findByLabelText(LINE);

    expect(screen.queryByLabelText(/Quantity for/)).toBeNull();
    expect(screen.getByText('The whole sale leaves one location.')).toBeTruthy();
  });

  it('shows what is on the shelf at the chosen location', async () => {
    signedIn(STAFF);

    await renderWithProviders(<FulfilScreen />);

    expect(
      await screen.findByLabelText('Nike Air Max · 9 · Black · BIG, 2 pieces, 8 at Shop'),
    ).toBeTruthy();
    // The whole sale answered in one line, so nobody reads every row to find out.
    expect(screen.getByText('In stock at Shop')).toBeTruthy();
  });

  it('warns when the shelf is short, without refusing on its own', async () => {
    // Advisory only. The number is read now and the stock is decremented later,
    // under a filter that re-checks it — the server decides.
    signedIn(STAFF);
    inventoryApi.fetchVariantPositions.mockResolvedValue([
      { id: 'inv-1', variantId: 'var-1', location: 'SHOP', quantity: 1 },
    ]);

    await renderWithProviders(<FulfilScreen />);

    expect(
      await screen.findByLabelText('Nike Air Max · 9 · Black · BIG, 2 pieces, 1 at Shop, 1 short'),
    ).toBeTruthy();
    expect(screen.getByText('1 piece short at Shop')).toBeTruthy();
    expect(screen.getByLabelText('Review fulfilment')).toBeTruthy();
  });

  it('checks the other location as soon as it is chosen', async () => {
    signedIn(STAFF);

    await renderWithProviders(<FulfilScreen />);
    await screen.findByText('In stock at Shop');

    await fireEvent.press(screen.getByLabelText('Godown'));

    // Nothing is held at the godown, so the whole sale is short there.
    expect(await screen.findByText('2 pieces short at Godown')).toBeTruthy();
    expect(
      screen.getByLabelText('Nike Air Max · 9 · Black · BIG, 2 pieces, 0 at Godown, 2 short'),
    ).toBeTruthy();
  });

  it('lists the lines as a table, grouped by article', async () => {
    signedIn(STAFF);
    api.fetchSale.mockResolvedValue(
      detail({
        itemCount: 2,
        totalQuantity: 3,
        items: [
          {
            id: 'line-10',
            variant: { ...VARIANT, variantId: 'var-10', sku: 'AIR-1024-10-BLACK', size: '10' },
            quantity: 1,
            unitSellingPricePaise: 450_000,
            lineTotalPaise: 450_000,
          },
          {
            id: 'line-1',
            variant: VARIANT,
            quantity: 2,
            unitSellingPricePaise: 450_000,
            lineTotalPaise: 900_000,
          },
        ],
      }),
    );
    inventoryApi.fetchVariantPositions.mockImplementation((variantId: string) =>
      Promise.resolve([{ id: `inv-${variantId}`, variantId, location: 'SHOP', quantity: 8 }]),
    );

    await renderWithProviders(<FulfilScreen />);

    expect(await screen.findByLabelText('Nike Air Max, AIR-1024, 3 pieces')).toBeTruthy();
    await screen.findByText('In stock at Shop');
    // Size order, whatever order the lines were added in.
    expect(
      screen
        .getAllByLabelText(/^Nike Air Max · /)
        .map((row) => String(row.props.accessibilityLabel)),
    ).toEqual([
      'Nike Air Max · 9 · Black · BIG, 2 pieces, 8 at Shop',
      'Nike Air Max · 10 · Black · BIG, 1 piece, 8 at Shop',
    ]);
  });

  it('reviews what leaves, signed, beside the shelf it leaves from', async () => {
    signedIn(STAFF);

    await renderWithProviders(<FulfilScreen />);
    await screen.findByText('In stock at Shop');

    await fireEvent.press(screen.getByLabelText('Review fulfilment'));

    expect(await screen.findByText('−2')).toBeTruthy();
    expect(
      screen.getByLabelText('Nike Air Max · 9 · Black · BIG, 2 pieces, 8 at Shop'),
    ).toBeTruthy();
    expect(screen.getByText('In stock at Shop')).toBeTruthy();
  });

  it('shows the stock left once the goods have gone', async () => {
    signedIn(STAFF);
    api.fulfilSale.mockResolvedValue(stockResult());

    await renderWithProviders(<FulfilScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review fulfilment'));
    await fireEvent.press(screen.getByLabelText('Fulfil sale'));

    expect(await screen.findByText('STOCK NOW')).toBeTruthy();
    // The server's figure for what is left, not this screen's arithmetic.
    expect(
      screen.getByLabelText('Nike Air Max · 9 · Black · BIG, 2 pieces, 6 now at Shop'),
    ).toBeTruthy();
  });

  it('requires a REVIEW step before anything is submitted', async () => {
    signedIn(STAFF);
    api.fulfilSale.mockResolvedValue(stockResult());

    await renderWithProviders(<FulfilScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review fulfilment'));

    expect(await screen.findByLabelText('Fulfil sale')).toBeTruthy();
    expect(screen.getByText('Coming from')).toBeTruthy();
    // Nothing sent yet.
    expect(api.fulfilSale).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText('Fulfil sale'));

    await waitFor(() => {
      expect(api.fulfilSale).toHaveBeenCalledTimes(1);
    });
  });

  it('sends a location and an idempotency key, and nothing else', async () => {
    signedIn(STAFF);
    api.fulfilSale.mockResolvedValue(stockResult());

    await renderWithProviders(<FulfilScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review fulfilment'));
    await fireEvent.press(screen.getByLabelText('Fulfil sale'));

    await waitFor(() => {
      expect(api.fulfilSale).toHaveBeenCalledTimes(1);
    });

    const [saleId, body] = api.fulfilSale.mock.calls[0] as [string, Record<string, unknown>];
    expect(saleId).toBe('sale-1');
    expect(body.location).toBe('SHOP');
    expect(typeof body.idempotencyKey).toBe('string');
    // No items and no quantities: the sale's own lines settle what moves.
    expect(body).not.toHaveProperty('items');
    expect(body).not.toHaveProperty('lines');
  });

  it('reports what moved and the sale status the SERVER now holds', async () => {
    signedIn(STAFF);
    api.fulfilSale.mockResolvedValue(stockResult());

    await renderWithProviders(<FulfilScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review fulfilment'));
    await fireEvent.press(screen.getByLabelText('Fulfil sale'));

    expect(await screen.findByText('Sale fulfilled')).toBeTruthy();
    expect(screen.getByText('2 units issued from Shop.')).toBeTruthy();
    expect(screen.getByText('SO-2026-000042 is now fulfilled.')).toBeTruthy();
  });

  it('keeps the receipt on screen after the sale leaves the fulfillable state', async () => {
    // The mutation writes the updated sale into the very cache entry this
    // screen's status guard reads. Without pinning the sale on open, the guard
    // re-runs against FULFILLED and replaces the receipt with "this sale cannot
    // be fulfilled" a second after somebody fulfilled it.
    signedIn(STAFF);
    api.fulfilSale.mockResolvedValue(stockResult());

    await renderWithProviders(<FulfilScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review fulfilment'));
    await fireEvent.press(screen.getByLabelText('Fulfil sale'));

    expect(await screen.findByText('Sale fulfilled')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByText('This sale cannot be fulfilled')).toBeNull();
    });
    expect(screen.getByText('Sale fulfilled')).toBeTruthy();
  });

  it('reads back the CURRENT state on a replay, even if the sale has moved on', async () => {
    // A replayed fulfilment of a since-returned sale correctly says RETURNED.
    // That is the whole point of showing the server's copy rather than ours.
    signedIn(STAFF);
    api.fulfilSale.mockResolvedValue(
      stockResult({ replayed: true, sale: detail({ status: 'RETURNED' }) }),
    );

    await renderWithProviders(<FulfilScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review fulfilment'));
    await fireEvent.press(screen.getByLabelText('Fulfil sale'));

    expect(await screen.findByText('Already fulfilled')).toBeTruthy();
    expect(screen.getByText(/nothing changed/)).toBeTruthy();
    expect(screen.getByText('SO-2026-000042 is now returned.')).toBeTruthy();
  });

  it('names the shortfall when the server refuses for want of stock', async () => {
    signedIn(STAFF);
    api.fulfilSale.mockRejectedValue(
      new ApiError('Only 1 available at Shop.', {
        code: 'INSUFFICIENT_STOCK',
        status: 409,
        details: [
          { field: 'quantity', constraints: ['requested 2', 'available 1', 'location SHOP'] },
        ],
      }),
    );

    await renderWithProviders(<FulfilScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review fulfilment'));
    await fireEvent.press(screen.getByLabelText('Fulfil sale'));

    expect(
      await screen.findByText('Only 1 unit available at Shop. You asked for 2.'),
    ).toBeTruthy();
    expect(screen.getByText(/No stock was changed\. You can safely try again\./)).toBeTruthy();
  });

  it('says the key itself is the problem when it was reused for another operation', async () => {
    signedIn(STAFF);
    api.fulfilSale.mockRejectedValue(
      new ApiError('x', { code: 'IDEMPOTENCY_KEY_REUSED', status: 409 }),
    );

    await renderWithProviders(<FulfilScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review fulfilment'));
    await fireEvent.press(screen.getByLabelText('Fulfil sale'));

    expect(await screen.findByText(/belongs to a different operation/)).toBeTruthy();
  });

  it('says nothing was changed when the server cannot guarantee atomicity', async () => {
    signedIn(STAFF);
    api.fulfilSale.mockRejectedValue(
      new ApiError('x', { code: 'TRANSACTION_UNAVAILABLE', status: 503 }),
    );

    await renderWithProviders(<FulfilScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review fulfilment'));
    await fireEvent.press(screen.getByLabelText('Fulfil sale'));

    expect(await screen.findByText(/Stock changes are temporarily unavailable/)).toBeTruthy();
  });

  /* ------------------------------------------------------------------ */
  /* The retry contract                                                 */
  /* ------------------------------------------------------------------ */

  it('REUSES the idempotency key when a failed fulfilment is retried', async () => {
    // The whole point. A key minted per attempt would make the retry after a
    // timeout issue the goods a second time.
    signedIn(STAFF);
    api.fulfilSale.mockRejectedValue(new ApiError('x', { code: 'TIMEOUT' }));

    await renderWithProviders(<FulfilScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review fulfilment'));

    await fireEvent.press(screen.getByLabelText('Fulfil sale'));
    await waitFor(() => {
      expect(api.fulfilSale).toHaveBeenCalledTimes(1);
    });

    await fireEvent.press(screen.getByLabelText('Fulfil sale'));
    await waitFor(() => {
      expect(api.fulfilSale).toHaveBeenCalledTimes(2);
    });

    const first = api.fulfilSale.mock.calls[0]![1] as { idempotencyKey: string };
    const second = api.fulfilSale.mock.calls[1]![1] as { idempotencyKey: string };
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
  });

  it('does not retry automatically behind a spinner', async () => {
    // A silent retry leaves the person holding the phone unable to tell a slow
    // network from a refused sale.
    signedIn(STAFF);
    api.fulfilSale.mockRejectedValue(new ApiError('x', { code: 'NETWORK_ERROR' }));

    await renderWithProviders(<FulfilScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review fulfilment'));
    await fireEvent.press(screen.getByLabelText('Fulfil sale'));

    await waitFor(() => {
      // NOT "failed": a request that got no answer may still have been carried
      // out, and the app is not allowed to guess which.
      expect(screen.getByText("Couldn't confirm the fulfil sale")).toBeTruthy();
    });
    expect(api.fulfilSale).toHaveBeenCalledTimes(1);
  });
});

/* ========================================================================= */
/* Returns                                                                   */
/* ========================================================================= */

describe('ReturnScreen', () => {
  beforeEach(() => {
    mockParams = { id: 'sale-1' };
  });

  it('refuses to render for a sale whose goods never left', async () => {
    signedIn(MANAGER);
    api.fetchSale.mockResolvedValue(detail({ status: 'CONFIRMED' }));

    await renderWithProviders(<ReturnScreen />);

    expect(await screen.findByText('This sale cannot be returned')).toBeTruthy();
  });

  it('puts the stock back into a location, defaulting to the godown', async () => {
    signedIn(MANAGER);
    api.fetchSale.mockResolvedValue(detail({ status: 'FULFILLED' }));
    api.returnSale.mockResolvedValue(
      stockResult({
        sale: detail({ status: 'RETURNED' }),
        inventory: [{ id: 'inv-2', variantId: 'var-1', location: 'GODOWN', quantity: 8 }],
      }),
    );

    await renderWithProviders(<ReturnScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review return'));
    await fireEvent.press(screen.getByLabelText('Return sale'));

    await waitFor(() => {
      expect(api.returnSale).toHaveBeenCalledTimes(1);
    });

    const body = api.returnSale.mock.calls[0]![1] as Record<string, unknown>;
    expect(body.location).toBe('GODOWN');
    expect(await screen.findByText('Sale returned')).toBeTruthy();
    expect(screen.getByText('2 units returned to Godown.')).toBeTruthy();
  });

  it('calls the return route, never the fulfil one', async () => {
    signedIn(MANAGER);
    api.fetchSale.mockResolvedValue(detail({ status: 'FULFILLED' }));
    api.returnSale.mockResolvedValue(stockResult({ sale: detail({ status: 'RETURNED' }) }));

    await renderWithProviders(<ReturnScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review return'));
    await fireEvent.press(screen.getByLabelText('Return sale'));

    await waitFor(() => {
      expect(api.returnSale).toHaveBeenCalledTimes(1);
    });
    expect(api.fulfilSale).not.toHaveBeenCalled();
  });

  it('lists the lines without a shelf check, since goods coming back need no stock', async () => {
    signedIn(MANAGER);
    api.fetchSale.mockResolvedValue(detail({ status: 'FULFILLED' }));

    await renderWithProviders(<ReturnScreen />);

    expect(await screen.findByLabelText('Nike Air Max · 9 · Black · BIG, 2 pieces')).toBeTruthy();
    expect(screen.queryByText(/short at|In stock at/)).toBeNull();
    expect(inventoryApi.fetchVariantPositions).not.toHaveBeenCalled();
  });

  it('reviews what comes back, signed, and never calls it short', async () => {
    signedIn(MANAGER);
    api.fetchSale.mockResolvedValue(detail({ status: 'FULFILLED' }));

    await renderWithProviders(<ReturnScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review return'));

    expect(await screen.findByText('+2')).toBeTruthy();
    expect(screen.getByLabelText('Nike Air Max · 9 · Black · BIG, 2 pieces')).toBeTruthy();
    expect(screen.getByText('Going to')).toBeTruthy();
    expect(screen.queryByText(/short/)).toBeNull();
  });

  it('shows the stock now held where the goods went back', async () => {
    signedIn(MANAGER);
    api.fetchSale.mockResolvedValue(detail({ status: 'FULFILLED' }));
    api.returnSale.mockResolvedValue(
      stockResult({
        sale: detail({ status: 'RETURNED' }),
        inventory: [{ id: 'inv-2', variantId: 'var-1', location: 'GODOWN', quantity: 8 }],
      }),
    );

    await renderWithProviders(<ReturnScreen />);
    await screen.findByLabelText(LINE);

    await fireEvent.press(screen.getByLabelText('Review return'));
    await fireEvent.press(screen.getByLabelText('Return sale'));

    expect(await screen.findByText('Sale returned')).toBeTruthy();
    expect(
      screen.getByLabelText('Nike Air Max · 9 · Black · BIG, 2 pieces, 8 now at Godown'),
    ).toBeTruthy();
    expect(screen.getByText('+2')).toBeTruthy();
  });
});

/* ========================================================================= */
/* Customers                                                                 */
/* ========================================================================= */

describe('CustomersScreen', () => {
  it('renders customers with their contact', async () => {
    signedIn(VIEWER);
    await renderWithProviders(<CustomersScreen />);

    expect(await screen.findByText('Priya Sharma')).toBeTruthy();
    expect(screen.getByText(/\+91 98200 12345/)).toBeTruthy();
  });

  it('marks an inactive customer rather than hiding it', async () => {
    signedIn(VIEWER);
    api.fetchCustomers.mockResolvedValue(page([customer({ isActive: false })]));

    await renderWithProviders(<CustomersScreen />);

    // Scoped to the ROW: "Inactive" is also a filter chip above the list.
    const row = await screen.findByLabelText(/Priya Sharma/);
    expect(within(row).getByText('Inactive')).toBeTruthy();
  });

  it('filters by status through the server, not on the client', async () => {
    signedIn(VIEWER);
    await renderWithProviders(<CustomersScreen />);
    await screen.findByText('Priya Sharma');

    await fireEvent.press(screen.getByLabelText('Inactive'));

    await waitFor(() => {
      expect(api.fetchCustomers).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: false }),
        expect.anything(),
      );
    });
  });

  it('offers creation only to someone who may create', async () => {
    signedIn(VIEWER);
    await renderWithProviders(<CustomersScreen />);
    await screen.findByText('Priya Sharma');

    expect(screen.queryByRole('button', { name: 'New customer' })).toBeNull();
  });

  it('offers New customer to someone who may create', async () => {
    // The twin of the test above, which passes for any label that does not
    // match: without this, renaming the button would leave it testing nothing.
    signedIn(STAFF);
    await renderWithProviders(<CustomersScreen />);
    await screen.findByText('Priya Sharma');

    expect(await screen.findByRole('button', { name: 'New customer' })).toBeTruthy();
  });
});

describe('CustomerDetailScreen', () => {
  beforeEach(() => {
    mockParams = { id: 'cus-1' };
  });

  it('shows contact details and the sales history', async () => {
    signedIn(MANAGER);
    await renderWithProviders(<CustomerDetailScreen />);

    expect(await screen.findByText('+91 98200 12345')).toBeTruthy();
    expect(await screen.findByText('SO-2026-000042')).toBeTruthy();
  });

  it('scopes the sales history to this customer through its own route', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<CustomerDetailScreen />);
    await screen.findByText('+91 98200 12345');

    expect(api.fetchCustomerSales).toHaveBeenCalledWith('cus-1', 1, 20, expect.anything());
  });

  it('says when nothing but a name is on file', async () => {
    signedIn(MANAGER);
    api.fetchCustomer.mockResolvedValue(
      customer({ phone: undefined, email: undefined, address: undefined, notes: undefined }),
    );

    await renderWithProviders(<CustomerDetailScreen />);

    expect(await screen.findByText('No contact details on file.')).toBeTruthy();
  });

  it('offers deactivation only to an admin', async () => {
    signedIn(ADMIN);

    await renderWithProviders(<CustomerDetailScreen />);
    await screen.findByText('+91 98200 12345');

    expect(screen.getByLabelText('Deactivate customer')).toBeTruthy();
  });

  it('withholds deactivation from a manager', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<CustomerDetailScreen />);
    await screen.findByText('+91 98200 12345');

    expect(screen.queryByLabelText('Deactivate customer')).toBeNull();
  });

  it('asks before deactivating, and says what survives', async () => {
    signedIn(ADMIN);
    api.deactivateCustomer.mockResolvedValue(customer({ isActive: false }));

    await renderWithProviders(<CustomerDetailScreen />);
    await screen.findByText('+91 98200 12345');

    await fireEvent.press(screen.getByLabelText('Deactivate customer'));

    expect(await screen.findByText('Deactivate this customer?')).toBeTruthy();
    expect(screen.getByText(/stays on every past sale/)).toBeTruthy();
    expect(api.deactivateCustomer).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText('Deactivate'));

    await waitFor(() => {
      expect(api.deactivateCustomer).toHaveBeenCalledWith('cus-1');
    });
  });

  it('says that an inactive customer takes no new sales', async () => {
    signedIn(ADMIN);
    api.fetchCustomer.mockResolvedValue(customer({ isActive: false }));

    await renderWithProviders(<CustomerDetailScreen />);

    expect(await screen.findByText('No new sales can be recorded.')).toBeTruthy();
  });
});
