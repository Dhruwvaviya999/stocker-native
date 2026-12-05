/**
 * Scanning a barcode onto a purchase order (sections 26, 55 and 66).
 *
 * The real `purchases/new` screen, the real `PurchaseOrderForm`, the real
 * scanner — its state machine, its gate, its camera boundary — and the real
 * query layer. Only the four transports are mocked, and the camera is the
 * in-memory one from `jest.setup.ts`, so a detection here travels the same path
 * a detection on a device does.
 *
 * THE TWO FACTS THAT MATTER MOST, and the reason this file is separate from
 * `purchasing-screens.spec.tsx`:
 *
 *   1. A scanned line is prefilled with the PURCHASE price. Reaching for
 *      `effectiveSellingPricePaise` here would put the shop's own retail price
 *      on an order to its supplier, and every figure downstream — the line
 *      total, the subtotal, the valuation of what arrives — would be wrong in
 *      the same direction.
 *   2. NOTHING MOVES STOCK. An order is a commitment; goods arrive at
 *      receiving, which is a separate operation with its own permission and its
 *      own idempotency key. Every mutating inventory call and the receive route
 *      are asserted to be untouched.
 */

import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';

import NewPurchaseScreen from '@/app/(app)/purchases/new';
import type { ProductDetail, ProductListItem } from '@/features/catalog';
import type { BarcodeLookup } from '@/features/scanner';
import { getMockCamera, scanBarcode } from '@/jest.setup';
import { ApiError } from '@/lib/api';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { PurchaseOrderInput } from './api';
import type { PurchaseOrderDetail, Supplier } from './types';
import { VariantPicker } from './variant-picker';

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
  createPurchaseOrder: jest.fn(),
  updatePurchaseOrder: jest.fn(),
  submitPurchaseOrder: jest.fn(),
  cancelPurchaseOrder: jest.fn(),
  receivePurchaseOrder: jest.fn(),
}));

/** The catalog transport, for the variant picker beside the scan button. */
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

/** The scanner's one read. There is deliberately nothing else on it. */
jest.mock('@/features/scanner/api', () => ({
  fetchVariantByBarcode: jest.fn(),
}));

/**
 * The inventory transport, mocked in full so the mutating half can be asserted
 * SILENT. Drafting an order must not call any of it.
 */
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
  | 'createPurchaseOrder'
  | 'updatePurchaseOrder'
  | 'submitPurchaseOrder'
  | 'cancelPurchaseOrder'
  | 'receivePurchaseOrder',
  jest.Mock
>;

/** Named keys as well as the index signature — `noUncheckedIndexedAccess`
 *  would otherwise make every lookup possibly undefined. */
const api = jest.requireMock('@/features/purchasing/api') as PurchasingApiMocks;
const catalogApi = jest.requireMock('@/features/catalog/api') as Record<
  'fetchProducts' | 'fetchProduct',
  jest.Mock
> &
  Record<string, jest.Mock>;
const scannerApi = jest.requireMock('@/features/scanner/api') as Record<
  'fetchVariantByBarcode',
  jest.Mock
>;
const inventoryApi = jest.requireMock('@/features/inventory/api') as Record<
  'stockIn' | 'stockOut' | 'stockReturn' | 'stockAdjust' | 'stockTransfer',
  jest.Mock
> &
  Record<string, jest.Mock>;

const allMocks: jest.Mock[] = [
  ...Object.values(api),
  ...Object.values(catalogApi),
  ...Object.values(scannerApi),
  ...Object.values(inventoryApi),
];

/** Everything on the inventory transport that would MOVE stock. */
const STOCK_MOVES = ['stockIn', 'stockOut', 'stockReturn', 'stockAdjust', 'stockTransfer'] as const;

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const AIR_MAX_BARCODE = '8901234567890';
const PEGASUS_BARCODE = '8909876543210';
const RETIRED_BARCODE = '8901111111119';

/**
 * The purchase and selling prices are deliberately far apart, and neither is a
 * round multiple of the other: an assertion on ₹3,000 could not pass by
 * accident if the form reached for the ₹4,500 the shop sells it at.
 */
const AIR_MAX: BarcodeLookup = {
  variant: {
    id: 'var-1',
    sku: 'AIR-1024-9-BLK',
    sizeType: 'BIG',
    barcode: AIR_MAX_BARCODE,
    size: '9',
    color: 'Black',
    effectiveSellingPricePaise: 450000,
    effectivePurchasePricePaise: 300000,
    isActive: true,
  },
  product: {
    id: 'prod-1',
    articleNo: 'AIR-1024',
    articleName: 'Nike Air Max',
    unit: 'PIECE',
    primaryImage: null,
    isActive: true,
  },
};

const PEGASUS: BarcodeLookup = {
  variant: {
    id: 'var-2',
    sku: 'PEG-2048-8-WHT',
    sizeType: 'BIG',
    barcode: PEGASUS_BARCODE,
    size: '8',
    color: 'White',
    effectiveSellingPricePaise: 620000,
    effectivePurchasePricePaise: 415000,
    isActive: true,
  },
  product: {
    id: 'prod-2',
    articleNo: 'PEG-2048',
    articleName: 'Nike Pegasus',
    unit: 'PIECE',
    primaryImage: null,
    isActive: true,
  },
};

/** Discontinued. The server refuses to order it, so the form must not offer to. */
const RETIRED: BarcodeLookup = {
  variant: {
    id: 'var-3',
    sku: 'OLD-0001-7-RED',
    sizeType: 'BIG',
    barcode: RETIRED_BARCODE,
    size: '7',
    color: 'Red',
    effectiveSellingPricePaise: 210000,
    effectivePurchasePricePaise: 140000,
    isActive: false,
  },
  product: {
    id: 'prod-3',
    articleNo: 'OLD-0001',
    articleName: 'Old Runner',
    unit: 'PIECE',
    primaryImage: null,
    isActive: true,
  },
};

const CATALOG: Readonly<Record<string, BarcodeLookup>> = {
  [AIR_MAX_BARCODE]: AIR_MAX,
  [PEGASUS_BARCODE]: PEGASUS,
  [RETIRED_BARCODE]: RETIRED,
};

function supplier(overrides: Partial<Supplier> = {}): Supplier {
  return {
    id: 'sup-1',
    name: 'ABC Footwear',
    contactPerson: 'Ravi Menon',
    contacts: [],
    isActive: true,
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
    ...overrides,
  };
}

function createdOrder(): PurchaseOrderDetail {
  return {
    id: 'po-9',
    purchaseOrderNumber: 'PO-2026-000199',
    supplier: { id: 'sup-1', name: 'ABC Footwear', isActive: true },
    status: 'DRAFT',
    orderDate: '2026-08-26T00:00:00.000Z',
    itemCount: 1,
    totalOrderedQuantity: 1,
    totalReceivedQuantity: 0,
    totalReturnedQuantity: 0,
    subtotalPaise: 300000,
    items: [],
    createdAt: '2026-08-26T00:00:00.000Z',
    updatedAt: '2026-08-26T00:00:00.000Z',
  };
}

function productListItem(): ProductListItem {
  return {
    id: 'prod-1',
    articleNo: 'AIR-1024',
    articleName: 'Nike Air Max',
    brand: null,
    category: null,
    baseSellingPricePaise: 450000,
    unit: 'PIECE',
    primaryImage: null,
    variantCount: 1,
    isActive: true,
    createdAt: '2026-08-01T00:00:00.000Z',
  };
}

function productDetail(): ProductDetail {
  return {
    id: 'prod-1',
    articleNo: 'AIR-1024',
    articleName: 'Nike Air Max',
    brand: null,
    category: null,
    basePurchasePricePaise: 300000,
    baseSellingPricePaise: 450000,
    unit: 'PIECE',
    images: [],
    variants: [
      {
        id: 'var-1',
        sku: 'AIR-1024-9-BLK',
        sizeType: 'BIG',
        barcode: AIR_MAX_BARCODE,
        size: '9',
        color: 'Black',
        effectiveSellingPricePaise: 450000,
        effectivePurchasePricePaise: 300000,
        isActive: true,
      },
    ],
    isActive: true,
    createdAt: '2026-08-01T00:00:00.000Z',
    updatedAt: '2026-08-01T00:00:00.000Z',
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

const MANAGER = [
  'supplier:read',
  'purchase:read',
  'purchase:history',
  'purchase:create',
  'purchase:update',
  'purchase:submit',
  'purchase:cancel',
  'purchase:receive',
];

/* -------------------------------------------------------------------------- */
/* Driving the form                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Held so the cache can be dropped between tests.
 *
 * A scan lookup is fetched with a 60-second `gcTime` — long on purpose, so a
 * label held steady costs one round trip — and React Query schedules a real
 * timer to collect it. Nineteen of those keep the Jest worker alive long after
 * the last assertion, so each test's client is cleared when it ends.
 */
let queryClient: QueryClient | null = null;

/** Renders the real screen and waits for the items section to appear. */
async function renderNewOrder(): Promise<void> {
  const rendered = await renderWithProviders(<NewPurchaseScreen />);
  queryClient = rendered.queryClient;
  await screen.findByText(/2 · ITEMS/);
}

/** The PO form refuses to submit without one, so every path starts here. */
async function chooseSupplier(): Promise<void> {
  await fireEvent.press(screen.getByLabelText('Choose supplier'));
  await fireEvent.press(await screen.findByLabelText('ABC Footwear'));
  await waitFor(() => {
    expect(screen.queryByText('Select supplier')).toBeNull();
  });
}

async function openScanner(): Promise<void> {
  await fireEvent.press(screen.getByLabelText('Scan'));
  await screen.findByText('Ready to scan');
}

/**
 * Puts one code in front of the camera and waits for the scanner to settle.
 *
 * WRAPPED IN `act` because a detection is not an RNTL event: it arrives on the
 * camera's own callback, the way a native decoder delivers one, so the reducer
 * dispatch behind it has to be flushed deliberately.
 *
 * Settling is defined as leaving BOTH live states — `scanning` announces "Ready
 * to scan" and `resolving` announces "Looking up <code>". Waiting on the
 * absence of only the first would return while the lookup was still in flight.
 */
async function detect(code: string): Promise<void> {
  let accepted = false;
  await act(async () => {
    accepted = scanBarcode(code);
  });
  // `false` would mean the camera was never handed a handler — a real outcome
  // the scanner has, and never the one a test meant to exercise.
  expect(accepted).toBe(true);

  await waitFor(() => {
    expect(screen.queryByText(`Looking up ${code}`)).toBeNull();
    expect(screen.queryByText('Ready to scan')).toBeNull();
  });
}

async function closeScanner(): Promise<void> {
  await fireEvent.press(screen.getByLabelText('Close scanner'));
  await waitFor(() => {
    expect(screen.queryByLabelText('Close scanner')).toBeNull();
  });
}

/**
 * The whole gesture: open the sheet, scan once, close it.
 *
 * CLOSING IS WHAT MAKES A SECOND SCAN OF THE SAME CODE POSSIBLE. A resolved
 * scanner stops honouring detections — the camera is not even handed a
 * handler — and the scan gate remembers the code it just accepted. Closing the
 * sheet releases the camera and resets the gate, which is exactly what somebody
 * scanning a second carton of the same article does.
 */
async function scanOnce(code: string): Promise<void> {
  await openScanner();
  await detect(code);
  await closeScanner();
}

/** A line's fields are named after the line: "Quantity for Nike Air Max · 9 · Black · BIG". */
const QUANTITY = /^Quantity for /;
/** The rate is shown, not typed: "Rate for Nike Air Max · 9 · Black · BIG, ₹3,000". */
const RATE = /^Rate for /;

/** The value a field is currently showing, by its accessible name. */
function fieldValue(label: string | RegExp, index = 0): unknown {
  return screen.getAllByLabelText(label)[index]?.props.value;
}

/** The rate a line shows. */
function rateShown(index = 0): unknown {
  return screen.getAllByLabelText(RATE)[index]?.props.children;
}

function expectNoStockMoved(): void {
  for (const name of STOCK_MOVES) {
    expect(inventoryApi[name]).not.toHaveBeenCalled();
  }
  // Receiving is a separate operation, with its own permission and its own
  // idempotency key. Drafting an order never touches it.
  expect(api.receivePurchaseOrder).not.toHaveBeenCalled();
}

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
  api.createPurchaseOrder.mockResolvedValue(createdOrder());
  catalogApi.fetchProducts.mockResolvedValue(page([productListItem()]));
  catalogApi.fetchProduct.mockResolvedValue(productDetail());

  scannerApi.fetchVariantByBarcode.mockImplementation((barcode: string) => {
    const lookup = CATALOG[barcode];
    return lookup === undefined
      ? Promise.reject(
          new ApiError('No product in this company carries that barcode.', {
            code: 'NOT_FOUND',
            status: 404,
          }),
        )
      : Promise.resolve(lookup);
  });
});

afterEach(() => {
  queryClient?.clear();
  queryClient = null;
});

/* ========================================================================= */
/* The affordance                                                            */
/* ========================================================================= */

describe('the items section', () => {
  it('offers scanning ALONGSIDE the picker, not instead of it', async () => {
    // Both, deliberately. A shelf of cartons is scanned; an order placed from a
    // supplier's price list is typed, and the barcode may not be to hand.
    signedIn(MANAGER);

    await renderNewOrder();

    expect(screen.getByLabelText('Scan')).toBeTruthy();
    expect(screen.getByLabelText('Add item')).toBeTruthy();
  });

  it('holds the camera closed until somebody asks for it', async () => {
    // Section 55: the camera is opened by an intent, never by a screen
    // appearing. The sheet is mounted from the start and must still be dark.
    signedIn(MANAGER);

    await renderNewOrder();

    expect(getMockCamera().active).toBe(0);
    expect(screen.queryByText('Ready to scan')).toBeNull();

    await fireEvent.press(screen.getByLabelText('Scan'));

    expect(await screen.findByText('Ready to scan')).toBeTruthy();
    expect(getMockCamera().active).toBe(1);
  });

  it('releases the camera when the sheet is closed', async () => {
    signedIn(MANAGER);

    await renderNewOrder();

    await openScanner();
    expect(getMockCamera().active).toBe(1);

    await closeScanner();

    // Unmounted, not merely paused — `CameraView`'s own `active` prop is
    // iOS-only, so unmounting is the portable release.
    expect(getMockCamera().active).toBe(0);
    expect(scanBarcode(AIR_MAX_BARCODE)).toBe(false);
  });
});

/* ========================================================================= */
/* A scan becomes a line                                                     */
/* ========================================================================= */

describe('scanning onto a purchase order', () => {
  it('adds a line at quantity 1, prefilled with the PURCHASE price', async () => {
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await scanOnce(AIR_MAX_BARCODE);

    // Under its article's heading, as a row naming the variant.
    expect(await screen.findByText('Nike Air Max')).toBeTruthy();
    expect(screen.getByText('AIR-1024')).toBeTruthy();
    expect(screen.getByText('9 · Black · BIG')).toBeTruthy();
    expect(screen.getByText(/2 · ITEMS \(1\)/)).toBeTruthy();

    expect(fieldValue(QUANTITY)).toBe('1');
    // ₹3,000 — `effectivePurchasePricePaise`. The ₹4,500 this variant SELLS for
    // must not appear anywhere on an order to a supplier.
    expect(rateShown()).toBe('₹3,000');
    expect(screen.queryByText('₹4,500')).toBeNull();
  });

  it('asks the server for the code that was read, and nothing else', async () => {
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await scanOnce(AIR_MAX_BARCODE);

    expect(scannerApi.fetchVariantByBarcode).toHaveBeenCalledWith(AIR_MAX_BARCODE, expect.anything());
  });

  it('names the item and its running quantity in the sheet, without closing it', async () => {
    // The next carton is already in the other hand — a scan must not interrupt.
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await openScanner();
    await detect(AIR_MAX_BARCODE);

    expect(screen.getByText('On this order')).toBeTruthy();
    expect(screen.getByLabelText('Close scanner')).toBeTruthy();
    // Still the scanner's own line, sitting under a live viewfinder.
    expect(getMockCamera().active).toBe(1);
  });

  it('INCREMENTS the existing line rather than adding a second one', async () => {
    // Lines are keyed by variant id, so a second line for the same variant
    // would share a React key and every edit would land on both. Scanning the
    // same carton twice means "order two".
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await scanOnce(AIR_MAX_BARCODE);
    expect(fieldValue(QUANTITY)).toBe('1');

    await scanOnce(AIR_MAX_BARCODE);

    await waitFor(() => {
      expect(fieldValue(QUANTITY)).toBe('2');
    });
    expect(screen.getAllByLabelText(QUANTITY)).toHaveLength(1);
    expect(screen.getAllByText('9 · Black · BIG')).toHaveLength(1);
    expect(screen.getByText(/2 · ITEMS \(1\)/)).toBeTruthy();
    // The price is a negotiated figure. A second scan is not a request to
    // restore the catalog default, so it is left exactly as it was.
    expect(rateShown()).toBe('₹3,000');
  });

  it('keeps a hand-edited quantity when the same item is scanned again', async () => {
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await scanOnce(AIR_MAX_BARCODE);
    await fireEvent.changeText(screen.getByLabelText(QUANTITY), '12');

    await scanOnce(AIR_MAX_BARCODE);

    await waitFor(() => {
      expect(fieldValue(QUANTITY)).toBe('13');
    });
  });

  it('adds a SECOND line for a different variant', async () => {
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await scanOnce(AIR_MAX_BARCODE);
    await scanOnce(PEGASUS_BARCODE);

    expect(await screen.findByText('Nike Pegasus')).toBeTruthy();
    expect(screen.getByText('8 · White · BIG')).toBeTruthy();
    expect(screen.getByText('Nike Air Max')).toBeTruthy();
    expect(screen.getByText('9 · Black · BIG')).toBeTruthy();
    expect(screen.getByText(/2 · ITEMS \(2\)/)).toBeTruthy();

    expect(screen.getAllByLabelText(QUANTITY)).toHaveLength(2);
    expect(fieldValue(QUANTITY, 0)).toBe('1');
    expect(fieldValue(QUANTITY, 1)).toBe('1');
    // Each line takes its OWN purchase price.
    expect(rateShown(0)).toBe('₹3,000');
    expect(rateShown(1)).toBe('₹4,150');
  });

  it('will not put an inactive variant on the order, and says why', async () => {
    // The server refuses to order one, so adding the line would only produce a
    // rejection after the person had moved on to the next carton.
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await openScanner();
    await detect(RETIRED_BARCODE);

    expect(
      screen.getByText('This item is inactive and cannot be ordered, so it was not added.'),
    ).toBeTruthy();
    expect(screen.getByText('Old Runner · 7 · Red · BIG')).toBeTruthy();

    await closeScanner();

    expect(screen.getByText(/2 · ITEMS \(0\)/)).toBeTruthy();
    expect(screen.getByText(/No items yet/)).toBeTruthy();
    expect(screen.queryByLabelText(QUANTITY)).toBeNull();
  });
});

/* ========================================================================= */
/* Nothing here moves stock                                                  */
/* ========================================================================= */

describe('a scanned order and the stock ledger', () => {
  it('MOVES NO STOCK — not on the scan, not on the save', async () => {
    // An order is a commitment to a supplier. The goods arrive at receiving,
    // which is a separate operation with its own permission and its own
    // idempotency key. This is the assertion that keeps the two apart.
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await scanOnce(AIR_MAX_BARCODE);
    await scanOnce(PEGASUS_BARCODE);

    expectNoStockMoved();

    await fireEvent.press(screen.getByLabelText('Save draft'));
    await waitFor(() => {
      expect(api.createPurchaseOrder).toHaveBeenCalledTimes(1);
    });

    expectNoStockMoved();
  });

  it('creates a DRAFT rather than placing the order', async () => {
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await scanOnce(AIR_MAX_BARCODE);
    await fireEvent.press(screen.getByLabelText('Save draft'));

    await waitFor(() => {
      expect(api.createPurchaseOrder).toHaveBeenCalledTimes(1);
    });
    // Committing to a supplier is a separate, deliberate act on the detail
    // screen — never a side effect of scanning a shelf.
    expect(api.submitPurchaseOrder).not.toHaveBeenCalled();
  });
});

/* ========================================================================= */
/* What is sent                                                              */
/* ========================================================================= */

describe('submitting a scanned order', () => {
  it('sends the purchasing item shape, with the purchase price in paise', async () => {
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await scanOnce(AIR_MAX_BARCODE);
    await scanOnce(AIR_MAX_BARCODE);
    await scanOnce(PEGASUS_BARCODE);

    await fireEvent.press(screen.getByLabelText('Save draft'));
    await waitFor(() => {
      expect(api.createPurchaseOrder).toHaveBeenCalledTimes(1);
    });

    // Exact, not `objectContaining`: an extra field here is a 400 from the
    // server's DTO, and a missing one is a line it cannot price.
    expect(api.createPurchaseOrder.mock.calls[0]?.[0]).toEqual({
      supplier: 'sup-1',
      items: [
        { variant: 'var-1', orderedQuantity: 2, unitPurchasePricePaise: 300000 },
        { variant: 'var-2', orderedQuantity: 1, unitPurchasePricePaise: 415000 },
      ],
    });
  });

  it('uses purchasing’s field names, NOT the sale’s', async () => {
    // `orderedQuantity` / `unitPurchasePricePaise` here; `quantity` /
    // `unitPricePaise` on a sale. The two forms look alike and the server
    // rejects the wrong pair, so this is pinned rather than assumed.
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await scanOnce(AIR_MAX_BARCODE);
    await fireEvent.press(screen.getByLabelText('Save draft'));
    await waitFor(() => {
      expect(api.createPurchaseOrder).toHaveBeenCalledTimes(1);
    });

    const input = api.createPurchaseOrder.mock.calls[0]?.[0] as PurchaseOrderInput;
    const item = input.items[0];
    expect(item).toEqual({
      variant: 'var-1',
      orderedQuantity: 1,
      unitPurchasePricePaise: 300000,
    });
    expect(item).not.toHaveProperty('quantity');
    expect(item).not.toHaveProperty('unitPricePaise');
    // The VARIANT id, never the SKU or the barcode that was read.
    expect(item?.variant).toBe('var-1');
  });

  it('sends the catalog purchase price, which is shown rather than typed', async () => {
    // The rate is set on the product; a field for it on every line was clutter.
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await scanOnce(AIR_MAX_BARCODE);
    expect(screen.queryByLabelText(/^Unit price for /)).toBeNull();
    expect(rateShown()).toBe('₹3,000');

    await fireEvent.press(screen.getByLabelText('Save draft'));
    await waitFor(() => {
      expect(api.createPurchaseOrder).toHaveBeenCalledTimes(1);
    });

    const input = api.createPurchaseOrder.mock.calls[0]?.[0] as PurchaseOrderInput;
    expect(input.items[0]?.unitPurchasePricePaise).toBe(300000);
  });

  it('refuses to save a scanned line with no supplier', async () => {
    signedIn(MANAGER);

    await renderNewOrder();

    await scanOnce(AIR_MAX_BARCODE);
    await fireEvent.press(screen.getByLabelText('Save draft'));

    expect(api.createPurchaseOrder).not.toHaveBeenCalled();
    expect(await screen.findByText('Choose a supplier.')).toBeTruthy();
  });
});

/* ========================================================================= */
/* The picker still works                                                    */
/* ========================================================================= */

describe('the picker path', () => {
  it('still adds a line, prefilled from the same purchase price', async () => {
    // A regression guard. The scanner reuses `addOrIncrementLine`, so a change
    // made for scanning lands on the typed path too.
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await fireEvent.press(screen.getByLabelText('Add item'));
    await fireEvent.press(await screen.findByLabelText('Nike Air Max'));
    await fireEvent.press(await screen.findByLabelText('AIR-1024-9-BLK, 9 · Black · BIG'));

    expect(
      await screen.findByLabelText('Quantity for Nike Air Max · 9 · Black · BIG'),
    ).toBeTruthy();
    expect(fieldValue(QUANTITY)).toBe('1');
    expect(rateShown()).toBe('₹3,000');

    // The catalog was searched on the SERVER — never loaded to be filtered here.
    expect(catalogApi.fetchProducts).toHaveBeenCalledWith(
      expect.objectContaining({ isActive: true }),
      expect.anything(),
    );
    expectNoStockMoved();
  });

  it('marks a scanned variant as already on the order when the picker reopens', async () => {
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await scanOnce(AIR_MAX_BARCODE);

    await fireEvent.press(screen.getByLabelText('Add item'));
    await fireEvent.press(await screen.findByLabelText('Nike Air Max'));

    const row = await screen.findByLabelText('AIR-1024-9-BLK, 9 · Black · BIG');
    expect(row.props.accessibilityState).toMatchObject({ disabled: true });
    expect(within(row).getByText('On order')).toBeTruthy();
  });

  it('sends one line when the same variant is both picked and scanned', async () => {
    signedIn(MANAGER);

    await renderNewOrder();
    await chooseSupplier();

    await fireEvent.press(screen.getByLabelText('Add item'));
    await fireEvent.press(await screen.findByLabelText('Nike Air Max'));
    await fireEvent.press(await screen.findByLabelText('AIR-1024-9-BLK, 9 · Black · BIG'));
    await screen.findByLabelText('Quantity for Nike Air Max · 9 · Black · BIG');

    await scanOnce(AIR_MAX_BARCODE);

    await fireEvent.press(screen.getByLabelText('Save draft'));
    await waitFor(() => {
      expect(api.createPurchaseOrder).toHaveBeenCalledTimes(1);
    });

    expect(api.createPurchaseOrder.mock.calls[0]?.[0]).toEqual({
      supplier: 'sup-1',
      items: [{ variant: 'var-1', orderedQuantity: 2, unitPurchasePricePaise: 300000 }],
    });
  });
});

/* ========================================================================= */
/* The picker, borrowed                                                      */
/* ========================================================================= */

describe('the picker in another form', () => {
  // The stock transfer form reuses this picker. Its wording is passed in, so a
  // transfer never reads "On order" or mentions purchase orders; the order
  // form keeps the defaults asserted above.
  it('badges an already-added variant with the wording it is given', async () => {
    signedIn(MANAGER);

    const rendered = await renderWithProviders(
      <VariantPicker
        visible
        onClose={jest.fn()}
        onPick={jest.fn()}
        excludeVariantIds={['var-1']}
        addedLabel="Added"
      />,
    );
    queryClient = rendered.queryClient;

    await fireEvent.press(await screen.findByLabelText('Nike Air Max'));
    const row = await screen.findByLabelText('AIR-1024-9-BLK, 9 · Black · BIG');
    expect(within(row).getByText('Added')).toBeTruthy();
    expect(within(row).queryByText('On order')).toBeNull();
  });

  it('says the catalog is empty, without talking about purchase orders', async () => {
    signedIn(MANAGER);
    catalogApi.fetchProducts.mockResolvedValue(page([]));

    const rendered = await renderWithProviders(
      <VariantPicker
        visible
        onClose={jest.fn()}
        onPick={jest.fn()}
      />,
    );
    queryClient = rendered.queryClient;

    expect(await screen.findByText('No products yet')).toBeTruthy();
    expect(screen.queryByText(/purchase order/)).toBeNull();
  });
});

/* ========================================================================= */
/* Arriving from a stock screen                                              */
/* ========================================================================= */

describe('arriving from a stock screen', () => {
  const FROM_STOCK = {
    variantId: 'var-1',
    productId: 'prod-1',
    label: 'Nike Air Max',
    quantity: '46',
  };

  it('starts the order with the item at its purchase price, read from the catalog', async () => {
    signedIn(MANAGER);
    mockParams = FROM_STOCK;

    await renderNewOrder();

    expect(screen.getByText('9 · Black · BIG')).toBeTruthy();
    expect(fieldValue(QUANTITY)).toBe('46');
    expect(rateShown()).toBe('₹3,000');
    expect(catalogApi.fetchProduct).toHaveBeenCalledWith('prod-1', expect.anything());
  });

  it('puts it in its size run when another size is added', async () => {
    signedIn(MANAGER);
    mockParams = FROM_STOCK;
    const product = productDetail();
    const nine = product.variants[0]!;
    catalogApi.fetchProduct.mockResolvedValue({
      ...product,
      variants: [nine, { ...nine, id: 'var-8', sku: 'AIR-1024-8-BLK', barcode: '8901234567812', size: '8' }],
    });

    await renderNewOrder();
    await fireEvent.press(screen.getByLabelText('Add item'));
    await fireEvent.press(await screen.findByLabelText('Nike Air Max'));
    await fireEvent.press(await screen.findByLabelText('AIR-1024-8-BLK, 8 · Black · BIG'));

    // 8 above 9, though 9 was on the order first.
    await waitFor(() => {
      expect(
        screen.getAllByLabelText(QUANTITY).map((field) => field.props.accessibilityLabel as string),
      ).toEqual([
        'Quantity for Nike Air Max · 8 · Black · BIG',
        'Quantity for Nike Air Max · 9 · Black · BIG',
      ]);
    });
  });

  it('opens empty, and says so, when the item cannot be loaded', async () => {
    signedIn(MANAGER);
    mockParams = FROM_STOCK;
    catalogApi.fetchProduct.mockRejectedValue(new Error('offline'));

    await renderNewOrder();

    expect(screen.getByText("Couldn't load Nike Air Max. Add it with Add item.")).toBeTruthy();
    expect(screen.queryByLabelText(QUANTITY)).toBeNull();
  });

  it('leaves out an item that is no longer on sale', async () => {
    signedIn(MANAGER);
    mockParams = FROM_STOCK;
    const product = productDetail();
    catalogApi.fetchProduct.mockResolvedValue({
      ...product,
      variants: [{ ...product.variants[0]!, isActive: false }],
    });

    await renderNewOrder();

    expect(screen.getByText('Nike Air Max is no longer on sale, so it was not added.')).toBeTruthy();
    expect(screen.queryByLabelText(QUANTITY)).toBeNull();
  });
});
