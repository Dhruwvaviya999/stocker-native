/**
 * The notification centre, the settings screen and the low-stock list.
 *
 * The real screens with the real query layer and the real design system; only
 * the HTTP transport is mocked. A pass here means the flow a person walks
 * actually works.
 *
 * NOTHING IN THIS FILE ASSERTS A PUSH NOTIFICATION WAS DELIVERED, because none
 * was. `expo-notifications` is mocked, no device is involved and no request
 * leaves the process. What is asserted is everything up to the handover: the
 * records, the badge, the preferences and the navigation.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react-native';

import LowStockScreen from '@/app/(app)/inventory/low-stock';
import NotificationSettingsScreen from '@/app/(app)/notification-settings';
import NotificationsScreen from '@/app/(app)/notifications';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { Inventory } from '@/features/inventory';

import type { Notification, NotificationPreferences } from './types';

const mockPush = jest.fn();
const mockBack = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, back: mockBack, replace: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({}),
}));

jest.mock('@/features/notifications/api', () => ({
  fetchNotifications: jest.fn(),
  fetchUnreadCount: jest.fn(),
  fetchNotificationPreferences: jest.fn(),
  markNotificationRead: jest.fn(),
  markAllNotificationsRead: jest.fn(),
  updateNotificationPreferences: jest.fn(),
  registerPushToken: jest.fn(),
  deactivatePushToken: jest.fn(),
}));

jest.mock('@/features/inventory/api', () => ({
  fetchLowStock: jest.fn(),
  fetchInventory: jest.fn(),
  fetchInventoryDetail: jest.fn(),
  fetchMovements: jest.fn(),
  fetchVariantPositions: jest.fn(),
  updateReorderSettings: jest.fn(),
  stockIn: jest.fn(),
  stockOut: jest.fn(),
  stockReturn: jest.fn(),
  stockAdjust: jest.fn(),
  stockTransfer: jest.fn(),
}));

/**
 * The settings screen asks for a push address on mount. Reporting the platform
 * as unsupported is the honest answer in a Jest environment — there is no
 * device — and it exercises the branch that says so out loud.
 */
jest.mock('@/features/notifications/push', () => {
  const actual = jest.requireActual(
    '@/features/notifications/push',
  ) as typeof import('./push');

  return {
    ...actual,
    ensurePushRegistration: jest.fn().mockResolvedValue({
      registered: false,
      reason: 'unsupported-platform',
    }),
  };
});

type NotificationApiMocks = Record<
  | 'fetchNotifications'
  | 'fetchUnreadCount'
  | 'fetchNotificationPreferences'
  | 'markNotificationRead'
  | 'markAllNotificationsRead'
  | 'updateNotificationPreferences'
  | 'registerPushToken'
  | 'deactivatePushToken',
  jest.Mock
>;

type InventoryApiMocks = Record<'fetchLowStock' | 'updateReorderSettings', jest.Mock>;

const api = jest.requireMock('@/features/notifications/api') as NotificationApiMocks;
const inventoryApi = jest.requireMock('@/features/inventory/api') as InventoryApiMocks;

function notification(overrides: Partial<Notification> = {}): Notification {
  return {
    id: 'n-1',
    type: 'LOW_STOCK',
    title: 'Low stock: Nike Air Max',
    body: 'Shop · 8 available · reorder at 10',
    isRead: false,
    referenceType: 'INVENTORY',
    referenceId: '507f1f77bcf86cd799439011',
    metadata: { quantity: 8, reorderPoint: 10, location: 'SHOP' },
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function position(overrides: Partial<Inventory> = {}): Inventory {
  return {
    id: 'inv-shop',
    location: 'SHOP',
    quantity: 8,
    product: {
      productId: 'prod-1',
      articleNo: 'AIR-1024',
      articleName: 'Nike Air Max',
      variantId: 'var-1',
      sku: 'AIR-1024-9-BLACK',
      sizeType: 'BIG',
      size: '9',
      color: 'Black',
    },
    updatedAt: '2026-08-24T09:00:00.000Z',
    stockState: 'LOW',
    reorderPoint: 10,
    reorderTarget: 50,
    isReorderEnabled: true,
    suggestedReplenishment: 42,
    ...overrides,
  };
}

function page<T>(items: T[], total = items.length) {
  return { items, meta: { page: 1, limit: 20, total, totalPages: 1, hasMore: false } };
}

function preferences(overrides: Partial<NotificationPreferences> = {}): NotificationPreferences {
  return {
    pushEnabled: true,
    lowStockPushEnabled: true,
    outOfStockPushEnabled: true,
    ...overrides,
  };
}

function signedIn(permissions: readonly string[] = ['inventory:read']): void {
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

beforeEach(() => {
  for (const mock of [...Object.values(api), ...Object.values(inventoryApi)]) {
    mock.mockReset();
  }
  mockPush.mockReset();
  mockBack.mockReset();

  api.fetchNotifications.mockResolvedValue(page([notification()]));
  api.fetchUnreadCount.mockResolvedValue({ count: 1 });
  api.fetchNotificationPreferences.mockResolvedValue(preferences());
  api.markNotificationRead.mockResolvedValue(notification({ isRead: true }));
  api.markAllNotificationsRead.mockResolvedValue({ updated: 1 });
  api.updateNotificationPreferences.mockImplementation((changes: Partial<NotificationPreferences>) =>
    Promise.resolve(preferences(changes)),
  );

  inventoryApi.fetchLowStock.mockResolvedValue(page([position()]));

  signedIn();
});

/* ========================================================================== */
/* The notification centre                                                    */
/* ========================================================================== */

describe('NotificationsScreen', () => {
  it('lists what the person has been told', async () => {
    await renderWithProviders(<NotificationsScreen />);

    expect(await screen.findByText('Low stock: Nike Air Max')).toBeTruthy();
    expect(screen.getByText('Shop · 8 available · reorder at 10')).toBeTruthy();
  });

  it('marks one read when it is opened, and navigates to the position', async () => {
    await renderWithProviders(<NotificationsScreen />);

    fireEvent.press(await screen.findByText('Low stock: Nike Air Max'));

    await waitFor(() => {
      // The id, and whatever context React Query appends after it.
      expect(api.markNotificationRead.mock.calls[0]?.[0]).toBe('n-1');
    });
    // The POSITION, not the notification. A notification records what was true;
    // the position screen shows what is true now.
    expect(mockPush).toHaveBeenCalledWith('/inventory/507f1f77bcf86cd799439011');
  });

  it('does not mark an already-read notification read again', async () => {
    api.fetchNotifications.mockResolvedValue(page([notification({ isRead: true })]));

    await renderWithProviders(<NotificationsScreen />);
    fireEvent.press(await screen.findByText('Low stock: Nike Air Max'));

    await waitFor(() => {
      expect(mockPush).toHaveBeenCalled();
    });
    expect(api.markNotificationRead).not.toHaveBeenCalled();
  });

  it('opens nothing for a notification with no reference it understands', async () => {
    api.fetchNotifications.mockResolvedValue(
      page([notification({ referenceType: undefined, referenceId: undefined })]),
    );

    await renderWithProviders(<NotificationsScreen />);
    fireEvent.press(await screen.findByText('Low stock: Nike Air Max'));

    await waitFor(() => {
      expect(api.markNotificationRead).toHaveBeenCalled();
    });
    // Read, but going nowhere — better than navigating wrongly.
    expect(mockPush).not.toHaveBeenCalled();
  });

  it('asks the server for unread only, rather than filtering on the client', async () => {
    await renderWithProviders(<NotificationsScreen />);
    await screen.findByText('Low stock: Nike Air Max');

    fireEvent.press(screen.getByText('Show unread only'));

    await waitFor(() => {
      expect(api.fetchNotifications).toHaveBeenLastCalledWith(
        expect.objectContaining({ unreadOnly: true }),
        expect.anything(),
      );
    });
  });

  it('marks everything read in one request', async () => {
    await renderWithProviders(<NotificationsScreen />);
    await screen.findByText('Low stock: Nike Air Max');

    fireEvent.press(screen.getByText('Mark all read'));

    await waitFor(() => {
      expect(api.markAllNotificationsRead).toHaveBeenCalledTimes(1);
    });
  });

  it('says why the list is empty, and what makes it fill up', async () => {
    api.fetchNotifications.mockResolvedValue(page([]));

    await renderWithProviders(<NotificationsScreen />);

    expect(await screen.findByText('No notifications')).toBeTruthy();
    // The second half matters: an empty list is only reassuring if somebody has
    // set a threshold.
    expect(screen.getByText(/Set a reorder point/i)).toBeTruthy();
  });
});

/* ========================================================================== */
/* Push preferences                                                           */
/* ========================================================================== */

describe('NotificationSettingsScreen', () => {
  it('shows the stored preferences', async () => {
    await renderWithProviders(<NotificationSettingsScreen />);

    const master = await screen.findByLabelText('Push notifications');
    expect(master.props.value).toBe(true);
  });

  it('sends only the switch that changed', async () => {
    await renderWithProviders(<NotificationSettingsScreen />);

    const low = await screen.findByLabelText('Low stock');
    fireEvent(low, 'valueChange', false);

    await waitFor(() => {
      // ONLY that key. Sending the whole object back would overwrite a change
      // made on another device between this screen loading and the tap.
      expect(api.updateNotificationPreferences.mock.calls[0]?.[0]).toEqual({
        lowStockPushEnabled: false,
      });
    });
  });

  it('disables the per-type switches when push is off, rather than hiding them', async () => {
    api.fetchNotificationPreferences.mockResolvedValue(preferences({ pushEnabled: false }));

    await renderWithProviders(<NotificationSettingsScreen />);

    // Still present: hiding them would lose settings a person had chosen and
    // make the master switch look as though it deleted something.
    const low = await screen.findByLabelText('Low stock');
    expect(low.props.disabled).toBe(true);
  });

  it('says plainly that alerts still arrive without push', async () => {
    await renderWithProviders(<NotificationSettingsScreen />);

    // The mocked registration reports an unsupported platform, which is the
    // truth in a test environment.
    // One sentence: the state, and the reassurance that nothing is lost.
    expect(
      await screen.findByText(
        'Push notifications are not available on the web. Alerts appear in the notification centre.',
      ),
    ).toBeTruthy();
  });
});

/* ========================================================================== */
/* Low stock                                                                  */
/* ========================================================================== */

describe('LowStockScreen', () => {
  it('lists positions needing attention with their state', async () => {
    await renderWithProviders(<LowStockScreen />);

    const row = await screen.findByLabelText('Nike Air Max, 8 at Shop, low stock');
    expect(within(row).getByText('Low stock')).toBeTruthy();
    expect(within(row).getByText('Min 10')).toBeTruthy();
  });

  it('narrows to one state through the server', async () => {
    await renderWithProviders(<LowStockScreen />);
    await screen.findByText('Nike Air Max');

    fireEvent.press(screen.getByLabelText('Out of stock'));

    await waitFor(() => {
      // UPPERCASE, exactly as the server's `StockState` enum spells it. See
      // `wire-contract.spec.ts` for why this is asserted as a literal.
      expect(inventoryApi.fetchLowStock).toHaveBeenLastCalledWith(
        expect.objectContaining({ state: 'OUT_OF_STOCK' }),
        expect.anything(),
      );
    });
  });

  it('filters by location through the server', async () => {
    await renderWithProviders(<LowStockScreen />);
    await screen.findByText('Nike Air Max');

    fireEvent.press(screen.getByLabelText('Godown'));

    await waitFor(() => {
      expect(inventoryApi.fetchLowStock).toHaveBeenLastCalledWith(
        expect.objectContaining({ location: 'GODOWN' }),
        expect.anything(),
      );
    });
  });

  it('opens the position behind a row', async () => {
    await renderWithProviders(<LowStockScreen />);

    fireEvent.press(await screen.findByLabelText('Nike Air Max, 8 at Shop, low stock'));

    expect(mockPush).toHaveBeenCalledWith('/inventory/inv-shop');
  });

  it('says whether an empty list means "all fine" or "nothing is being watched"', async () => {
    inventoryApi.fetchLowStock.mockResolvedValue(page([]));

    await renderWithProviders(<LowStockScreen />);

    expect(await screen.findByText('Nothing is running low')).toBeTruthy();
    expect(screen.getByText(/Set a reorder point/i)).toBeTruthy();
  });

  it('offers nothing that would order stock', async () => {
    // Section 117: no purchase order is created from a stock level, by anything,
    // ever. The suggestion is a number for a person to act on.
    await renderWithProviders(<LowStockScreen />);
    await screen.findByText('Nike Air Max');

    expect(screen.queryByText(/reorder now/i)).toBeNull();
    expect(screen.queryByText(/create purchase order/i)).toBeNull();
    expect(screen.queryByText(/order stock/i)).toBeNull();
  });
});
