/**
 * Opening stock: the counts for a whole product, entered once, with no supplier.
 */
import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import OpeningStockScreen from '@/app/(app)/inventory/opening-stock';
import type { ProductDetail } from '@/features/catalog';
import { ApiError } from '@/lib/api';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { Inventory } from './types';

const mockBack = jest.fn();
let mockParams: Record<string, string> = {};

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    back: mockBack,
    canGoBack: () => true,
  }),
  useLocalSearchParams: () => mockParams,
}));

jest.mock('@/features/inventory/api', () => ({
  fetchProductPositions: jest.fn(),
  recordOpeningStock: jest.fn(),
}));

jest.mock('@/features/catalog/api', () => ({
  fetchProduct: jest.fn(),
}));

const inventoryApi = jest.requireMock('@/features/inventory/api') as Record<
  'fetchProductPositions' | 'recordOpeningStock',
  jest.Mock
>;
const catalogApi = jest.requireMock('@/features/catalog/api') as Record<'fetchProduct', jest.Mock>;

function variant(id: string, size: string, isActive = true): ProductDetail['variants'][number] {
  return {
    id,
    sku: `AIR-1024-${size}`,
    sizeType: 'BIG',
    size,
    color: 'Black',
    effectiveSellingPricePaise: 499900,
    effectivePurchasePricePaise: 300000,
    isActive,
  };
}

function product(overrides: Partial<ProductDetail> = {}): ProductDetail {
  return {
    id: 'prod-1',
    articleNo: 'AIR-1024',
    articleName: 'Nike Air Max',
    brand: { id: 'brand-1', name: 'Nike', isActive: true },
    category: { id: 'cat-1', name: 'Shoes', isActive: true },
    basePurchasePricePaise: 300000,
    baseSellingPricePaise: 499900,
    unit: 'PAIR',
    images: [],
    variants: [variant('var-8', '8'), variant('var-9', '9'), variant('var-old', '7', false)],
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function stocked(variantId: string, size: string, quantity: number): Inventory {
  return {
    id: `inv-${variantId}`,
    location: 'SHOP',
    quantity,
    product: {
      productId: 'prod-1',
      articleNo: 'AIR-1024',
      articleName: 'Nike Air Max',
      variantId,
      sku: `AIR-1024-${size}`,
      sizeType: 'BIG',
      size,
      color: 'Black',
    },
    updatedAt: '2026-08-24T09:00:00.000Z',
    stockState: 'NORMAL',
    reorderPoint: null,
    reorderTarget: null,
    isReorderEnabled: true,
    suggestedReplenishment: null,
  };
}

function signedIn(): void {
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
        username: 'manager01',
        membershipId: 'm-1',
        role: 'MANAGER',
        isActive: true,
      },
    ],
    activeCompanyId: 'company-a',
    permissions: new Set(['inventory:read', 'inventory:adjust', 'product:read']),
  });
}

const EIGHT = '8 · Black · BIG';
const NINE = '9 · Black · BIG';

beforeEach(() => {
  inventoryApi.fetchProductPositions.mockReset();
  inventoryApi.recordOpeningStock.mockReset();
  catalogApi.fetchProduct.mockReset();
  mockBack.mockReset();
  mockParams = { productId: 'prod-1' };
  signedIn();

  catalogApi.fetchProduct.mockResolvedValue(product());
  inventoryApi.fetchProductPositions.mockResolvedValue([]);
  inventoryApi.recordOpeningStock.mockResolvedValue({
    inventory: [],
    movements: [],
    replayed: false,
  });
});

async function saveAndConfirm(): Promise<void> {
  await fireEvent.press(screen.getByRole('button', { name: 'Save opening stock' }));
  expect(await screen.findByText('Save opening stock?')).toBeTruthy();
  await fireEvent.press(screen.getByLabelText('Save'));
}

describe('OpeningStockScreen', () => {
  it('asks for Shop and Godown for every active size, and none for a retired one', async () => {
    await renderWithProviders(<OpeningStockScreen />);

    expect(await screen.findByLabelText(`${EIGHT}, Shop`)).toBeOnTheScreen();
    expect(screen.getByLabelText(`${EIGHT}, Godown`)).toBeOnTheScreen();
    expect(screen.getByLabelText(`${NINE}, Shop`)).toBeOnTheScreen();
    expect(screen.queryByText('7 · Black · BIG')).toBeNull();
  });

  it('saves every count as one request, in the order shown, with the note', async () => {
    await renderWithProviders(<OpeningStockScreen />);

    await fireEvent.changeText(await screen.findByLabelText(`${EIGHT}, Shop`), '4');
    await fireEvent.changeText(screen.getByLabelText(`${EIGHT}, Godown`), '12');
    await fireEvent.changeText(screen.getByLabelText(`${NINE}, Godown`), '20');
    // Zero and blank are "nothing on that shelf": no line at all.
    await fireEvent.changeText(screen.getByLabelText(`${NINE}, Shop`), '0');
    await fireEvent.changeText(screen.getByLabelText('Note'), 'Counted 3 Dec');

    expect(screen.getByLabelText('Total: 4 at Shop, 32 at Godown')).toBeOnTheScreen();
    await saveAndConfirm();

    await waitFor(() => {
      expect(inventoryApi.recordOpeningStock).toHaveBeenCalledTimes(1);
    });
    const [input] = inventoryApi.recordOpeningStock.mock.calls[0] as [Record<string, unknown>];
    expect(input['lines']).toEqual([
      { variant: 'var-8', location: 'SHOP', quantity: 4 },
      { variant: 'var-8', location: 'GODOWN', quantity: 12 },
      { variant: 'var-9', location: 'GODOWN', quantity: 20 },
    ]);
    expect(input['note']).toBe('Counted 3 Dec');
    expect(typeof input['idempotencyKey']).toBe('string');

    await waitFor(() => {
      expect(mockBack).toHaveBeenCalled();
    });
  });

  it('shows a stocked position read-only, and leaves it out', async () => {
    inventoryApi.fetchProductPositions.mockResolvedValue([stocked('var-8', '8', 5)]);

    await renderWithProviders(<OpeningStockScreen />);

    const held = await screen.findByLabelText(`${EIGHT}, Shop, 5 in stock`);
    expect(held.props.editable).toBe(false);
    expect(screen.queryByLabelText(`${EIGHT}, Shop`)).toBeNull();
    expect(screen.getByText('Already in stock. Change it with an adjustment.')).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByLabelText(`${EIGHT}, Godown`), '6');
    await saveAndConfirm();

    await waitFor(() => {
      expect(inventoryApi.recordOpeningStock).toHaveBeenCalledTimes(1);
    });
    const [input] = inventoryApi.recordOpeningStock.mock.calls[0] as [Record<string, unknown>];
    expect(input['lines']).toEqual([{ variant: 'var-8', location: 'GODOWN', quantity: 6 }]);
  });

  it('will not save a count that is not a whole number, or nothing at all', async () => {
    await renderWithProviders(<OpeningStockScreen />);

    const save = await screen.findByRole('button', { name: 'Save opening stock' });
    expect(save).toBeDisabled();

    await fireEvent.changeText(screen.getByLabelText(`${EIGHT}, Shop`), '2.5');
    expect(screen.getByText('Whole number')).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Save opening stock' })).toBeDisabled();
  });

  it('keeps the key for a retry after a refusal, and says nothing was saved', async () => {
    inventoryApi.recordOpeningStock.mockRejectedValueOnce(
      new ApiError(
        'This item already has stock at this location. Use an adjustment to correct it.',
        {
          code: 'INVENTORY_CONFLICT',
          status: 409,
        },
      ),
    );

    await renderWithProviders(<OpeningStockScreen />);
    await fireEvent.changeText(await screen.findByLabelText(`${NINE}, Godown`), '3');
    await saveAndConfirm();

    expect(
      await screen.findByText('Nothing was saved. You can safely try again.'),
    ).toBeOnTheScreen();
    expect(mockBack).not.toHaveBeenCalled();

    await saveAndConfirm();
    await waitFor(() => {
      expect(inventoryApi.recordOpeningStock).toHaveBeenCalledTimes(2);
    });
    const keys = inventoryApi.recordOpeningStock.mock.calls.map(
      (call) => (call[0] as { idempotencyKey: string }).idempotencyKey,
    );
    expect(keys[1]).toBe(keys[0]);
  });
});
