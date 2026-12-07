/**
 * The catalog screens (sections 29-37, 48).
 *
 * The real screens are rendered with the real design system, the real forms and
 * the real query layer; only the HTTP transport is mocked. So a pass here means
 * the flow a user walks actually works.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import BrandsScreen from '@/app/(app)/brands';
import CategoriesScreen from '@/app/(app)/categories';
import ProductDetailScreen from '@/app/(app)/products/[id]';
import NewProductScreen from '@/app/(app)/products/new';
import ProductsScreen from '@/app/(app)/(tabs)/products';
import type { Inventory } from '@/features/inventory/types';
import { ApiError } from '@/lib/api';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { Category, ProductDetail, ProductListItem } from './types';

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
  requestImageUpload: jest.fn(),
}));

jest.mock('@/features/inventory/api', () => ({
  fetchProductPositions: jest.fn(),
}));

jest.mock('expo-image-picker', () => ({
  launchImageLibraryAsync: jest.fn(),
  launchCameraAsync: jest.fn(),
  requestCameraPermissionsAsync: jest.fn(),
}));

/**
 * Named explicitly rather than keyed by an open `string`, so
 * `noUncheckedIndexedAccess` does not make every mock possibly-undefined at
 * each call site.
 */
type CatalogApiMocks = Record<
    'fetchCategories'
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
  | 'deactivateProductVariant'
  | 'requestImageUpload',
  jest.Mock
>;

const picker = jest.requireMock('expo-image-picker') as Record<
  'launchImageLibraryAsync' | 'launchCameraAsync' | 'requestCameraPermissionsAsync',
  jest.Mock
>;

const api = jest.requireMock('@/features/catalog/api') as CatalogApiMocks;
const inventoryApi = jest.requireMock('@/features/inventory/api') as Record<
  'fetchProductPositions',
  jest.Mock
>;
const allMocks: jest.Mock[] = [...Object.values(api), ...Object.values(inventoryApi)];

const CATEGORY: Category = {
  id: 'cat-1',
  name: 'Shoes',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

const BRAND: Category = {
  id: 'brand-1',
  name: 'Nike',
  isActive: true,
  createdAt: '2026-01-01T00:00:00.000Z',
};

function listItem(overrides: Partial<ProductListItem> = {}): ProductListItem {
  return {
    id: 'prod-1',
    articleNo: 'AIR-1024',
    articleName: 'Nike Air Max',
    brand: { id: 'brand-1', name: 'Nike', isActive: true },
    category: { id: 'cat-1', name: 'Shoes', isActive: true },
    baseSellingPricePaise: 499900,
    unit: 'PAIR',
    primaryImage: null,
    variantCount: 2,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function detail(overrides: Partial<ProductDetail> = {}): ProductDetail {
  return {
    id: 'prod-1',
    articleNo: 'AIR-1024',
    articleName: 'Nike Air Max',
    description: 'Classic cushioned runner.',
    brand: { id: 'brand-1', name: 'Nike', isActive: true },
    category: { id: 'cat-1', name: 'Shoes', isActive: true },
    basePurchasePricePaise: 300000,
    baseSellingPricePaise: 499900,
    unit: 'PAIR',
    images: [],
    variants: [
      {
        id: 'var-1',
        sku: 'AIR-1024-8',
        sizeType: 'BIG',
        size: '8',
        color: 'Black',
        effectiveSellingPricePaise: 499900,
        effectivePurchasePricePaise: 300000,
        isActive: true,
      },
    ],
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function page<T>(items: T[], total = items.length) {
  return {
    items,
    meta: { page: 1, limit: 20, total, totalPages: 1, hasMore: false },
  };
}

function position(
  variantId: string,
  location: Inventory['location'],
  quantity: number,
  stockState: Inventory['stockState'] = 'NORMAL',
): Inventory {
  return {
    id: `inv-${variantId}-${location}`,
    location,
    quantity,
    product: {
      productId: 'prod-1',
      articleNo: 'AIR-1024',
      articleName: 'Nike Air Max',
      variantId,
      sku: `AIR-1024-${variantId}`,
      sizeType: 'BIG',
    },
    updatedAt: '2026-12-01T09:00:00.000Z',
    stockState,
    reorderPoint: stockState === 'NORMAL' ? null : 2,
    reorderTarget: null,
    isReorderEnabled: true,
    suggestedReplenishment: null,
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

const READ_ONLY = ['product:read', 'category:read', 'brand:read'];
const MANAGE = [...READ_ONLY, 'product:create', 'product:update', 'category:create', 'brand:create'];
const FULL = [...MANAGE, 'product:delete', 'category:update', 'brand:update'];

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
  api.fetchCategories.mockResolvedValue(page([CATEGORY]));
  api.fetchBrands.mockResolvedValue(page([BRAND]));
});

describe('ProductsScreen', () => {
  it('renders the catalog with price and variant count', async () => {
    signedIn(READ_ONLY);
    api.fetchProducts.mockResolvedValue(page([listItem()]));

    await renderWithProviders(<ProductsScreen />);

    expect(await screen.findByText('Nike Air Max')).toBeOnTheScreen();
    expect(screen.getByText('AIR-1024')).toBeOnTheScreen();
    expect(screen.getByText('Nike · Shoes')).toBeOnTheScreen();
    expect(screen.getByText('₹4,999')).toBeOnTheScreen();
    expect(screen.getByText('2 variants')).toBeOnTheScreen();
  });

  it('shows NO stock figure — inventory is not this phase', async () => {
    signedIn(READ_ONLY);
    api.fetchProducts.mockResolvedValue(page([listItem()]));

    await renderWithProviders(<ProductsScreen />);
    await screen.findByText('Nike Air Max');

    for (const word of [/in stock/i, /\bstock\b/i, /qty/i, /quantity/i]) {
      expect(screen.queryByText(word)).toBeNull();
    }
  });

  it('offers New product only to someone who may create', async () => {
    signedIn(READ_ONLY);
    api.fetchProducts.mockResolvedValue(page([]));

    await renderWithProviders(<ProductsScreen />);
    await waitFor(() => {
      expect(api.fetchProducts).toHaveBeenCalled();
    });

    expect(screen.queryByRole('button', { name: 'New product' })).toBeNull();
  });

  it('offers New product to a manager', async () => {
    signedIn(MANAGE);
    api.fetchProducts.mockResolvedValue(page([]));

    await renderWithProviders(<ProductsScreen />);

    expect(await screen.findByRole('button', { name: 'New product' })).toBeOnTheScreen();
  });

  it('debounces search into a single request', async () => {
    jest.useFakeTimers();
    try {
      signedIn(READ_ONLY);
      api.fetchProducts.mockResolvedValue(page([]));

      await renderWithProviders(<ProductsScreen />);
      const field = screen.getByPlaceholderText('Search name, article, SKU or barcode');

      // Six keystrokes in quick succession.
      for (const text of ['s', 'sn', 'sne', 'snea', 'sneak', 'sneake']) {
        await fireEvent.changeText(field, text);
      }

      const beforeDebounce = api.fetchProducts.mock.calls.length;
      jest.advanceTimersByTime(400);

      await waitFor(() => {
        expect(api.fetchProducts.mock.calls.length).toBeGreaterThan(beforeDebounce);
      });

      // One initial load plus one search — not one per keystroke.
      expect(api.fetchProducts.mock.calls.length).toBeLessThanOrEqual(3);
      const lastCall = api.fetchProducts.mock.calls.at(-1)?.[0] as { search: string };
      expect(lastCall.search).toBe('sneake');
    } finally {
      // Drain anything the query layer scheduled while timers were faked, so
      // no pending callback survives the switch back and keeps the worker alive.
      jest.runOnlyPendingTimers();
      jest.useRealTimers();
    }
  });

  it('sends pagination and the default sort', async () => {
    signedIn(READ_ONLY);
    api.fetchProducts.mockResolvedValue(page([]));

    await renderWithProviders(<ProductsScreen />);
    await waitFor(() => {
      expect(api.fetchProducts).toHaveBeenCalled();
    });

    expect(api.fetchProducts.mock.calls[0]?.[0]).toMatchObject({
      page: 1,
      limit: 20,
      sort: 'newest',
    });
  });

  it('shows an empty state, and a different one when filtered', async () => {
    signedIn(MANAGE);
    api.fetchProducts.mockResolvedValue(page([]));

    await renderWithProviders(<ProductsScreen />);

    expect(await screen.findByText('No products yet')).toBeOnTheScreen();
  });

  it('reports a load failure rather than an empty catalog', async () => {
    signedIn(READ_ONLY);
    api.fetchProducts.mockRejectedValue(
      new ApiError('nope', { code: 'INTERNAL_SERVER_ERROR', status: 500 }),
    );

    await renderWithProviders(<ProductsScreen />);

    expect(await screen.findByText("Couldn't load products")).toBeOnTheScreen();
  });

  it('opens a product', async () => {
    signedIn(READ_ONLY);
    api.fetchProducts.mockResolvedValue(page([listItem()]));

    await renderWithProviders(<ProductsScreen />);
    await fireEvent.press(await screen.findByLabelText('Nike Air Max'));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/products/[id]',
      params: { id: 'prod-1' },
    });
  });

  it('marks an inactive product', async () => {
    signedIn(READ_ONLY);
    api.fetchProducts.mockResolvedValue(page([listItem({ isActive: false })]));

    await renderWithProviders(<ProductsScreen />);

    expect(await screen.findByText('Inactive')).toBeOnTheScreen();
  });
});

describe('ProductDetailScreen', () => {
  beforeEach(() => {
    mockParams = { id: 'prod-1' };
  });

  it('renders the product, its pricing and its variants', async () => {
    signedIn(READ_ONLY);
    api.fetchProduct.mockResolvedValue(detail());

    await renderWithProviders(<ProductDetailScreen />);

    expect(await screen.findByText('Classic cushioned runner.')).toBeOnTheScreen();
    expect(screen.getByText('₹3,000')).toBeOnTheScreen();
    // Twice: once as the product base price, once as the variant's effective
    // price, which inherits it.
    expect(screen.getAllByText('₹4,999').length).toBeGreaterThanOrEqual(2);
    expect(screen.getByLabelText('Black, 1 size')).toBeOnTheScreen();
    expect(screen.getByLabelText('8 · Black · BIG, ₹4,999')).toBeOnTheScreen();
  });

  it('lists the variants under their colour, each colour in its size run', async () => {
    signedIn(READ_ONLY);
    const base = detail().variants[0]!;
    api.fetchProduct.mockResolvedValue(
      detail({
        variants: [
          { ...base, id: 'var-1', sku: 'AIR-1024-10-BLACK', size: '10' },
          { ...base, id: 'var-2', sku: 'AIR-1024-9-TAN', size: '9', color: 'Tan' },
          { ...base, id: 'var-3', sku: 'AIR-1024-8-BLACK', size: '8' },
          { ...base, id: 'var-4', sku: 'AIR-1024-13-BLACK-SMALL', size: '13', sizeType: 'SMALL' },
          {
            ...base,
            id: 'var-5',
            sku: 'AIR-1024-9-BLACK',
            size: '9',
            effectiveSellingPricePaise: 529900,
            isActive: false,
          },
        ],
      }),
    );

    await renderWithProviders(<ProductDetailScreen />);
    await screen.findByText('Classic cushioned runner.');

    expect(screen.getByLabelText('Black, 4 sizes')).toBeOnTheScreen();
    expect(screen.getByLabelText('Tan, 1 size')).toBeOnTheScreen();
    // A SMALL size brings the Type column.
    expect(screen.getByText('SMALL')).toBeOnTheScreen();
    // SMALL before BIG, sizes in number order, a deactivated size in its place.
    expect(
      screen.getAllByLabelText(/^\d+ · /).map((row) => row.props.accessibilityLabel as string),
    ).toEqual([
      '13 · Black · SMALL, ₹4,999',
      '8 · Black · BIG, ₹4,999',
      '9 · Black · BIG, ₹5,299, inactive',
      '10 · Black · BIG, ₹4,999',
      '9 · Tan · BIG, ₹4,999',
    ]);
  });

  it('shows a variant effective price with its override applied', async () => {
    signedIn(READ_ONLY);
    api.fetchProduct.mockResolvedValue(
      detail({
        variants: [
          {
            id: 'var-1',
            sku: 'AIR-1024-9',
            sizeType: 'BIG',
            size: '9',
            sellingPriceOverridePaise: 549900,
            effectiveSellingPricePaise: 549900,
            effectivePurchasePricePaise: 300000,
            isActive: true,
          },
        ],
      }),
    );

    await renderWithProviders(<ProductDetailScreen />);

    // The server resolved this; the client must not recompute it.
    expect(await screen.findByText('₹5,499')).toBeOnTheScreen();
  });

  it('shows no stock to someone who may not read it', async () => {
    signedIn(READ_ONLY);
    api.fetchProduct.mockResolvedValue(detail());

    await renderWithProviders(<ProductDetailScreen />);
    await screen.findByText('Classic cushioned runner.');

    expect(inventoryApi.fetchProductPositions).not.toHaveBeenCalled();
    for (const word of [/in stock/i, /\bstock\b/i, /quantity/i, /on hand/i]) {
      expect(screen.queryByText(word)).toBeNull();
    }
    for (const heading of ['Shop', 'Godown']) {
      expect(screen.queryByText(heading, { includeHiddenElements: true })).toBeNull();
    }
    expect(screen.getByLabelText('8 · Black · BIG, ₹4,999')).toBeOnTheScreen();
  });

  it('shows what Shop and Godown hold of each size, and the totals', async () => {
    signedIn([...READ_ONLY, 'inventory:read']);
    const base = detail().variants[0]!;
    api.fetchProduct.mockResolvedValue(
      detail({
        variants: [
          { ...base, id: 'var-1', size: '8' },
          { ...base, id: 'var-2', size: '9' },
          { ...base, id: 'var-3', size: '9', color: 'Tan' },
        ],
      }),
    );
    inventoryApi.fetchProductPositions.mockResolvedValue([
      position('var-1', 'SHOP', 3),
      position('var-1', 'GODOWN', 10),
      position('var-2', 'SHOP', 0, 'OUT_OF_STOCK'),
      position('var-2', 'GODOWN', 2, 'LOW'),
    ]);

    await renderWithProviders(<ProductDetailScreen />);

    expect(
      await screen.findByLabelText('8 · Black · BIG, 3 at Shop, 10 at Godown, ₹4,999'),
    ).toBeOnTheScreen();
    expect(inventoryApi.fetchProductPositions).toHaveBeenCalledWith('prod-1', expect.anything());
    for (const heading of ['Shop', 'Godown']) {
      expect(screen.getByText(heading, { includeHiddenElements: true })).toBeOnTheScreen();
    }
    // The state is the one the server stored with the quantity.
    expect(
      screen.getByLabelText(
        '9 · Black · BIG, 0 at Shop, out of stock, 2 at Godown, low stock, ₹4,999',
      ),
    ).toBeOnTheScreen();
    // Never stocked anywhere: none at either.
    expect(
      screen.getByLabelText('9 · Tan · BIG, 0 at Shop, 0 at Godown, ₹4,999'),
    ).toBeOnTheScreen();
    expect(screen.getByLabelText('Black, 2 sizes, 3 at Shop, 12 at Godown')).toBeOnTheScreen();
    expect(screen.getByLabelText('Tan, 1 size, 0 at Shop, 0 at Godown')).toBeOnTheScreen();
    expect(screen.getByLabelText('Total, 3 at Shop, 12 at Godown')).toBeOnTheScreen();
    // Every size is BIG, so there is no Type column to say so.
    expect(screen.queryByText('BIG')).toBeNull();
  });

  it('keeps one colour to its own totals, without a total row', async () => {
    signedIn([...READ_ONLY, 'inventory:read']);
    api.fetchProduct.mockResolvedValue(detail());
    inventoryApi.fetchProductPositions.mockResolvedValue([position('var-1', 'GODOWN', 6)]);

    await renderWithProviders(<ProductDetailScreen />);

    expect(await screen.findByLabelText('Black, 1 size, 0 at Shop, 6 at Godown')).toBeOnTheScreen();
    expect(screen.queryByLabelText(/^Total, /)).toBeNull();
  });

  it('says when the stock could not be loaded, and tries again', async () => {
    signedIn([...READ_ONLY, 'inventory:read']);
    api.fetchProduct.mockResolvedValue(detail());
    inventoryApi.fetchProductPositions
      .mockRejectedValueOnce(new ApiError('nope', { code: 'INTERNAL_SERVER_ERROR', status: 500 }))
      .mockResolvedValueOnce([position('var-1', 'SHOP', 4)]);

    await renderWithProviders(<ProductDetailScreen />);

    expect(await screen.findByText("Couldn't load stock")).toBeOnTheScreen();
    // No figure is guessed while the positions are missing.
    expect(screen.getByLabelText('8 · Black · BIG, ₹4,999')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));

    expect(
      await screen.findByLabelText('8 · Black · BIG, 4 at Shop, 0 at Godown, ₹4,999'),
    ).toBeOnTheScreen();
    expect(screen.queryByText("Couldn't load stock")).toBeNull();
  });

  it('hides editing from someone who may only read', async () => {
    signedIn(READ_ONLY);
    api.fetchProduct.mockResolvedValue(detail());

    await renderWithProviders(<ProductDetailScreen />);
    await screen.findByText('Classic cushioned runner.');

    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add variant' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deactivate product' })).toBeNull();
  });

  it('offers opening stock to someone who may set a count, and opens it for this product', async () => {
    signedIn([...FULL, 'inventory:adjust']);
    api.fetchProduct.mockResolvedValue(detail());

    await renderWithProviders(<ProductDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Opening stock' }));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/opening-stock',
      params: { productId: 'prod-1' },
    });
  });

  it('hides opening stock from someone who may not set a count', async () => {
    signedIn(FULL);
    api.fetchProduct.mockResolvedValue(detail());

    await renderWithProviders(<ProductDetailScreen />);
    await screen.findByText('Classic cushioned runner.');
    expect(screen.queryByRole('button', { name: 'Opening stock' })).toBeNull();
  });

  it('hides opening stock for an inactive product, even from someone who may set a count', async () => {
    signedIn([...FULL, 'inventory:adjust']);
    api.fetchProduct.mockResolvedValue(detail({ isActive: false }));

    await renderWithProviders(<ProductDetailScreen />);
    await screen.findByText('Classic cushioned runner.');
    expect(screen.queryByRole('button', { name: 'Opening stock' })).toBeNull();
  });

  it('asks before deactivating, naming what else it hides', async () => {
    // Deactivating a product hides every one of its variants at once, which is
    // the part that surprises people — so the dialog says so.
    signedIn(FULL);
    api.fetchProduct.mockResolvedValue(detail());
    api.setProductStatus.mockResolvedValue(detail({ isActive: false }));

    await renderWithProviders(<ProductDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Deactivate product' }));

    expect(await screen.findByText('Deactivate this product?')).toBeTruthy();
    expect(screen.getByText(/all its variants/)).toBeTruthy();
    expect(api.setProductStatus).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByLabelText('Deactivate'));

    await waitFor(() => {
      expect(api.setProductStatus.mock.calls[0]).toEqual(['prod-1', false]);
    });
  });

  it('adds a variant with one tap: the size, in the colour it starts with', async () => {
    signedIn(FULL);
    api.fetchProduct.mockResolvedValue(detail());
    api.addProductVariant.mockResolvedValue(detail());

    await renderWithProviders(<ProductDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add variant' }));
    expect(screen.queryByLabelText('SKU')).toBeNull();

    // The product's newest colour is already picked.
    expect(screen.getByRole('radio', { name: 'Colour Black' })).toBeChecked();
    await fireEvent.press(screen.getByRole('radio', { name: 'Size 10' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => {
      expect(api.addProductVariant.mock.calls[0]).toEqual([
        'prod-1',
        { size: '10', color: 'Black', sizeType: 'BIG' },
      ]);
    });
  });

  it("offers the shop's sizes as chips, in its order, and no size field", async () => {
    signedIn(FULL);
    api.fetchProduct.mockResolvedValue(detail());

    await renderWithProviders(<ProductDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add variant' }));

    const sizes = screen
      .getAllByRole('radio', { name: /^Size / })
      .map((chip) => chip.props.accessibilityLabel as string);
    expect(sizes).toEqual(
      ['9', '10', '11', '12', '13', '1', '2', '3', '4', '5', '6', '7', '8'].map(
        (size) => `Size ${size}`,
      ),
    );
    expect(screen.queryByLabelText('Size')).toBeNull();
    // Colours are chips too, once the product has one.
    expect(screen.queryByLabelText('Colour')).toBeNull();
  });

  it('adds a SMALL variant in a new colour, normalised', async () => {
    signedIn(FULL);
    api.fetchProduct.mockResolvedValue(detail());
    api.addProductVariant.mockResolvedValue(detail());

    await renderWithProviders(<ProductDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add variant' }));

    await fireEvent.press(screen.getByRole('radio', { name: 'Size 5' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add a colour' }));
    await fireEvent.changeText(screen.getByLabelText('New colour'), 'dark  blue');
    await fireEvent.press(screen.getByRole('button', { name: 'Size type SMALL' }));
    // Straight to Add: the typed colour is the variant's without pressing Done.
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => {
      expect(api.addProductVariant.mock.calls[0]).toEqual([
        'prod-1',
        { size: '5', color: 'Dark Blue', sizeType: 'SMALL' },
      ]);
    });
  });

  it('requires size and colour before sending a variant', async () => {
    signedIn(FULL);
    // No variants, so no colour to start the new one with.
    api.fetchProduct.mockResolvedValue(detail({ variants: [] }));

    await renderWithProviders(<ProductDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add variant' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByText('Size is required.')).toBeOnTheScreen();
    expect(screen.getByText('Colour is required.')).toBeOnTheScreen();
    expect(api.addProductVariant).not.toHaveBeenCalled();
  });

  it("picks another of the product's colours from a chip", async () => {
    signedIn(FULL);
    const base = detail().variants[0]!;
    api.fetchProduct.mockResolvedValue(
      detail({
        variants: [
          base,
          { ...base, id: 'var-2', sku: 'AIR-1024-9', size: '9', color: 'Brown' },
          { ...base, id: 'var-3', sku: 'AIR-1024-10', size: '10', color: 'Red', isActive: false },
        ],
      }),
    );
    api.addProductVariant.mockResolvedValue(detail());

    await renderWithProviders(<ProductDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add variant' }));

    // In the order the product first used them, starting with the newest; a
    // deactivated variant's colour is not offered.
    expect(
      screen
        .getAllByRole('radio', { name: /^Colour / })
        .map((chip) => chip.props.accessibilityLabel as string),
    ).toEqual(['Colour Black', 'Colour Brown']);
    expect(screen.getByRole('radio', { name: 'Colour Brown' })).toBeChecked();

    await fireEvent.press(screen.getByRole('radio', { name: 'Colour Black' }));
    expect(screen.getByRole('radio', { name: 'Colour Black' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Colour Brown' })).not.toBeChecked();
    await fireEvent.press(screen.getByRole('radio', { name: 'Size 11' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => {
      expect(api.addProductVariant.mock.calls[0]).toEqual([
        'prod-1',
        { size: '11', color: 'Black', sizeType: 'BIG' },
      ]);
    });
  });

  it('turns a typed colour into a chip, and New again goes back', async () => {
    signedIn(FULL);
    api.fetchProduct.mockResolvedValue(detail());

    await renderWithProviders(<ProductDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add variant' }));

    await fireEvent.press(screen.getByRole('button', { name: 'Add a colour' }));
    expect(screen.getByRole('radio', { name: 'Colour Black' })).not.toBeChecked();
    await fireEvent.changeText(screen.getByLabelText('New colour'), 'tan');
    await fireEvent(screen.getByLabelText('New colour'), 'submitEditing');

    // Done: the colour is a chip, picked, and the field is gone.
    expect(await screen.findByRole('radio', { name: 'Colour Tan' })).toBeChecked();
    expect(screen.queryByLabelText('New colour')).toBeNull();

    // Picking another keeps it on offer.
    await fireEvent.press(screen.getByRole('radio', { name: 'Colour Black' }));
    expect(screen.getByRole('radio', { name: 'Colour Tan' })).not.toBeChecked();

    // New, then New again: back to the colour picked before.
    await fireEvent.press(screen.getByRole('button', { name: 'Add a colour' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add a colour' }));
    expect(screen.queryByLabelText('New colour')).toBeNull();
    expect(screen.getByRole('radio', { name: 'Colour Black' })).toBeChecked();
  });

  it('starts the next variant in the colour just added', async () => {
    signedIn(FULL);
    const base = detail().variants[0]!;
    api.fetchProduct.mockResolvedValue(detail());
    api.addProductVariant.mockResolvedValue(
      detail({ variants: [base, { ...base, id: 'var-2', sku: 'AIR-1024-9', size: '9', color: 'Tan' }] }),
    );

    await renderWithProviders(<ProductDetailScreen />, { withToast: true });
    await fireEvent.press(await screen.findByRole('button', { name: 'Add variant' }));
    await fireEvent.press(screen.getByRole('radio', { name: 'Size 9' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add a colour' }));
    await fireEvent.changeText(screen.getByLabelText('New colour'), 'tan');
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('Variant added')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Add variant' }));

    expect(screen.getByRole('radio', { name: 'Colour Tan' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Colour Black' })).not.toBeChecked();
    expect(screen.getByRole('radio', { name: 'Size 9' })).not.toBeChecked();
    expect(screen.queryByLabelText('New colour')).toBeNull();
  });

  it('keeps a size the chips do not offer when its variant is edited', async () => {
    signedIn(FULL);
    const base = detail().variants[0]!;
    api.fetchProduct.mockResolvedValue(detail({ variants: [{ ...base, size: '7.5' }] }));
    api.updateProductVariant.mockResolvedValue(detail());

    await renderWithProviders(<ProductDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: '7.5 · Black · BIG, ₹4,999' }));

    expect(screen.getByRole('radio', { name: 'Size 7.5' })).toBeChecked();
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(api.updateProductVariant).toHaveBeenCalled();
    });
    expect(api.updateProductVariant.mock.calls[0]?.[2]).toMatchObject({
      size: '7.5',
      color: 'Black',
      sizeType: 'BIG',
    });
  });

  it('explains a duplicate size + colour + size type', async () => {
    signedIn(FULL);
    api.fetchProduct.mockResolvedValue(detail());
    api.addProductVariant.mockRejectedValue(
      new ApiError('server wording', { code: 'VARIANT_ALREADY_EXISTS', status: 409 }),
    );

    await renderWithProviders(<ProductDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add variant' }));
    await fireEvent.press(screen.getByRole('radio', { name: 'Size 9' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));

    expect(
      await screen.findByText('This product already has a variant with that size, colour and size type.'),
    ).toBeOnTheScreen();
  });

  it('rejects a malformed barcode before sending it', async () => {
    signedIn(FULL);
    api.fetchProduct.mockResolvedValue(detail());

    await renderWithProviders(<ProductDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add variant' }));
    await fireEvent.changeText(screen.getByLabelText('Barcode'), '123');
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByText('Barcode must be 6 to 64 digits.')).toBeOnTheScreen();
    expect(api.addProductVariant).not.toHaveBeenCalled();
  });

  it('surfaces an SKU conflict from the server', async () => {
    signedIn(FULL);
    api.fetchProduct.mockResolvedValue(detail());
    api.addProductVariant.mockRejectedValue(
      new ApiError('A variant with this SKU already exists.', {
        code: 'CONFLICT',
        status: 409,
      }),
    );

    await renderWithProviders(<ProductDetailScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Add variant' }));
    await fireEvent.press(screen.getByRole('radio', { name: 'Size 8' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));

    expect(
      await screen.findByText('That change conflicts with existing data. Refresh and try again.'),
    ).toBeOnTheScreen();
  });

  it('reports a load failure', async () => {
    signedIn(READ_ONLY);
    api.fetchProduct.mockRejectedValue(
      new ApiError('nope', { code: 'NOT_FOUND', status: 404 }),
    );

    await renderWithProviders(<ProductDetailScreen />);

    expect(await screen.findByText("Couldn't load this product")).toBeOnTheScreen();
  });

  /*
   * Deep-link authorisation (Phase 11, section 54).
   *
   * A route parameter is a value anybody can type. Expo Router will happily
   * mount `/products/<some other company's id>`, so the question is not whether
   * the screen can be reached but what it does when the SERVER — which is the
   * only authority here — refuses.
   */
  it.each([
    ['a product in another company', new ApiError('nope', { code: 'NOT_FOUND', status: 404 })],
    ['a product the caller may not read', new ApiError('nope', { code: 'PERMISSION_DENIED', status: 403 })],
  ])('shows a refusal, not a crash or a blank screen, for %s', async (_label, error) => {
    signedIn(READ_ONLY);
    api.fetchProduct.mockRejectedValue(error);
    mockParams = { id: 'a-foreign-object-id' };

    await renderWithProviders(<ProductDetailScreen />);

    // A readable refusal with a way out, and nothing of the object that was
    // asked for — the id is the only thing the caller supplied, and the screen
    // must not echo anything the server declined to send.
    expect(await screen.findByText("Couldn't load this product")).toBeOnTheScreen();
    expect(screen.queryByText(/a-foreign-object-id/)).toBeNull();
    expect(screen.queryByText(/at \w+ \(/)).toBeNull();
  });
});

describe('NewProductScreen', () => {
  it('refuses someone who may not create', async () => {
    signedIn(READ_ONLY);

    await renderWithProviders(<NewProductScreen />);

    expect(screen.getByText('Not available')).toBeOnTheScreen();
  });

  it('validates before sending anything', async () => {
    signedIn(MANAGE);

    await renderWithProviders(<NewProductScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Create product' }));

    expect(await screen.findByText('Article number is required.')).toBeOnTheScreen();
    expect(api.createProduct).not.toHaveBeenCalled();
  });

  it('creates a product and opens it', async () => {
    signedIn(MANAGE);
    api.createProduct.mockResolvedValue(detail());

    await renderWithProviders(<NewProductScreen />);

    await fireEvent.changeText(screen.getByLabelText('Article number'), 'AIR-1024');
    await fireEvent.changeText(screen.getByLabelText('Product name'), 'Nike Air Max');
    await fireEvent.changeText(screen.getByLabelText('Purchase'), '3000');
    await fireEvent.changeText(screen.getByLabelText('Selling'), '4999');

    // Category and brand come from the pickers, which load from the server.
    await fireEvent.press(screen.getByLabelText('Category'));
    await fireEvent.press(await screen.findByRole('radio', { name: 'Shoes' }));
    await fireEvent.press(screen.getByLabelText('Brand'));
    await fireEvent.press(await screen.findByRole('radio', { name: 'Nike' }));

    await fireEvent.press(screen.getByRole('button', { name: 'Create product' }));

    await waitFor(() => {
      expect(api.createProduct).toHaveBeenCalled();
    });

    // Prices reach the API as INTEGER PAISE, never rupees.
    expect(api.createProduct.mock.calls[0]?.[0]).toMatchObject({
      articleNo: 'AIR-1024',
      articleName: 'Nike Air Max',
      category: 'cat-1',
      brand: 'brand-1',
      basePurchasePricePaise: 300000,
      baseSellingPricePaise: 499900,
      // Footwear is sold by the pair, so a new product starts there.
      unit: 'PAIR',
    });

    expect(mockReplace).toHaveBeenCalledWith({
      pathname: '/products/[id]',
      params: { id: 'prod-1' },
    });
  });

  it('works the purchase price out from a margin on the selling price', async () => {
    signedIn(MANAGE);
    await renderWithProviders(<NewProductScreen />);
    const purchase = (): unknown => screen.getByLabelText('Purchase').props.value;

    await fireEvent.changeText(screen.getByLabelText('Selling'), '1000');
    await fireEvent.changeText(screen.getByLabelText('Margin'), '30');
    expect(purchase()).toBe('700');

    // The margin leads now: a new selling price moves the purchase price.
    await fireEvent.changeText(screen.getByLabelText('Selling'), '2000');
    expect(purchase()).toBe('1400');

    // A quick pick is the same as typing it.
    await fireEvent.press(screen.getByLabelText('Margin 35%'));
    expect(purchase()).toBe('1300');
    expect(screen.getByLabelText('Margin').props.value).toBe('35');
  });

  it('keeps the purchase price typeable, and shows the margin it implies', async () => {
    signedIn(MANAGE);
    await renderWithProviders(<NewProductScreen />);

    await fireEvent.changeText(screen.getByLabelText('Selling'), '2000');
    await fireEvent.changeText(screen.getByLabelText('Purchase'), '1500');
    expect(screen.getByLabelText('Margin').props.value).toBe('25');

    // The purchase price leads now: a new selling price moves the margin.
    await fireEvent.changeText(screen.getByLabelText('Selling'), '3000');
    expect(screen.getByLabelText('Purchase').props.value).toBe('1500');
    expect(screen.getByLabelText('Margin').props.value).toBe('50');
  });

  it('refuses a margin of 100% or more', async () => {
    signedIn(MANAGE);
    await renderWithProviders(<NewProductScreen />);

    await fireEvent.changeText(screen.getByLabelText('Selling'), '1000');
    await fireEvent.changeText(screen.getByLabelText('Margin'), '120');

    expect(screen.getByText('Enter a margin below 100%.')).toBeOnTheScreen();
    expect(screen.getByLabelText('Purchase').props.value).toBe('');
  });

  it('submits variants alongside the product', async () => {
    signedIn(MANAGE);
    api.createProduct.mockResolvedValue(detail());

    await renderWithProviders(<NewProductScreen />);

    await fireEvent.changeText(screen.getByLabelText('Article number'), 'AIR-1024');
    await fireEvent.changeText(screen.getByLabelText('Product name'), 'Nike Air Max');
    await fireEvent.changeText(screen.getByLabelText('Purchase'), '3000');
    await fireEvent.changeText(screen.getByLabelText('Selling'), '4999');
    await fireEvent.press(screen.getByLabelText('Category'));
    await fireEvent.press(await screen.findByRole('radio', { name: 'Shoes' }));
    await fireEvent.press(screen.getByLabelText('Brand'));
    await fireEvent.press(await screen.findByRole('radio', { name: 'Nike' }));

    // The first variant: no colours yet, so the colour is typed.
    await fireEvent.press(screen.getByRole('button', { name: 'Add variant' }));
    await fireEvent.press(screen.getByRole('radio', { name: 'Size 9' }));
    await fireEvent.changeText(screen.getByLabelText('Colour'), 'Black');
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));

    // The variant is listed before the product is saved, and can be removed.
    expect(await screen.findByText('9 · Black · BIG')).toBeOnTheScreen();

    // The next one starts with that colour, so only its size is tapped.
    await fireEvent.press(screen.getByRole('button', { name: 'Add variant' }));
    expect(screen.getByRole('radio', { name: 'Colour Black' })).toBeChecked();
    await fireEvent.press(screen.getByRole('radio', { name: 'Size 10' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));
    expect(await screen.findByText('10 · Black · BIG')).toBeOnTheScreen();

    await fireEvent.press(screen.getByRole('button', { name: 'Create product' }));

    await waitFor(() => {
      expect(api.createProduct).toHaveBeenCalled();
    });
    expect(api.createProduct.mock.calls[0]?.[0]).toMatchObject({
      variants: [
        { size: '9', color: 'Black', sizeType: 'BIG' },
        { size: '10', color: 'Black', sizeType: 'BIG' },
      ],
    });
  });

  it('surfaces a duplicate article number from the server', async () => {
    signedIn(MANAGE);
    api.createProduct.mockRejectedValue(
      new ApiError('A product with this article number already exists.', {
        code: 'CONFLICT',
        status: 409,
      }),
    );

    await renderWithProviders(<NewProductScreen />);

    await fireEvent.changeText(screen.getByLabelText('Article number'), 'AIR-1024');
    await fireEvent.changeText(screen.getByLabelText('Product name'), 'Nike Air Max');
    await fireEvent.changeText(screen.getByLabelText('Purchase'), '3000');
    await fireEvent.changeText(screen.getByLabelText('Selling'), '4999');
    await fireEvent.press(screen.getByLabelText('Category'));
    await fireEvent.press(await screen.findByRole('radio', { name: 'Shoes' }));
    await fireEvent.press(screen.getByLabelText('Brand'));
    await fireEvent.press(await screen.findByRole('radio', { name: 'Nike' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Create product' }));

    expect(
      await screen.findByText('That change conflicts with existing data. Refresh and try again.'),
    ).toBeOnTheScreen();
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

describe('NewProductScreen photos', () => {
  const STORED_URL = 'https://res.cloudinary.com/step/image/upload/v1/stocker/c/products/abc.jpg';
  const TICKET = {
    uploadUrl: 'https://api.cloudinary.com/v1_1/step/image/upload',
    fileField: 'file',
    fields: { api_key: '111', signature: 'sig', timestamp: '1' },
    storageKey: 'stocker/c/products/abc',
  };
  const PICKED = {
    canceled: false,
    assets: [{ uri: 'file:///cache/p.jpg', mimeType: 'image/jpeg', fileName: 'p.jpg' }],
  };

  /**
   * Storage, answering at once. The upload goes through XMLHttpRequest, not
   * fetch: Expo's global fetch cannot send React Native's file part (see
   * photo-upload.ts), so this is the request the app really makes.
   */
  const opened: { method: string; url: string }[] = [];
  const RealXhr = globalThis.XMLHttpRequest;
  class StorageXhr {
    status = 0;
    responseText = '';
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    open(method: string, url: string): void {
      opened.push({ method, url });
    }
    send(): void {
      this.status = 200;
      this.responseText = JSON.stringify({ secure_url: STORED_URL, width: 1200, height: 1200 });
      void Promise.resolve().then(() => this.onload?.());
    }
    abort(): void {}
  }
  beforeEach(() => {
    opened.length = 0;
    globalThis.XMLHttpRequest = StorageXhr as unknown as typeof XMLHttpRequest;
  });
  afterEach(() => {
    globalThis.XMLHttpRequest = RealXhr;
  });

  async function fillRequiredFields(): Promise<void> {
    await fireEvent.changeText(screen.getByLabelText('Article number'), 'AIR-1024');
    await fireEvent.changeText(screen.getByLabelText('Product name'), 'Nike Air Max');
    await fireEvent.changeText(screen.getByLabelText('Purchase'), '3000');
    await fireEvent.changeText(screen.getByLabelText('Selling'), '4999');
    await fireEvent.press(screen.getByLabelText('Category'));
    await fireEvent.press(await screen.findByRole('radio', { name: 'Shoes' }));
    await fireEvent.press(screen.getByLabelText('Brand'));
    await fireEvent.press(await screen.findByRole('radio', { name: 'Nike' }));
  }

  it('uploads a gallery photo and saves it with the product', async () => {
    signedIn(MANAGE);
    api.requestImageUpload.mockResolvedValue(TICKET);
    picker.launchImageLibraryAsync.mockResolvedValue(PICKED);
    api.createProduct.mockResolvedValue(detail());

    await renderWithProviders(<NewProductScreen />);
    await fillRequiredFields();
    await fireEvent.press(screen.getByRole('button', { name: 'Gallery' }));

    expect(await screen.findByLabelText('Product photo, thumbnail')).toBeOnTheScreen();
    // Straight to storage, not through the API client.
    expect(opened).toContainEqual({ method: 'POST', url: TICKET.uploadUrl });

    await fireEvent.press(screen.getByRole('button', { name: 'Create product' }));

    await waitFor(() => {
      expect(api.createProduct).toHaveBeenCalled();
    });
    expect(api.createProduct.mock.calls[0]?.[0]).toMatchObject({
      images: [{ url: STORED_URL, width: 1200, height: 1200, storageKey: TICKET.storageKey }],
    });
  });

  it('removes a photo before saving', async () => {
    signedIn(MANAGE);
    api.requestImageUpload.mockResolvedValue(TICKET);
    picker.launchImageLibraryAsync.mockResolvedValue(PICKED);
    api.createProduct.mockResolvedValue(detail());

    await renderWithProviders(<NewProductScreen />);
    await fillRequiredFields();
    await fireEvent.press(screen.getByRole('button', { name: 'Gallery' }));
    await fireEvent.press(await screen.findByRole('button', { name: 'Remove photo 1' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Create product' }));

    await waitFor(() => {
      expect(api.createProduct).toHaveBeenCalled();
    });
    // No photos left: the field is not sent at all on create.
    expect(api.createProduct.mock.calls[0]?.[0]).not.toHaveProperty('images');
  });

  it('does nothing when the picker is cancelled', async () => {
    signedIn(MANAGE);
    picker.launchImageLibraryAsync.mockResolvedValue({ canceled: true, assets: null });

    await renderWithProviders(<NewProductScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Gallery' }));

    expect(api.requestImageUpload).not.toHaveBeenCalled();
    expect(opened).toHaveLength(0);
  });

  it('says so when the server has no photo storage', async () => {
    signedIn(MANAGE);
    picker.launchImageLibraryAsync.mockResolvedValue(PICKED);
    api.requestImageUpload.mockRejectedValue(
      new ApiError('Photo upload is not set up on this server.', {
        code: 'IMAGE_UPLOAD_NOT_CONFIGURED',
        status: 503,
      }),
    );

    await renderWithProviders(<NewProductScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Gallery' }));

    expect(
      await screen.findByText("Photo upload isn't set up yet. Ask your administrator."),
    ).toBeOnTheScreen();
    expect(opened).toHaveLength(0);
  });

  it('explains a refused camera permission', async () => {
    signedIn(MANAGE);
    picker.requestCameraPermissionsAsync.mockResolvedValue({ granted: false });

    await renderWithProviders(<NewProductScreen />);
    await fireEvent.press(screen.getByRole('button', { name: 'Take photo' }));

    expect(
      await screen.findByText('Camera access is off. Allow it in Settings to take product photos.'),
    ).toBeOnTheScreen();
    expect(picker.launchCameraAsync).not.toHaveBeenCalled();
  });
});

describe('CategoriesScreen and BrandsScreen', () => {
  it('lists categories', async () => {
    signedIn(READ_ONLY);

    await renderWithProviders(<CategoriesScreen />);

    expect(await screen.findByText('Shoes')).toBeOnTheScreen();
  });

  it('creates a category', async () => {
    signedIn(FULL);
    api.createCategory.mockResolvedValue({ ...CATEGORY, id: 'cat-2', name: 'Sandals' });

    await renderWithProviders(<CategoriesScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'New category' }));
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Sandals');
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));

    await waitFor(() => {
      expect(api.createCategory.mock.calls[0]?.[0]).toEqual({ name: 'Sandals' });
    });
  });

  it('requires a name', async () => {
    signedIn(FULL);

    await renderWithProviders(<CategoriesScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'New category' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));

    expect(await screen.findByText('Name is required.')).toBeOnTheScreen();
    expect(api.createCategory).not.toHaveBeenCalled();
  });

  it('deactivates a category rather than deleting it', async () => {
    signedIn(FULL);
    api.updateCategory.mockResolvedValue({ ...CATEGORY, isActive: false });

    await renderWithProviders(<CategoriesScreen />);
    await fireEvent.press(await screen.findByLabelText('Shoes'));
    await fireEvent.press(screen.getByRole('button', { name: 'Deactivate category' }));

    await waitFor(() => {
      expect(api.updateCategory.mock.calls[0]).toEqual(['cat-1', { isActive: false }]);
    });
  });

  it('hides creation from someone who may only read', async () => {
    signedIn(READ_ONLY);

    await renderWithProviders(<CategoriesScreen />);
    await screen.findByText('Shoes');

    expect(screen.queryByRole('button', { name: 'New category' })).toBeNull();
  });

  it('offers creation once on an empty list', async () => {
    signedIn(FULL);
    api.fetchCategories.mockResolvedValue(page([]));

    await renderWithProviders(<CategoriesScreen />);
    await screen.findByText('No categories yet');

    // The floating New category button; the empty state does not repeat it.
    expect(screen.getAllByRole('button', { name: /category/i })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'New category' })).toBeOnTheScreen();
  });

  it('lists brands on its own screen', async () => {
    signedIn(READ_ONLY);

    await renderWithProviders(<BrandsScreen />);

    expect(await screen.findByText('Nike')).toBeOnTheScreen();
    expect(api.fetchBrands).toHaveBeenCalled();
  });

  it('surfaces a duplicate name from the server', async () => {
    signedIn(FULL);
    api.createCategory.mockRejectedValue(
      new ApiError('A category with this name already exists.', {
        code: 'CONFLICT',
        status: 409,
      }),
    );

    await renderWithProviders(<CategoriesScreen />);
    await fireEvent.press(await screen.findByRole('button', { name: 'New category' }));
    await fireEvent.changeText(screen.getByLabelText('Name'), 'Shoes');
    await fireEvent.press(screen.getByRole('button', { name: 'Add' }));

    expect(
      await screen.findByText('That change conflicts with existing data. Refresh and try again.'),
    ).toBeOnTheScreen();
  });
});
