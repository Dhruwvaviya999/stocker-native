/**
 * The purchasing screens and the receiving workflow.
 *
 * The real screens are rendered with the real design system, the real query
 * layer and the real idempotency plumbing; only the HTTP transport is mocked. So
 * a pass here means the flow a user walks actually works.
 *
 * The tests that matter most are the ones about RECEIVING: that the confirmation
 * step exists, that a failed submission reuses its idempotency key, and that a
 * replay is reported as one. Those are the difference between a retry and a
 * second delivery.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react-native';

import PurchaseDetailScreen from '@/app/(app)/purchases/[id]';
import NewPurchaseScreen from '@/app/(app)/purchases/new';
import ReceiveScreen from '@/app/(app)/purchases/receive';
import ReturnScreen from '@/app/(app)/purchases/return';
import PurchasesScreen from '@/app/(app)/(tabs)/purchases';
import SupplierDetailScreen from '@/app/(app)/suppliers/[id]';
import SuppliersScreen from '@/app/(app)/suppliers';
import { ApiError } from '@/lib/api';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type {
  PurchaseOrderDetail,
  PurchaseOrderListItem,
  PurchaseReceipt,
  PurchaseReturn,
  PurchaseReturnResult,
  ReceivingResult,
  Supplier,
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

jest.mock('@/features/purchasing/api', () => ({
  fetchSuppliers: jest.fn(),
  fetchSupplier: jest.fn(),
  createSupplier: jest.fn(),
  updateSupplier: jest.fn(),
  setSupplierStatus: jest.fn(),
  deactivateSupplier: jest.fn(),
  fetchPurchaseOrders: jest.fn(),
  fetchPurchaseOrder: jest.fn(),
  fetchReceipts: jest.fn(),
  fetchPurchaseReturns: jest.fn(),
  createPurchaseOrder: jest.fn(),
  updatePurchaseOrder: jest.fn(),
  submitPurchaseOrder: jest.fn(),
  cancelPurchaseOrder: jest.fn(),
  receivePurchaseOrder: jest.fn(),
  returnPurchaseOrder: jest.fn(),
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

type PurchasingApiMocks = Record<
  | 'fetchSuppliers'
  | 'fetchSupplier'
  | 'createSupplier'
  | 'updateSupplier'
  | 'setSupplierStatus'
  | 'deactivateSupplier'
  | 'fetchPurchaseOrders'
  | 'fetchPurchaseOrder'
  | 'fetchReceipts'
  | 'fetchPurchaseReturns'
  | 'createPurchaseOrder'
  | 'updatePurchaseOrder'
  | 'submitPurchaseOrder'
  | 'cancelPurchaseOrder'
  | 'receivePurchaseOrder'
  | 'returnPurchaseOrder',
  jest.Mock
>;

const api = jest.requireMock('@/features/purchasing/api') as PurchasingApiMocks;
const catalogApi = jest.requireMock('@/features/catalog/api') as Record<
  'fetchProducts' | 'fetchProduct' | 'fetchCategories' | 'fetchBrands',
  jest.Mock
> &
  Record<string, jest.Mock>;
const allMocks: jest.Mock[] = [...Object.values(api), ...Object.values(catalogApi)];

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

function supplier(overrides: Partial<Supplier> = {}): Supplier {
  return {
    id: 'sup-1',
    name: 'ABC Footwear',
    contactPerson: 'Ravi Menon',
    phone: '+91 22 2456 7890',
    contacts: [],
    isActive: true,
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    ...overrides,
  };
}

function listItem(overrides: Partial<PurchaseOrderListItem> = {}): PurchaseOrderListItem {
  return {
    id: 'po-1',
    purchaseOrderNumber: 'PO-2026-000124',
    supplier: { id: 'sup-1', name: 'ABC Footwear', isActive: true },
    status: 'PENDING',
    orderDate: '2026-08-24T00:00:00.000Z',
    itemCount: 2,
    totalOrderedQuantity: 100,
    totalReceivedQuantity: 0,
    totalReturnedQuantity: 0,
    subtotalPaise: 8_450_000,
    createdAt: '2026-08-24T00:00:00.000Z',
    ...overrides,
  };
}

function detail(overrides: Partial<PurchaseOrderDetail> = {}): PurchaseOrderDetail {
  return {
    ...listItem(),
    itemCount: 1,
    totalOrderedQuantity: 100,
    totalReceivedQuantity: 0,
    updatedAt: '2026-08-24T00:00:00.000Z',
    items: [
      {
        id: 'line-1',
        variant: VARIANT,
        orderedQuantity: 100,
        receivedQuantity: 0,
        remainingQuantity: 100,
        returnedQuantity: 0,
        returnableQuantity: 0,
        unitPurchasePricePaise: 320000,
        lineTotalPaise: 32_000_000,
      },
    ],
    ...overrides,
  };
}

function receipt(overrides: Partial<PurchaseReceipt> = {}): PurchaseReceipt {
  return {
    id: 'rcpt-1',
    purchaseOrder: 'po-1',
    purchaseOrderNumber: 'PO-2026-000124',
    location: 'GODOWN',
    lines: [
      {
        id: 'rl-1',
        purchaseOrderItem: 'line-1',
        variant: VARIANT,
        quantity: 60,
        unitPurchasePricePaise: 320000,
        lineTotalPaise: 19_200_000,
        movementId: 'mv-1',
      },
    ],
    receivedBy: { id: 'user-1', name: 'Dhruw' },
    receivedAt: '2026-08-24T10:42:00.000Z',
    idempotencyKey: 'rk-1',
    totalQuantity: 60,
    totalValuePaise: 19_200_000,
    createdAt: '2026-08-24T10:42:00.000Z',
    ...overrides,
  };
}

function receivingResult(overrides: Partial<ReceivingResult> = {}): ReceivingResult {
  return {
    receipt: receipt(),
    order: detail({
      status: 'PARTIAL',
      totalReceivedQuantity: 60,
      items: [
        {
          id: 'line-1',
          variant: VARIANT,
          orderedQuantity: 100,
          receivedQuantity: 60,
          remainingQuantity: 40,
          returnedQuantity: 0,
          returnableQuantity: 60,
          unitPurchasePricePaise: 320000,
          lineTotalPaise: 32_000_000,
        },
      ],
    }),
    inventory: [{ id: 'inv-1', variantId: 'var-1', location: 'GODOWN', quantity: 60 }],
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

/** What STAFF gets: reads and history, deliberately no receiving. */
const STAFF = ['supplier:read', 'purchase:read', 'purchase:history'];

/** MANAGER adds everything operational. */
const MANAGER = [
  ...STAFF,
  'supplier:create',
  'supplier:update',
  'purchase:create',
  'purchase:update',
  'purchase:submit',
  'purchase:cancel',
  'purchase:receive',
  'purchase:return',
];

const ADMIN = [...MANAGER, 'supplier:delete'];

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
  api.fetchSuppliers.mockResolvedValue(page([supplier()]));
  api.fetchSupplier.mockResolvedValue(supplier());
  api.fetchPurchaseOrders.mockResolvedValue(page([listItem()]));
  api.fetchPurchaseOrder.mockResolvedValue(detail());
  api.fetchReceipts.mockResolvedValue(page([]));
  api.fetchPurchaseReturns.mockResolvedValue(page([]));
  catalogApi.fetchProducts.mockResolvedValue(page([]));
});

/* ========================================================================= */
/* Suppliers                                                                 */
/* ========================================================================= */

describe('SuppliersScreen', () => {
  it('renders suppliers with their contact', async () => {
    signedIn(STAFF);
    await renderWithProviders(<SuppliersScreen />);

    expect(await screen.findByText('ABC Footwear')).toBeTruthy();
    expect(screen.getByText(/Ravi Menon/)).toBeTruthy();
  });

  it('marks an inactive supplier rather than hiding it', async () => {
    signedIn(STAFF);
    api.fetchSuppliers.mockResolvedValue(page([supplier({ isActive: false })]));

    await renderWithProviders(<SuppliersScreen />);

    /*
     * Scoped to the ROW. "Inactive" is also the caption of a filter chip above
     * the list, so an unscoped query matches two elements — which `findBy`
     * reports by retrying until it times out, naming the timeout rather than
     * the ambiguity.
     */
    const row = await screen.findByLabelText(/ABC Footwear/);
    expect(within(row).getByText('Inactive')).toBeTruthy();
  });

  it('filters by status through the server, not on the client', async () => {
    signedIn(STAFF);
    await renderWithProviders(<SuppliersScreen />);
    await screen.findByText('ABC Footwear');

    await fireEvent.press(screen.getByLabelText('Inactive'));

    await waitFor(() => {
      expect(api.fetchSuppliers).toHaveBeenCalledWith(
        expect.objectContaining({ isActive: false }),
        expect.anything(),
      );
    });
  });

  it('offers creation only to someone who may create', async () => {
    signedIn(STAFF);
    await renderWithProviders(<SuppliersScreen />);
    await screen.findByText('ABC Footwear');

    expect(screen.queryByRole('button', { name: 'New supplier' })).toBeNull();
  });

  it('offers New supplier to a manager', async () => {
    // The twin of the test above, which passes for any label that does not
    // match: without this, renaming the button would leave it testing nothing.
    signedIn(MANAGER);
    await renderWithProviders(<SuppliersScreen />);
    await screen.findByText('ABC Footwear');

    expect(await screen.findByRole('button', { name: 'New supplier' })).toBeTruthy();
  });
});

describe('SupplierDetailScreen', () => {
  it('shows contact details and purchase history', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'sup-1' };
    api.fetchPurchaseOrders.mockResolvedValue(page([listItem()]));

    await renderWithProviders(<SupplierDetailScreen />);

    expect(await screen.findByText('Ravi Menon')).toBeTruthy();
    expect(screen.getByText('+91 22 2456 7890')).toBeTruthy();
    expect(await screen.findByText('PO-2026-000124')).toBeTruthy();
  });

  it('scopes the purchase history to this supplier', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'sup-1' };

    await renderWithProviders(<SupplierDetailScreen />);
    await screen.findByText('Ravi Menon');

    expect(api.fetchPurchaseOrders).toHaveBeenCalledWith(
      expect.objectContaining({ supplierId: 'sup-1' }),
      expect.anything(),
    );
  });

  it('offers deactivation only to an admin', async () => {
    signedIn(ADMIN);
    mockParams = { id: 'sup-1' };

    await renderWithProviders(<SupplierDetailScreen />);
    await screen.findByText('Ravi Menon');

    expect(screen.getByLabelText('Deactivate supplier')).toBeTruthy();
  });

  it('withholds deactivation from a manager', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'sup-1' };

    await renderWithProviders(<SupplierDetailScreen />);
    await screen.findByText('Ravi Menon');

    expect(screen.queryByLabelText('Deactivate supplier')).toBeNull();
  });

  it('asks before deactivating, and says what survives', async () => {
    /*
     * The button no longer fires the mutation. It sits at the bottom of a
     * scrolling detail screen — exactly where a thumb lands — and deactivating
     * a supplier removes them from every picker in the app.
     */
    signedIn(ADMIN);
    mockParams = { id: 'sup-1' };
    api.deactivateSupplier.mockResolvedValue(supplier({ isActive: false }));

    await renderWithProviders(<SupplierDetailScreen />);
    await screen.findByText('Ravi Menon');

    await fireEvent.press(screen.getByLabelText('Deactivate supplier'));

    expect(await screen.findByText('Deactivate this supplier?')).toBeTruthy();
    expect(screen.getByText(/stays on every past order/)).toBeTruthy();
    expect(api.deactivateSupplier).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText('Deactivate'));

    await waitFor(() => {
      expect(api.deactivateSupplier).toHaveBeenCalledWith('sup-1');
    });
  });

  it('leaves the supplier alone when the confirmation is dismissed', async () => {
    signedIn(ADMIN);
    mockParams = { id: 'sup-1' };

    await renderWithProviders(<SupplierDetailScreen />);
    await screen.findByText('Ravi Menon');

    await fireEvent.press(screen.getByLabelText('Deactivate supplier'));
    await fireEvent.press(await screen.findByLabelText('Keep active'));

    await waitFor(() => {
      expect(screen.queryByText('Deactivate this supplier?')).toBeNull();
    });
    expect(api.deactivateSupplier).not.toHaveBeenCalled();
  });
});

/* ========================================================================= */
/* Purchase orders                                                           */
/* ========================================================================= */

describe('PurchasesScreen', () => {
  it('renders orders with number, supplier, value and status', async () => {
    signedIn(STAFF);
    await renderWithProviders(<PurchasesScreen />);

    expect(await screen.findByText('PO-2026-000124')).toBeTruthy();
    expect(screen.getByText('ABC Footwear')).toBeTruthy();
    expect(screen.getByText(/2 items/)).toBeTruthy();
    // The status chip and the row badge share a label, so scope to the row.
    expect(screen.getByLabelText('PO-2026-000124, Pending')).toBeTruthy();
  });

  it('filters by status through the server', async () => {
    signedIn(STAFF);
    await renderWithProviders(<PurchasesScreen />);
    await screen.findByText('PO-2026-000124');

    await fireEvent.press(screen.getByLabelText('Partial'));

    await waitFor(() => {
      expect(api.fetchPurchaseOrders).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'PARTIAL' }),
        expect.anything(),
      );
    });
  });

  it('clears a status chip when it is tapped again', async () => {
    signedIn(STAFF);
    await renderWithProviders(<PurchasesScreen />);
    await screen.findByText('PO-2026-000124');

    await fireEvent.press(screen.getByLabelText('Draft'));
    await waitFor(() => {
      expect(api.fetchPurchaseOrders).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'DRAFT' }),
        expect.anything(),
      );
    });

    await fireEvent.press(screen.getByLabelText('Draft'));
    await waitFor(() => {
      expect(api.fetchPurchaseOrders).toHaveBeenLastCalledWith(
        expect.objectContaining({ status: null }),
        expect.anything(),
      );
    });
  });

  it('offers creation only to someone who may create', async () => {
    signedIn(STAFF);
    await renderWithProviders(<PurchasesScreen />);
    await screen.findByText('PO-2026-000124');

    expect(screen.queryByRole('button', { name: 'New order' })).toBeNull();
  });

  it('offers New order to a manager', async () => {
    // The twin of the test above, which passes for any label that does not
    // match: without this, renaming the button would leave it testing nothing.
    signedIn(MANAGER);
    await renderWithProviders(<PurchasesScreen />);
    await screen.findByText('PO-2026-000124');

    expect(await screen.findByRole('button', { name: 'New order' })).toBeTruthy();
  });
});

describe('PurchaseDetailScreen', () => {
  it('shows each size as a compact row under its article', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'po-1' };
    api.fetchPurchaseOrder.mockResolvedValue(
      detail({
        status: 'PARTIAL',
        totalReceivedQuantity: 60,
        items: [
          {
            id: 'line-1',
            variant: VARIANT,
            orderedQuantity: 100,
            receivedQuantity: 60,
            remainingQuantity: 40,
            returnedQuantity: 0,
            returnableQuantity: 60,
            unitPurchasePricePaise: 320000,
            lineTotalPaise: 32_000_000,
          },
        ],
      }),
    );

    await renderWithProviders(<PurchaseDetailScreen />);

    // The article's heading: its rate, and how much of it has arrived.
    expect(await screen.findByText('Nike Air Max')).toBeTruthy();
    expect(screen.getByText('AIR-1024 · ₹3,200 each')).toBeTruthy();
    expect(screen.getByText('60/100 received')).toBeTruthy();
    // One row per size, read as one line.
    expect(screen.getByText('9 · Black · BIG')).toBeTruthy();
    expect(
      screen.getByLabelText('Nike Air Max · 9 · Black · BIG, ordered 100, received 60, 40 pending'),
    ).toBeTruthy();
    // The order's progress, with its bar, at the top.
    expect(screen.getByText('60 of 100 units')).toBeTruthy();
  });

  it('switches a part-received order to what is still pending, and what it is worth', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'po-1' };
    api.fetchPurchaseOrder.mockResolvedValue(
      detail({
        status: 'PARTIAL',
        itemCount: 2,
        totalOrderedQuantity: 30,
        totalReceivedQuantity: 15,
        items: [
          {
            id: 'line-1',
            variant: VARIANT,
            orderedQuantity: 10,
            receivedQuantity: 10,
            remainingQuantity: 0,
            returnedQuantity: 0,
            returnableQuantity: 10,
            unitPurchasePricePaise: 320000,
            lineTotalPaise: 3_200_000,
          },
          {
            id: 'line-2',
            variant: { ...VARIANT, variantId: 'var-2', sku: 'AIR-1024-10-BLACK', size: '10' },
            orderedQuantity: 20,
            receivedQuantity: 5,
            remainingQuantity: 15,
            returnedQuantity: 0,
            returnableQuantity: 5,
            unitPurchasePricePaise: 320000,
            lineTotalPaise: 6_400_000,
          },
        ],
      }),
    );

    await renderWithProviders(<PurchaseDetailScreen />);

    // A size that has fully arrived says so instead of showing a zero.
    expect(
      await screen.findByLabelText(
        'Nike Air Max · 9 · Black · BIG, ordered 10, received 10, all received',
      ),
    ).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Pending, 1 item'));

    expect(screen.queryByLabelText(/^Nike Air Max · 9 · Black · BIG,/)).toBeNull();
    expect(
      screen.getByLabelText('Nike Air Max · 10 · Black · BIG, ordered 20, received 5, 15 pending'),
    ).toBeTruthy();
    // 15 still due at ₹3,200.
    expect(screen.getByLabelText('Still due, 1 item, 15 pieces, ₹48,000')).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('All'));
    expect(screen.getByLabelText(/^Nike Air Max · 9 · Black · BIG,/)).toBeTruthy();
  });

  it('folds an article away to its heading, and back', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'po-1' };

    await renderWithProviders(<PurchaseDetailScreen />);
    const heading = await screen.findByRole('button', { name: /^Nike Air Max, AIR-1024,/ });

    await fireEvent.press(heading);
    expect(screen.queryByLabelText(/^Nike Air Max · 9 · Black · BIG,/)).toBeNull();

    await fireEvent.press(heading);
    expect(screen.getByLabelText(/^Nike Air Max · 9 · Black · BIG,/)).toBeTruthy();
  });

  it('shows a draft as quantities and amounts, with nothing about receiving', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'po-1' };
    api.fetchPurchaseOrder.mockResolvedValue(detail({ status: 'DRAFT' }));

    await renderWithProviders(<PurchaseDetailScreen />);

    expect(
      await screen.findByLabelText('Nike Air Max · 9 · Black · BIG, 100 pieces, ₹3,20,000'),
    ).toBeTruthy();
    // Column headings are hidden from screen readers: each row says it all.
    const hidden = { includeHiddenElements: true };
    expect(screen.getByText('Amount', hidden)).toBeTruthy();
    expect(screen.queryByText('Recd', hidden)).toBeNull();
    expect(screen.queryByText('Received', hidden)).toBeNull();
  });

  it("gives each size its own rate when an article's sizes cost different amounts", async () => {
    signedIn(MANAGER);
    mockParams = { id: 'po-1' };
    const base = detail().items[0]!;
    api.fetchPurchaseOrder.mockResolvedValue(
      detail({
        itemCount: 2,
        items: [
          base,
          {
            ...base,
            id: 'line-2',
            variant: { ...VARIANT, variantId: 'var-2', sku: 'AIR-1024-10-BLACK', size: '10' },
            unitPurchasePricePaise: 300000,
            lineTotalPaise: 30_000_000,
          },
        ],
      }),
    );

    await renderWithProviders(<PurchaseDetailScreen />);

    expect(await screen.findByText('₹3,200 each')).toBeTruthy();
    expect(screen.getByText('₹3,000 each')).toBeTruthy();
    expect(screen.queryByText(/AIR-1024 · ₹/)).toBeNull();
  });

  it('offers Receive and Cancel on an PENDING order', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'po-1' };

    await renderWithProviders(<PurchaseDetailScreen />);
    await screen.findByLabelText(/^Nike Air Max · 9 · Black · BIG,/);

    expect(screen.getByLabelText('Receive goods')).toBeTruthy();
    expect(screen.getByLabelText('Cancel order')).toBeTruthy();
    // Not editable or submittable once placed.
    expect(screen.queryByLabelText('Edit order')).toBeNull();
    expect(screen.queryByLabelText('Submit to supplier')).toBeNull();
  });

  it('offers Edit, Submit and Cancel on a DRAFT — and never Receive', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'po-1' };
    api.fetchPurchaseOrder.mockResolvedValue(detail({ status: 'DRAFT' }));

    await renderWithProviders(<PurchaseDetailScreen />);
    await screen.findByLabelText(/^Nike Air Max · 9 · Black · BIG,/);

    expect(screen.getByLabelText('Edit order')).toBeTruthy();
    expect(screen.getByLabelText('Submit to supplier')).toBeTruthy();
    expect(screen.getByLabelText('Cancel order')).toBeTruthy();
    // A delivery cannot arrive against an order nobody has placed.
    expect(screen.queryByLabelText('Receive goods')).toBeNull();
  });

  it('will not offer Cancel once part of the order has arrived', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'po-1' };
    api.fetchPurchaseOrder.mockResolvedValue(detail({ status: 'PARTIAL' }));

    await renderWithProviders(<PurchaseDetailScreen />);
    await screen.findByLabelText(/^Nike Air Max · 9 · Black · BIG,/);

    expect(screen.getByLabelText('Receive goods')).toBeTruthy();
    expect(screen.queryByLabelText('Cancel order')).toBeNull();
  });

  it('offers nothing but history on a RECEIVED order', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'po-1' };
    api.fetchPurchaseOrder.mockResolvedValue(detail({ status: 'RECEIVED' }));

    await renderWithProviders(<PurchaseDetailScreen />);
    await screen.findByLabelText(/^Nike Air Max · 9 · Black · BIG,/);

    expect(screen.queryByLabelText('Receive goods')).toBeNull();
    expect(screen.queryByLabelText('Cancel order')).toBeNull();
    expect(screen.queryByLabelText('Edit order')).toBeNull();
  });

  it('withholds every action from STAFF', async () => {
    signedIn(STAFF);
    mockParams = { id: 'po-1' };

    await renderWithProviders(<PurchaseDetailScreen />);
    await screen.findByLabelText(/^Nike Air Max · 9 · Black · BIG,/);

    expect(screen.queryByLabelText('Receive goods')).toBeNull();
    expect(screen.queryByLabelText('Cancel order')).toBeNull();
  });

  it('renders the receiving history with actor, time and location', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'po-1' };
    api.fetchReceipts.mockResolvedValue(page([receipt()]));

    await renderWithProviders(<PurchaseDetailScreen />);

    expect(await screen.findByText('+60')).toBeTruthy();
    expect(screen.getByText(/Godown · by Dhruw/)).toBeTruthy();
  });

  it('submits a draft', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'po-1' };
    api.fetchPurchaseOrder.mockResolvedValue(detail({ status: 'DRAFT' }));
    api.submitPurchaseOrder.mockResolvedValue(detail({ status: 'PENDING' }));

    await renderWithProviders(<PurchaseDetailScreen />);
    await screen.findByLabelText(/^Nike Air Max · 9 · Black · BIG,/);

    await fireEvent.press(screen.getByLabelText('Submit to supplier'));

    await waitFor(() => {
      // TanStack passes a context object as the second argument.
      expect(api.submitPurchaseOrder.mock.calls[0]?.[0]).toBe('po-1');
    });
  });

  it('shows the server’s wording when an action is refused', async () => {
    signedIn(MANAGER);
    mockParams = { id: 'po-1' };
    api.fetchPurchaseOrder.mockResolvedValue(detail({ status: 'DRAFT' }));
    api.submitPurchaseOrder.mockRejectedValue(
      new ApiError('A purchase order that is cancelled cannot be submitted.', {
        code: 'PURCHASE_ORDER_INVALID_STATUS',
        status: 409,
      }),
    );

    await renderWithProviders(<PurchaseDetailScreen />);
    await screen.findByLabelText(/^Nike Air Max · 9 · Black · BIG,/);

    await fireEvent.press(screen.getByLabelText('Submit to supplier'));

    expect(
      await screen.findByText('A purchase order that is cancelled cannot be submitted.'),
    ).toBeTruthy();
  });
});

/* ========================================================================= */
/* Creation                                                                  */
/* ========================================================================= */

describe('NewPurchaseScreen', () => {
  it('will not submit without a supplier and an item', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<NewPurchaseScreen />);

    await fireEvent.press(screen.getByLabelText('Save draft'));

    expect(api.createPurchaseOrder).not.toHaveBeenCalled();
    expect(await screen.findByText('Choose a supplier.')).toBeTruthy();
  });

  it('shows the three sections of the flow', async () => {
    // Sectioned rather than one long scroll — section 41.
    signedIn(MANAGER);

    await renderWithProviders(<NewPurchaseScreen />);

    expect(await screen.findByText('1 · SUPPLIER')).toBeTruthy();
    expect(screen.getByText(/2 · ITEMS/)).toBeTruthy();
    expect(screen.getByText('3 · DETAILS')).toBeTruthy();
  });

  it('searches the supplier list on the server', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<NewPurchaseScreen />);
    await fireEvent.press(screen.getByLabelText('Choose supplier'));

    await waitFor(() => {
      expect(api.fetchSuppliers).toHaveBeenCalledWith(
        // Only ACTIVE suppliers can take a new order.
        expect.objectContaining({ isActive: true }),
        expect.anything(),
      );
    });
  });
});

/* ========================================================================= */
/* Receiving                                                                 */
/* ========================================================================= */

describe('ReceiveScreen', () => {
  beforeEach(() => {
    mockParams = { id: 'po-1' };
  });

  it('refuses to render for an order that cannot take a delivery', async () => {
    signedIn(MANAGER);
    api.fetchPurchaseOrder.mockResolvedValue(detail({ status: 'CANCELLED' }));

    await renderWithProviders(<ReceiveScreen />);

    expect(await screen.findByText('Goods cannot be received')).toBeTruthy();
  });

  it('shows ordered, received and remaining per line', async () => {
    signedIn(MANAGER);
    api.fetchPurchaseOrder.mockResolvedValue(
      detail({
        status: 'PARTIAL',
        items: [
          {
            id: 'line-1',
            variant: VARIANT,
            orderedQuantity: 100,
            receivedQuantity: 60,
            remainingQuantity: 40,
            returnedQuantity: 0,
            returnableQuantity: 60,
            unitPurchasePricePaise: 320000,
            lineTotalPaise: 32_000_000,
          },
        ],
      }),
    );

    await renderWithProviders(<ReceiveScreen />);

    expect(await screen.findByText('Ordered 100 · Received 60')).toBeTruthy();
    expect(screen.getByText('40 remaining')).toBeTruthy();
  });

  it('requires a REVIEW step before anything is submitted', async () => {
    // Receiving moves real stock, so the summary is a separate screen state
    // reached by an explicit tap — not a dialog under a moving thumb.
    signedIn(MANAGER);
    api.receivePurchaseOrder.mockResolvedValue(receivingResult());

    await renderWithProviders(<ReceiveScreen />);
    await screen.findByText('100 remaining');

    await fireEvent.changeText(screen.getByLabelText(/Quantity for/), '40');
    await fireEvent.press(screen.getByLabelText('Review receipt'));

    // 'Confirm receipt' is both the heading and the button, so anchor on the
    // button's own label.
    expect(await screen.findByLabelText('Confirm receipt')).toBeTruthy();
    expect(screen.getByText('Going to')).toBeTruthy();
    // Nothing sent yet.
    expect(api.receivePurchaseOrder).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText('Confirm receipt'));

    await waitFor(() => {
      expect(api.receivePurchaseOrder).toHaveBeenCalledTimes(1);
    });
  });

  it('sends the location, the lines and an idempotency key', async () => {
    signedIn(MANAGER);
    api.receivePurchaseOrder.mockResolvedValue(receivingResult());

    await renderWithProviders(<ReceiveScreen />);
    await screen.findByText('100 remaining');

    await fireEvent.changeText(screen.getByLabelText(/Quantity for/), '60');
    await fireEvent.press(screen.getByLabelText('Review receipt'));
    await fireEvent.press(screen.getByLabelText('Confirm receipt'));

    await waitFor(() => {
      expect(api.receivePurchaseOrder).toHaveBeenCalledTimes(1);
    });

    const [orderId, body] = api.receivePurchaseOrder.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(orderId).toBe('po-1');
    expect(body).toMatchObject({
      location: 'GODOWN',
      lines: [{ purchaseOrderItem: 'line-1', quantity: 60 }],
    });
    expect(typeof body.idempotencyKey).toBe('string');
    // No variant and no price: both are settled by the order.
    expect((body.lines as Record<string, unknown>[])[0]).not.toHaveProperty('variant');
  });

  it('will not let a quantity exceed what remains', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<ReceiveScreen />);
    await screen.findByText('100 remaining');

    await fireEvent.changeText(screen.getByLabelText(/Quantity for/), '150');

    expect(await screen.findByText(/Only 100 remain/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Review receipt'));
    expect(screen.queryByText('Confirm receipt')).toBeNull();
  });

  it('reports what was received and whether the order is now complete', async () => {
    signedIn(MANAGER);
    api.receivePurchaseOrder.mockResolvedValue(receivingResult());

    await renderWithProviders(<ReceiveScreen />);
    await screen.findByText('100 remaining');

    await fireEvent.changeText(screen.getByLabelText(/Quantity for/), '60');
    await fireEvent.press(screen.getByLabelText('Review receipt'));
    await fireEvent.press(screen.getByLabelText('Confirm receipt'));

    expect(await screen.findByText('Receipt completed')).toBeTruthy();
    expect(screen.getByText('60 units added to Godown.')).toBeTruthy();
    expect(screen.getByText(/partially received — 40 still outstanding/)).toBeTruthy();
  });

  it('says so when the order becomes fully received', async () => {
    signedIn(MANAGER);
    api.receivePurchaseOrder.mockResolvedValue(
      receivingResult({
        order: detail({ status: 'RECEIVED', totalReceivedQuantity: 100 }),
      }),
    );

    await renderWithProviders(<ReceiveScreen />);
    await screen.findByText('100 remaining');

    await fireEvent.changeText(screen.getByLabelText(/Quantity for/), '100');
    await fireEvent.press(screen.getByLabelText('Review receipt'));
    await fireEvent.press(screen.getByLabelText('Confirm receipt'));

    expect(await screen.findByText(/is now fully received/)).toBeTruthy();
  });

  it('says plainly when a delivery was a replay rather than reporting it twice', async () => {
    // Somebody who tapped twice needs to know the stock moved once.
    signedIn(MANAGER);
    api.receivePurchaseOrder.mockResolvedValue(receivingResult({ replayed: true }));

    await renderWithProviders(<ReceiveScreen />);
    await screen.findByText('100 remaining');

    await fireEvent.changeText(screen.getByLabelText(/Quantity for/), '60');
    await fireEvent.press(screen.getByLabelText('Review receipt'));
    await fireEvent.press(screen.getByLabelText('Confirm receipt'));

    expect(await screen.findByText('Already recorded')).toBeTruthy();
    expect(screen.getByText(/nothing changed/)).toBeTruthy();
  });

  it('shows what actually remains when the server refuses', async () => {
    signedIn(MANAGER);
    api.receivePurchaseOrder.mockRejectedValue(
      new ApiError('Only 40 units remain to be received on this line.', {
        code: 'RECEIVING_EXCEEDS_ORDERED',
        status: 409,
        details: [
          { field: 'quantity', constraints: ['requested 60', 'remaining 40'] },
        ],
      }),
    );

    await renderWithProviders(<ReceiveScreen />);
    await screen.findByText('100 remaining');

    await fireEvent.changeText(screen.getByLabelText(/Quantity for/), '60');
    await fireEvent.press(screen.getByLabelText('Review receipt'));
    await fireEvent.press(screen.getByLabelText('Confirm receipt'));

    expect(
      await screen.findByText('Only 40 units remain to be received. You entered 60.'),
    ).toBeTruthy();
    expect(screen.getByText('No stock was changed. You can safely try again.')).toBeTruthy();
  });

  it('says nothing was changed when the server cannot guarantee atomicity', async () => {
    signedIn(MANAGER);
    api.receivePurchaseOrder.mockRejectedValue(
      new ApiError('x', { code: 'TRANSACTION_UNAVAILABLE', status: 503 }),
    );

    await renderWithProviders(<ReceiveScreen />);
    await screen.findByText('100 remaining');

    await fireEvent.changeText(screen.getByLabelText(/Quantity for/), '60');
    await fireEvent.press(screen.getByLabelText('Review receipt'));
    await fireEvent.press(screen.getByLabelText('Confirm receipt'));

    expect(await screen.findByText(/Stock changes are temporarily unavailable/)).toBeTruthy();
  });

  /* ------------------------------------------------------------------ */
  /* The retry contract                                                 */
  /* ------------------------------------------------------------------ */

  it('REUSES the idempotency key when a failed delivery is retried', async () => {
    // The whole point. A key minted per attempt would make the retry after a
    // timeout record the delivery a second time.
    signedIn(MANAGER);
    api.receivePurchaseOrder.mockRejectedValue(new ApiError('x', { code: 'TIMEOUT' }));

    await renderWithProviders(<ReceiveScreen />);
    await screen.findByText('100 remaining');

    await fireEvent.changeText(screen.getByLabelText(/Quantity for/), '60');
    await fireEvent.press(screen.getByLabelText('Review receipt'));

    await fireEvent.press(screen.getByLabelText('Confirm receipt'));
    await waitFor(() => {
      expect(api.receivePurchaseOrder).toHaveBeenCalledTimes(1);
    });

    await fireEvent.press(screen.getByLabelText('Confirm receipt'));
    await waitFor(() => {
      expect(api.receivePurchaseOrder).toHaveBeenCalledTimes(2);
    });

    const first = api.receivePurchaseOrder.mock.calls[0]![1] as { idempotencyKey: string };
    const second = api.receivePurchaseOrder.mock.calls[1]![1] as { idempotencyKey: string };
    expect(second.idempotencyKey).toBe(first.idempotencyKey);
  });

  it('does not retry automatically behind a spinner', async () => {
    // A silent retry leaves the person holding the phone unable to tell a slow
    // network from a refused delivery.
    signedIn(MANAGER);
    api.receivePurchaseOrder.mockRejectedValue(new ApiError('x', { code: 'NETWORK_ERROR' }));

    await renderWithProviders(<ReceiveScreen />);
    await screen.findByText('100 remaining');

    await fireEvent.changeText(screen.getByLabelText(/Quantity for/), '60');
    await fireEvent.press(screen.getByLabelText('Review receipt'));
    await fireEvent.press(screen.getByLabelText('Confirm receipt'));

    await waitFor(() => {
      // NOT "failed": a request that got no answer may still have been carried
      // out, and the app is not allowed to guess which.
      expect(screen.getByText("Couldn't confirm the receipt")).toBeTruthy();
    });
    expect(api.receivePurchaseOrder).toHaveBeenCalledTimes(1);
  });
});

/* ========================================================================= */
/* Returns to supplier                                                       */
/* ========================================================================= */

/** A fully received order with 10 already returned and 90 still returnable. */
function returnableDetail(overrides: Partial<PurchaseOrderDetail> = {}): PurchaseOrderDetail {
  return detail({
    status: 'RECEIVED',
    totalReceivedQuantity: 100,
    totalReturnedQuantity: 10,
    items: [
      {
        id: 'line-1',
        variant: VARIANT,
        orderedQuantity: 100,
        receivedQuantity: 100,
        remainingQuantity: 0,
        returnedQuantity: 10,
        returnableQuantity: 90,
        unitPurchasePricePaise: 320000,
        lineTotalPaise: 32_000_000,
      },
    ],
    ...overrides,
  });
}

function purchaseReturn(overrides: Partial<PurchaseReturn> = {}): PurchaseReturn {
  return {
    id: 'ret-1',
    purchaseOrder: 'po-1',
    purchaseOrderNumber: 'PO-2026-000124',
    location: 'SHOP',
    lines: [
      {
        id: 'retl-1',
        purchaseOrderItem: 'line-1',
        variant: VARIANT,
        quantity: 10,
        unitPurchasePricePaise: 320000,
        lineTotalPaise: 3_200_000,
        movementId: 'mv-9',
      },
    ],
    returnedBy: { id: 'user-1', name: 'Dhruw' },
    returnedAt: '2026-08-25T09:00:00.000Z',
    reason: 'Damaged soles',
    idempotencyKey: 'ret-key-1',
    totalQuantity: 10,
    totalValuePaise: 3_200_000,
    createdAt: '2026-08-25T09:00:00.000Z',
    ...overrides,
  };
}

function returnResult(overrides: Partial<PurchaseReturnResult> = {}): PurchaseReturnResult {
  return {
    purchaseReturn: purchaseReturn({ location: 'GODOWN' }),
    order: returnableDetail(),
    inventory: [{ id: 'inv-1', variantId: 'var-1', location: 'GODOWN', quantity: 20 }],
    movementIds: ['mv-9'],
    replayed: false,
    ...overrides,
  };
}

describe('PurchaseDetailScreen: returns to supplier', () => {
  beforeEach(() => {
    mockParams = { id: 'po-1' };
  });

  it('offers Return to supplier on a received order with something returnable', async () => {
    signedIn(MANAGER);
    api.fetchPurchaseOrder.mockResolvedValue(returnableDetail());

    await renderWithProviders(<PurchaseDetailScreen />);

    await fireEvent.press(await screen.findByLabelText('Return to supplier'));
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/purchases/return',
      params: { id: 'po-1' },
    });
  });

  it('withholds the return from STAFF, who lack purchase:return', async () => {
    signedIn(STAFF);
    api.fetchPurchaseOrder.mockResolvedValue(returnableDetail());

    await renderWithProviders(<PurchaseDetailScreen />);
    await screen.findByLabelText(/^Nike Air Max · 9 · Black · BIG,/);

    expect(screen.queryByLabelText('Return to supplier')).toBeNull();
  });

  it('does not offer a return before anything has arrived', async () => {
    signedIn(MANAGER);
    api.fetchPurchaseOrder.mockResolvedValue(detail({ status: 'PENDING' }));

    await renderWithProviders(<PurchaseDetailScreen />);
    await screen.findByLabelText(/^Nike Air Max · 9 · Black · BIG,/);

    expect(screen.queryByLabelText('Return to supplier')).toBeNull();
  });

  it('does not offer a return once everything received has gone back', async () => {
    signedIn(MANAGER);
    const base = returnableDetail();
    api.fetchPurchaseOrder.mockResolvedValue(
      returnableDetail({
        items: [{ ...base.items[0]!, returnedQuantity: 100, returnableQuantity: 0 }],
      }),
    );

    await renderWithProviders(<PurchaseDetailScreen />);
    await screen.findByLabelText(/^Nike Air Max · 9 · Black · BIG,/);

    expect(screen.queryByLabelText('Return to supplier')).toBeNull();
  });

  it('shows the returned quantity and the returns history', async () => {
    signedIn(MANAGER);
    api.fetchPurchaseOrder.mockResolvedValue(returnableDetail());
    api.fetchPurchaseReturns.mockResolvedValue(page([purchaseReturn()]));

    await renderWithProviders(<PurchaseDetailScreen />);

    expect(await screen.findByText('RETURNS TO SUPPLIER')).toBeTruthy();
    expect(screen.getByText('−10')).toBeTruthy();
    expect(screen.getByText('Damaged soles')).toBeTruthy();
    expect(screen.getByText('Returned to supplier')).toBeTruthy();
    // A Ret column only because something went back (headings are hidden from
    // screen readers: each row says it all).
    expect(screen.getByText('Ret', { includeHiddenElements: true })).toBeTruthy();
    expect(
      screen.getByLabelText(
        'Nike Air Max · 9 · Black · BIG, ordered 100, received 100, all received, 10 returned',
      ),
    ).toBeTruthy();
    expect(api.fetchPurchaseReturns).toHaveBeenCalled();
  });

  it('does not fetch the returns history without purchase:history', async () => {
    signedIn(['purchase:read']);
    api.fetchPurchaseOrder.mockResolvedValue(returnableDetail());

    await renderWithProviders(<PurchaseDetailScreen />);
    await screen.findByLabelText(/^Nike Air Max · 9 · Black · BIG,/);

    expect(api.fetchPurchaseReturns).not.toHaveBeenCalled();
  });
});

describe('ReturnScreen', () => {
  beforeEach(() => {
    mockParams = { id: 'po-1' };
    api.fetchPurchaseOrder.mockResolvedValue(returnableDetail());
  });

  it('refuses to render when nothing can be returned', async () => {
    signedIn(MANAGER);
    api.fetchPurchaseOrder.mockResolvedValue(detail({ status: 'PENDING' }));

    await renderWithProviders(<ReturnScreen />);

    expect(await screen.findByText('Nothing can be returned')).toBeTruthy();
  });

  it('caps each line at what can still be returned', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<ReturnScreen />);
    await screen.findByText('Up to 90 can be returned');

    await fireEvent.changeText(screen.getByLabelText(/Return quantity for/), '95');

    expect(await screen.findByText(/Only 90 can be returned/)).toBeTruthy();
    await fireEvent.press(screen.getByLabelText('Review return'));
    expect(screen.queryByLabelText('Confirm return')).toBeNull();
    expect(api.returnPurchaseOrder).not.toHaveBeenCalled();
  });

  it('reviews, then sends the location, the lines, the reason and an idempotency key', async () => {
    signedIn(MANAGER);
    api.returnPurchaseOrder.mockResolvedValue(returnResult());

    await renderWithProviders(<ReturnScreen />);
    await screen.findByText('Up to 90 can be returned');

    await fireEvent.changeText(screen.getByLabelText(/Return quantity for/), '4');
    await fireEvent.changeText(screen.getByLabelText('Reason (optional)'), 'Damaged soles');
    await fireEvent.press(screen.getByLabelText('Review return'));

    expect(await screen.findByLabelText('Confirm return')).toBeTruthy();
    expect(screen.getByText('Leaving from')).toBeTruthy();
    expect(api.returnPurchaseOrder).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText('Confirm return'));

    await waitFor(() => {
      expect(api.returnPurchaseOrder).toHaveBeenCalledTimes(1);
    });
    const [orderId, body] = api.returnPurchaseOrder.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(orderId).toBe('po-1');
    expect(body).toMatchObject({
      location: 'GODOWN',
      lines: [{ purchaseOrderItem: 'line-1', quantity: 4 }],
      reason: 'Damaged soles',
    });
    expect(typeof body.idempotencyKey).toBe('string');
    expect(await screen.findByText('Return recorded')).toBeTruthy();
  });

  it('shows a friendly message and says nothing changed when the server refuses', async () => {
    signedIn(MANAGER);
    api.returnPurchaseOrder.mockRejectedValue(
      new ApiError('server wording', { code: 'PURCHASE_RETURN_EXCEEDS_RECEIVED', status: 409 }),
    );

    await renderWithProviders(<ReturnScreen />);
    await screen.findByText('Up to 90 can be returned');

    await fireEvent.changeText(screen.getByLabelText(/Return quantity for/), '5');
    await fireEvent.press(screen.getByLabelText('Review return'));
    await fireEvent.press(screen.getByLabelText('Confirm return'));

    expect(
      await screen.findByText("You can't return more than was received on this line."),
    ).toBeTruthy();
    expect(screen.getByText('No stock was changed. You can safely try again.')).toBeTruthy();
  });

  it('explains a shortage at the chosen location', async () => {
    signedIn(MANAGER);
    api.returnPurchaseOrder.mockRejectedValue(
      new ApiError('Not enough stock.', { code: 'INSUFFICIENT_STOCK', status: 409 }),
    );

    await renderWithProviders(<ReturnScreen />);
    await screen.findByText('Up to 90 can be returned');

    await fireEvent.changeText(screen.getByLabelText(/Return quantity for/), '5');
    await fireEvent.press(screen.getByLabelText('Review return'));
    await fireEvent.press(screen.getByLabelText('Confirm return'));

    expect(await screen.findByText('No stock was changed. You can safely try again.')).toBeTruthy();
  });
});
