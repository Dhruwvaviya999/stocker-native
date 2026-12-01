/**
 * Scanning a barcode into the inventory workflow, end to end.
 *
 * The whole point of these tests is that Phase 9 added a CAMERA and nothing
 * else. A scan is a read that lands somebody on a screen that already existed —
 * the same `/inventory/[id]` detail, the same `/inventory/operation` form, the
 * same `stockIn`/`stockOut` transport — so the assertions here are mostly about
 * what the scanner does NOT do: it does not fetch stock it may not read, it
 * does not move stock on its own, and there is no second stock form or second
 * stock mutation hiding in `features/scanner`.
 *
 * Only the transport is mocked. The camera is the in-memory stand-in from
 * `camera-mock.tsx`, so the reducer, the four scan gates, the lookup cache, the
 * permission gating and the real design system all run.
 */

import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';

import InventoryTabScreen from '@/app/(app)/(tabs)/inventory';
import ProductsTabScreen from '@/app/(app)/(tabs)/products';
import StockOperationScreen from '@/app/(app)/inventory/operation';
import ScanScreen from '@/app/(app)/scan';
import type { BarcodeLookup } from '@/features/scanner';
import { scanBarcode } from '@/jest.setup';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { createTestQueryClient, renderWithProviders } from '@/test-utils';

import type { Inventory, InventoryProduct, Movement, StockMutationResult } from './types';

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
  useFocusEffect: (callback: () => undefined | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const React = require('react') as typeof import('react');
    React.useEffect(callback, [callback]);
  },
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

jest.mock('@/features/scanner/api', () => ({
  fetchVariantByBarcode: jest.fn(),
}));

jest.mock('@/features/catalog/api', () => ({
  fetchCategories: jest.fn(),
  createCategory: jest.fn(),
  updateCategory: jest.fn(),
  setCategoryStatus: jest.fn(),
  fetchBrands: jest.fn(),
  createBrand: jest.fn(),
  updateBrand: jest.fn(),
  setBrandStatus: jest.fn(),
  fetchProducts: jest.fn(),
  fetchProduct: jest.fn(),
  createProduct: jest.fn(),
  updateProduct: jest.fn(),
  setProductStatus: jest.fn(),
  addProductVariant: jest.fn(),
  updateProductVariant: jest.fn(),
  deactivateProductVariant: jest.fn(),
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
  | 'stockTransfer',
  jest.Mock
>;

type CatalogApiMocks = Record<
  | 'fetchCategories'
  | 'createCategory'
  | 'updateCategory'
  | 'setCategoryStatus'
  | 'fetchBrands'
  | 'createBrand'
  | 'updateBrand'
  | 'setBrandStatus'
  | 'fetchProducts'
  | 'fetchProduct'
  | 'createProduct'
  | 'updateProduct'
  | 'setProductStatus'
  | 'addProductVariant'
  | 'updateProductVariant'
  | 'deactivateProductVariant',
  jest.Mock
>;

const api = jest.requireMock('@/features/inventory/api') as InventoryApiMocks;
const catalogApi = jest.requireMock('@/features/catalog/api') as CatalogApiMocks;
const scannerApi = jest.requireMock('@/features/scanner/api') as {
  fetchVariantByBarcode: jest.Mock;
};

/** Every function that CHANGES stock. Several tests assert none of them ran. */
const mutations: jest.Mock[] = [
  api.stockIn,
  api.stockOut,
  api.stockAdjust,
  api.stockTransfer,
  api.stockReturn,
];

const allMocks: jest.Mock[] = [
  ...Object.values(api),
  ...Object.values(catalogApi),
  scannerApi.fetchVariantByBarcode,
];

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const BARCODE = '8901234567890';

/** What `describeScan` renders — the one label a scan is named by. */
const SCANNED = 'Nike Air Max · 9 · Black · BIG';

const LOOKUP: BarcodeLookup = {
  variant: {
    id: 'var-1',
    sku: 'AIR-1024-9-BLK',
    sizeType: 'BIG',
    barcode: BARCODE,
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

const PRODUCT: InventoryProduct = {
  productId: 'prod-1',
  articleNo: 'AIR-1024',
  articleName: 'Nike Air Max',
  variantId: 'var-1',
  sku: 'AIR-1024-9-BLK',
  sizeType: 'BIG',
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

function mutationResult(overrides: Partial<StockMutationResult> = {}): StockMutationResult {
  return {
    inventory: [position({ quantity: 33 })],
    movements: [movement()],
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

const PRODUCT_LIST_ITEM = {
  id: 'prod-1',
  articleNo: 'AIR-1024',
  articleName: 'Nike Air Max',
  brand: { id: 'brand-1', name: 'Nike', isActive: true },
  category: { id: 'cat-1', name: 'Shoes', isActive: true },
  baseSellingPricePaise: 499900,
  unit: 'PAIR' as const,
  primaryImage: null,
  variantCount: 2,
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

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
  'product:read',
  'inventory:read',
  'inventory:history',
  'inventory:stock_in',
  'inventory:stock_out',
];

/**
 * One query client per test, kept so it can be emptied afterwards.
 *
 * The barcode lookup sets its OWN `gcTime` — sixty seconds, see
 * `use-barcode-lookup.ts` — which overrides the test client's zero. That is
 * right in the app and awkward here: every resolved scan schedules a real
 * one-minute timer, and an uncollected entry keeps the Jest worker alive long
 * after the suite has finished. Clearing the cache cancels it.
 */
let queryClient: QueryClient = createTestQueryClient();

afterEach(() => {
  queryClient.clear();
});

beforeEach(() => {
  queryClient = createTestQueryClient();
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
  scannerApi.fetchVariantByBarcode.mockResolvedValue(LOOKUP);
  api.fetchInventory.mockResolvedValue(page([position()]));
  api.fetchVariantPositions.mockResolvedValue([
    position(),
    position({ id: 'inv-godown', location: 'GODOWN', quantity: 10 }),
  ]);
  catalogApi.fetchProducts.mockResolvedValue(page([PRODUCT_LIST_ITEM]));
  catalogApi.fetchCategories.mockResolvedValue(page([]));
  catalogApi.fetchBrands.mockResolvedValue(page([]));
});

/**
 * Opens the scanner in the inventory context and puts one code in front of it.
 *
 * Everything downstream of the detection is real: the gate, the reducer, the
 * lookup and the result panel.
 */
async function scanIntoInventory(): Promise<void> {
  mockParams = { context: 'inventory' };

  await renderWithProviders(<ScanScreen />, { queryClient });
  await screen.findByText('Ready to scan');

  // Inside `act`, because a detection is a genuine outside-React event: the
  // camera calls straight into the reducer, so the dispatch has to be flushed
  // in React's scope rather than warned about.
  let accepted = false;
  await act(() => {
    accepted = scanBarcode(BARCODE);
  });

  // `false` would mean no handler was mounted — a scanner not accepting codes.
  expect(accepted).toBe(true);

  await screen.findByText(SCANNED);
}

/* -------------------------------------------------------------------------- */
/* Entry points                                                               */
/* -------------------------------------------------------------------------- */

describe('scan entry points', () => {
  it('offers scanning twice on the inventory tab — in the header and in the body', async () => {
    // Both, deliberately: the header icon is where every other screen puts its
    // actions, and the full-width button is reachable by a thumb on a phone
    // held at a shelf. A test that pinned only one would let the other rot.
    signedIn(STAFF);

    await renderWithProviders(<InventoryTabScreen />, { queryClient });
    await screen.findByLabelText('Nike Air Max, size 9, Black, BIG, 23 at Shop');

    expect(screen.getByLabelText('Scan a barcode')).toBeTruthy();
    expect(screen.getByLabelText('Scan barcode')).toBeTruthy();
  });

  it('opens the scanner in the inventory context from the header icon', async () => {
    signedIn(STAFF);

    await renderWithProviders(<InventoryTabScreen />, { queryClient });
    await screen.findByLabelText('Nike Air Max, size 9, Black, BIG, 23 at Shop');

    await fireEvent.press(screen.getByLabelText('Scan a barcode'));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/scan',
      params: { context: 'inventory' },
    });
  });

  it('opens the scanner in the inventory context from the prominent button', async () => {
    signedIn(STAFF);

    await renderWithProviders(<InventoryTabScreen />, { queryClient });
    await screen.findByLabelText('Nike Air Max, size 9, Black, BIG, 23 at Shop');

    await fireEvent.press(screen.getByLabelText('Scan barcode'));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/scan',
      params: { context: 'inventory' },
    });
  });

  it('opens the scanner in the lookup context from the products tab', async () => {
    // A different question — "what is this thing in my hand?" — so a different
    // context, and the result goes straight to the product rather than to a
    // stock panel.
    signedIn(STAFF);

    await renderWithProviders(<ProductsTabScreen />, { queryClient });
    await screen.findByText('Nike Air Max');

    await fireEvent.press(screen.getByLabelText('Scan to find a product'));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/scan',
      params: { context: 'lookup' },
    });
  });
});

/* -------------------------------------------------------------------------- */
/* Scan -> the existing inventory screens                                     */
/* -------------------------------------------------------------------------- */

describe('scanning into inventory', () => {
  it('resolves the barcode and shows where the stock is', async () => {
    signedIn(STAFF);

    await scanIntoInventory();

    expect(scannerApi.fetchVariantByBarcode).toHaveBeenCalledWith(BARCODE, expect.anything());

    // Availability is NOT part of the barcode lookup — it is read from the
    // inventory module, by variant, so it can never be a cached figure.
    await waitFor(() => {
      expect(api.fetchVariantPositions).toHaveBeenCalledWith('var-1', expect.anything());
    });

    expect(await screen.findByLabelText('Shop, 23')).toBeTruthy();
    expect(screen.getByLabelText('Godown, 10')).toBeTruthy();
  });

  it('says so plainly when the variant is held nowhere', async () => {
    // A blank panel would read as a rendering failure; "none anywhere" is an
    // answer somebody can act on.
    signedIn(STAFF);
    api.fetchVariantPositions.mockResolvedValue([]);

    await scanIntoInventory();

    expect(await screen.findByText('No stock recorded at any location.')).toBeTruthy();
    expect(screen.queryByLabelText('Shop, 23')).toBeNull();
  });

  it('opens the EXISTING inventory detail screen for a tapped position', async () => {
    // The proof that no second detail screen was built for scanning: the row
    // navigates to `/inventory/[id]` with the position's own id.
    signedIn(STAFF);

    await scanIntoInventory();

    await fireEvent.press(await screen.findByLabelText('Godown, 10'));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/[id]',
      params: { id: 'inv-godown' },
    });
  });

  it('spends no request on stock a caller may not read', async () => {
    // `enabled`, not a hidden component. Rendering the panel and throwing the
    // response away would be a guaranteed 403 per scan.
    signedIn(['product:read', 'inventory:stock_in', 'inventory:stock_out']);

    await scanIntoInventory();

    expect(api.fetchVariantPositions).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Shop, 23')).toBeNull();
    expect(screen.queryByText('No stock recorded at any location.')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Stock in                                                                   */
/* -------------------------------------------------------------------------- */

describe('stock in from a scan', () => {
  it('hands the variant to the EXISTING operation route', async () => {
    signedIn(STAFF);

    await scanIntoInventory();

    await fireEvent.press(screen.getByLabelText('Stock in'));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/operation',
      params: { kind: 'stock-in', variantId: 'var-1' },
    });
  });

  it('submits through the existing stockIn transport, with an idempotency key', async () => {
    // Continuing the journey on the screen the scan just pushed. No location
    // travels with it — the scan knows the variant, not the shelf — so the
    // person picks one here.
    signedIn(STAFF);
    mockParams = { kind: 'stock-in', variantId: 'var-1' };
    api.stockIn.mockResolvedValue(mutationResult());

    await renderWithProviders(<StockOperationScreen />, { queryClient });

    // Prefilled from the variant the scan resolved, and the availability figure
    // comes from the server rather than from the panel that opened this.
    expect(await screen.findByText('Nike Air Max')).toBeTruthy();
    expect(api.fetchVariantPositions).toHaveBeenCalledWith('var-1', expect.anything());

    await fireEvent.press(screen.getByLabelText('Shop'));
    expect(await screen.findByText('Currently 23 at Shop')).toBeTruthy();

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');
    await fireEvent.press(screen.getByLabelText('Add stock'));

    await waitFor(() => {
      expect(api.stockIn).toHaveBeenCalledTimes(1);
    });

    const sent = api.stockIn.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent).toMatchObject({ variant: 'var-1', location: 'SHOP', quantity: 10 });
    expect(typeof sent.idempotencyKey).toBe('string');
    expect(sent.idempotencyKey as string).toMatch(/^stock-in-/);

    expect(await screen.findByText('Recorded')).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* Stock out                                                                  */
/* -------------------------------------------------------------------------- */

describe('stock out from a scan', () => {
  it('hands the variant to the EXISTING operation route', async () => {
    signedIn(STAFF);

    await scanIntoInventory();

    await fireEvent.press(screen.getByLabelText('Stock out'));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/operation',
      params: { kind: 'stock-out', variantId: 'var-1' },
    });
  });

  it('submits through the existing stockOut transport, with an idempotency key', async () => {
    signedIn(STAFF);
    mockParams = { kind: 'stock-out', variantId: 'var-1' };
    api.stockOut.mockResolvedValue(
      mutationResult({
        inventory: [position({ quantity: 13 })],
        movements: [
          movement({ id: 'mv-2', type: 'SALE', inventoryBefore: 23, inventoryAfter: 13 }),
        ],
      }),
    );

    await renderWithProviders(<StockOperationScreen />, { queryClient });

    expect(await screen.findByText('Nike Air Max')).toBeTruthy();
    expect(api.fetchVariantPositions).toHaveBeenCalledWith('var-1', expect.anything());

    await fireEvent.press(screen.getByLabelText('Shop'));
    expect(await screen.findByText('Currently 23 at Shop')).toBeTruthy();

    await fireEvent.changeText(screen.getByPlaceholderText('0'), '10');
    await fireEvent.press(screen.getByLabelText('Remove stock'));

    await waitFor(() => {
      expect(api.stockOut).toHaveBeenCalledTimes(1);
    });

    const sent = api.stockOut.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent).toMatchObject({ variant: 'var-1', location: 'SHOP', quantity: 10 });
    expect(typeof sent.idempotencyKey).toBe('string');
    expect(sent.idempotencyKey as string).toMatch(/^stock-out-/);

    expect(await screen.findByText('Recorded')).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* Permissions (§92)                                                          */
/* -------------------------------------------------------------------------- */

describe('what a scan result offers', () => {
  it('withholds Stock out from somebody who may not take stock out', async () => {
    signedIn(['product:read', 'inventory:read', 'inventory:stock_in']);

    await scanIntoInventory();

    expect(screen.getByLabelText('Stock in')).toBeTruthy();
    expect(screen.queryByLabelText('Stock out')).toBeNull();
  });

  it('withholds Stock in from somebody who may not book stock in', async () => {
    signedIn(['product:read', 'inventory:read', 'inventory:stock_out']);

    await scanIntoInventory();

    expect(screen.getByLabelText('Stock out')).toBeTruthy();
    expect(screen.queryByLabelText('Stock in')).toBeNull();
  });

  it('still identifies the product for somebody who may write nothing', async () => {
    // Looking something up is a read. Gating identification behind a write
    // permission would leave a shop assistant unable to answer "what is this?".
    signedIn(['product:read', 'inventory:read']);

    await scanIntoInventory();

    expect(screen.getByText(SCANNED)).toBeTruthy();
    expect(await screen.findByLabelText('Shop, 23')).toBeTruthy();
    expect(screen.queryByLabelText('Stock in')).toBeNull();
    expect(screen.queryByLabelText('Stock out')).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* A scan is a read (§54)                                                     */
/* -------------------------------------------------------------------------- */

describe('a scan mutates nothing', () => {
  it('moves no stock on its own', async () => {
    // The single most important assertion in this file. A scanner that booked
    // stock the moment a code crossed the lens would turn a mis-aimed camera
    // into a wrong ledger, and no undo exists for a recorded movement.
    signedIn(STAFF);

    await scanIntoInventory();
    await screen.findByLabelText('Shop, 23');

    for (const mutate of mutations) {
      expect(mutate).not.toHaveBeenCalled();
    }
  });

  it('leaves the scanner transport a single read', async () => {
    // A future commit that adds `scanAndStockIn` — or any other mutation — to
    // `features/scanner/api.ts` fails here. Everything a scan can lead to must
    // go through the module that already owns that operation, which is what
    // keeps the idempotency key, the availability check and the audit trail in
    // one place instead of two.
    const realScannerApi = jest.requireActual('@/features/scanner/api') as Record<string, unknown>;

    const exported = Object.keys(realScannerApi).filter((name) => name !== '__esModule');

    expect(exported).toEqual(['fetchVariantByBarcode']);
    expect(typeof realScannerApi.fetchVariantByBarcode).toBe('function');
  });
});
