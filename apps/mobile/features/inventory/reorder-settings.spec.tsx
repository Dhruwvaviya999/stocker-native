/**
 * Setting a reorder policy from the stock-position screen.
 *
 * The real detail screen, the real query layer, the real form; only the HTTP
 * transport is mocked. What matters here is the SHAPE of what gets sent —
 * absent and null mean different things to the server, and a form that
 * confused them would silently clear a threshold somebody meant to keep.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import InventoryDetailScreen from '@/app/(app)/inventory/[id]';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { Inventory, InventoryDetail } from './types';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({ id: 'inv-shop' }),
}));

jest.mock('@/features/inventory/api', () => ({
  fetchInventory: jest.fn(),
  fetchInventoryDetail: jest.fn(),
  fetchLowStock: jest.fn(),
  fetchMovements: jest.fn(),
  fetchVariantPositions: jest.fn(),
  updateReorderSettings: jest.fn(),
  stockIn: jest.fn(),
  stockOut: jest.fn(),
  stockReturn: jest.fn(),
  stockAdjust: jest.fn(),
  stockTransfer: jest.fn(),
}));

type ApiMocks = Record<'fetchInventoryDetail' | 'updateReorderSettings', jest.Mock>;

const api = jest.requireMock('@/features/inventory/api') as ApiMocks;

function position(overrides: Partial<Inventory> = {}): Inventory {
  return {
    id: 'inv-shop',
    location: 'SHOP',
    quantity: 40,
    product: {
      productId: 'prod-1',
      articleNo: 'AIR-1024',
      articleName: 'Nike Air Max',
      variantId: 'var-1',
      sku: 'AIR-1024-9-BLACK',
      size: '9',
      color: 'Black',
    },
    updatedAt: '2026-08-24T09:00:00.000Z',
    stockState: 'NORMAL',
    reorderPoint: 10,
    reorderTarget: 50,
    isReorderEnabled: true,
    suggestedReplenishment: 10,
    ...overrides,
  };
}

function detail(overrides: Partial<Inventory> = {}): InventoryDetail {
  return { inventory: position(overrides), recentMovements: [] };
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

const MANAGER = ['inventory:read', 'inventory:history', 'inventory:reorder_settings'];
const STAFF = ['inventory:read', 'inventory:history'];

beforeEach(() => {
  api.fetchInventoryDetail.mockReset();
  api.updateReorderSettings.mockReset();

  api.fetchInventoryDetail.mockResolvedValue(detail());
  api.updateReorderSettings.mockImplementation(() => Promise.resolve(detail()));
});

describe('reorder settings on a stock position', () => {
  it('shows the stored policy and the suggested order', async () => {
    signedIn(MANAGER);
    api.fetchInventoryDetail.mockResolvedValue(
      detail({ quantity: 8, stockState: 'LOW', suggestedReplenishment: 42 }),
    );

    await renderWithProviders(<InventoryDetailScreen />);

    expect(await screen.findByText('Reorder point')).toBeTruthy();
    expect(screen.getByText('Suggested order')).toBeTruthy();
    expect(screen.getByText('42 units')).toBeTruthy();
  });

  it('offers nothing that would place an order', async () => {
    // Section 117: no purchase order is created from a stock level. The
    // suggestion is a number for a person to act on, and nothing more.
    signedIn(MANAGER);
    api.fetchInventoryDetail.mockResolvedValue(
      detail({ quantity: 8, stockState: 'LOW', suggestedReplenishment: 42 }),
    );

    await renderWithProviders(<InventoryDetailScreen />);
    await screen.findByText('Suggested order');

    expect(screen.queryByText(/order now/i)).toBeNull();
    expect(screen.queryByText(/create purchase/i)).toBeNull();
  });

  it('hides the controls from somebody who cannot use them', async () => {
    signedIn(STAFF);

    await renderWithProviders(<InventoryDetailScreen />);
    await screen.findByText('Reorder point');

    // The policy is still SHOWN — knowing the threshold is part of reading the
    // screen. Only the means to change it is absent.
    expect(screen.queryByText('Edit thresholds')).toBeNull();
    expect(screen.queryByLabelText('Alerts for this item')).toBeNull();
  });

  it('sends both fields when they are saved together', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<InventoryDetailScreen />);
    await fireEvent.press(await screen.findByLabelText('Edit thresholds'));

    await fireEvent.changeText(screen.getByLabelText('Reorder point'), '15');
    await fireEvent.changeText(screen.getByLabelText('Reorder target'), '60');
    await fireEvent.press(screen.getByLabelText('Save'));

    await waitFor(() => {
      expect(api.updateReorderSettings.mock.calls[0]?.[1]).toEqual({
        reorderPoint: 15,
        reorderTarget: 60,
      });
    });
  });

  it('sends null for a box somebody emptied', async () => {
    // THE CASE THAT MATTERS. A blank box has to mean "clear it" — the server
    // reads null as "no threshold", and the alternative would make a threshold
    // impossible to remove.
    signedIn(MANAGER);

    await renderWithProviders(<InventoryDetailScreen />);
    await fireEvent.press(await screen.findByLabelText('Edit thresholds'));

    await fireEvent.changeText(screen.getByLabelText('Reorder target'), '');
    await fireEvent.press(screen.getByLabelText('Save'));

    await waitFor(() => {
      expect(api.updateReorderSettings.mock.calls[0]?.[1]).toEqual({
        reorderPoint: 10,
        reorderTarget: null,
      });
    });
  });

  it('refuses a target below the point before asking the server', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<InventoryDetailScreen />);
    await fireEvent.press(await screen.findByLabelText('Edit thresholds'));

    await fireEvent.changeText(screen.getByLabelText('Reorder point'), '80');
    await fireEvent.changeText(screen.getByLabelText('Reorder target'), '20');
    await fireEvent.press(screen.getByLabelText('Save'));

    expect(await screen.findByText(/must be at least the reorder point/i)).toBeTruthy();
    // Saved a round trip. The server checks again regardless.
    expect(api.updateReorderSettings).not.toHaveBeenCalled();
  });

  it('refuses a fractional threshold', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<InventoryDetailScreen />);
    await fireEvent.press(await screen.findByLabelText('Edit thresholds'));

    await fireEvent.changeText(screen.getByLabelText('Reorder point'), '2.5');
    await fireEvent.press(screen.getByLabelText('Save'));

    expect(await screen.findByText(/Whole units only/i)).toBeTruthy();
    expect(api.updateReorderSettings).not.toHaveBeenCalled();
  });

  it('mutes a position without discarding its thresholds', async () => {
    signedIn(MANAGER);

    await renderWithProviders(<InventoryDetailScreen />);
    const toggle = await screen.findByLabelText('Alerts for this item');
    await fireEvent(toggle, 'valueChange', false);

    await waitFor(() => {
      // ONLY the flag. The thresholds are untouched, which is what "mute"
      // means — the state is still calculated, only the alert is suppressed.
      expect(api.updateReorderSettings.mock.calls[0]?.[1]).toEqual({ isReorderEnabled: false });
    });
  });

  it('says out loud that a position with no threshold is only watched for empty', async () => {
    signedIn(MANAGER);
    api.fetchInventoryDetail.mockResolvedValue(
      detail({ reorderPoint: null, reorderTarget: null, suggestedReplenishment: null }),
    );

    await renderWithProviders(<InventoryDetailScreen />);

    expect(await screen.findByText(/only reported when it runs out completely/i)).toBeTruthy();
  });
});
