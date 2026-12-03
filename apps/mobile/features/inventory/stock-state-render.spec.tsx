/**
 * The three stock states, rendered by the real screens from a real payload.
 *
 * ==================== WHY THIS IS NOT IN THE OTHER SCREEN SPEC ====================
 * Every other screen suite mocks `features/inventory/api` — the module that
 * PARSES. That is the right seam for testing what a screen does with data, and
 * it is exactly the seam the Phase 12 casing defect slipped through: the Zod
 * schemas were never handed a payload, so a schema expecting `'low'` and a
 * server sending `'LOW'` could coexist for a whole phase without one test
 * noticing.
 *
 * This file mocks one layer lower — the HTTP transport — so the payload is the
 * server's, the parse is real, and what reaches the screen has survived both.
 * If the wire vocabulary and the client vocabulary ever part company again,
 * these screens go blank here rather than in somebody's hand.
 *
 * The payload strings are written out in the SERVER's vocabulary on purpose and
 * are not derived from any client type. See `wire-contract.spec.ts`.
 * =================================================================================
 */

import { screen, within } from '@testing-library/react-native';

import InventoryDetailScreen from '@/app/(app)/inventory/[id]';
import LowStockScreen from '@/app/(app)/inventory/low-stock';
import InventoryScreen from '@/app/(app)/(tabs)/inventory';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

let mockParams: Record<string, string> = {};

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
    back: jest.fn(),
    canGoBack: () => true,
  }),
  useLocalSearchParams: () => mockParams,
}));

jest.mock('@/lib/api', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/lib/api'),
  apiGet: jest.fn(),
  apiPatch: jest.fn(),
  apiPost: jest.fn(),
}));

// eslint-disable-next-line import/first -- must follow the mock factory above.
import { apiGet } from '@/lib/api';

const mockGet = apiGet as jest.MockedFunction<typeof apiGet>;

const PERMISSIONS = ['inventory:read', 'inventory:history', 'inventory:stock_in'];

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
        username: 'user01',
        membershipId: 'm-1',
        role: 'MANAGER',
        isActive: true,
      },
    ],
    activeCompanyId: 'company-a',
    permissions: new Set(PERMISSIONS),
  });
}

/** A position exactly as the API writes one. `stockState` is a plain string. */
function serverPosition(
  id: string,
  articleName: string,
  quantity: number,
  stockState: string,
  reorderPoint: number | null,
): unknown {
  return {
    id,
    location: 'SHOP',
    quantity,
    product: {
      productId: `prod-${id}`,
      articleNo: `ART-${id}`,
      articleName,
      variantId: `var-${id}`,
      sku: `SKU-${id}`,
      sizeType: 'BIG',
      size: '9',
      color: 'Black',
    },
    updatedAt: '2026-08-27T07:05:14.379Z',
    stockState,
    reorderPoint,
    reorderTarget: reorderPoint === null ? null : reorderPoint * 3,
    isReorderEnabled: true,
    suggestedReplenishment: reorderPoint === null ? null : reorderPoint * 3 - quantity,
  };
}

const HEALTHY = serverPosition('inv-normal', 'Healthy Boot', 40, 'NORMAL', null);
const RUNNING_LOW = serverPosition('inv-low', 'Low Sandal', 8, 'LOW', 10);
const EMPTY = serverPosition('inv-out', 'Empty Loafer', 0, 'OUT_OF_STOCK', 5);

function page(items: unknown[]): unknown {
  return {
    items,
    meta: { page: 1, limit: 20, total: items.length, totalPages: 1, hasMore: false },
  };
}

/**
 * Routes by path, the way the server does.
 *
 * A single blanket resolution would let a screen that asked for the wrong thing
 * still render, which is the opposite of what this file is for.
 */
function serveInventory(positions: unknown[], detailFor?: unknown): void {
  mockGet.mockImplementation((path: string) => {
    if (path.startsWith('/api/v1/inventory/low-stock')) {
      return Promise.resolve(page(positions));
    }
    if (/^\/api\/v1\/inventory\/variants\//.test(path)) {
      return Promise.resolve(positions);
    }
    if (/^\/api\/v1\/inventory\/[^/?]+$/.test(path)) {
      return Promise.resolve({
        inventory: detailFor ?? positions[0],
        recentMovements: [],
      });
    }
    if (path.startsWith('/api/v1/inventory')) {
      return Promise.resolve(page(positions));
    }
    // Anything else a screen reaches for — taxonomy for the filter sheet, say —
    // answers empty rather than throwing, so a missing route shows up as a
    // missing row instead of an unhandled rejection.
    return Promise.resolve(page([]));
  });
}

beforeEach(() => {
  mockParams = {};
  mockGet.mockReset();
  useAuthStore.setState({ status: 'unauthenticated', user: null });
  useCompanyStore.setState({ companies: [], activeCompanyId: null, permissions: new Set() });
});

describe('the inventory list, fed by the real transport', () => {
  it('renders all three states in one list, each with its own badge', async () => {
    signedIn();
    serveInventory([HEALTHY, RUNNING_LOW, EMPTY]);

    await renderWithProviders(<InventoryScreen />);

    // Finding the rows at all is half the assertion: a schema that rejected the
    // server's vocabulary would have failed the whole page, not one badge.
    const low = await screen.findByLabelText(
      'Low Sandal, size 9, Black, BIG, 8 at Shop, low stock',
    );
    const out = await screen.findByLabelText(
      'Empty Loafer, size 9, Black, BIG, 0 at Shop, out of stock',
    );
    const healthy = await screen.findByLabelText('Healthy Boot, size 9, Black, BIG, 40 at Shop');

    expect(within(low).getByText('Low stock')).toBeTruthy();
    expect(within(out).getByText('Out of stock')).toBeTruthy();

    // Nothing to say about a healthy row, and saying it anyway would bury the
    // two rows that need somebody.
    expect(within(healthy).queryByText('Low stock')).toBeNull();
    expect(within(healthy).queryByText('Out of stock')).toBeNull();
    expect(within(healthy).queryByText('In stock')).toBeNull();
  });

  it('carries the reorder point through the parse', async () => {
    // Not decoration: it is the number that makes "low" mean something, and it
    // travels in the same payload as the state that was derived from it.
    signedIn();
    serveInventory([RUNNING_LOW]);

    await renderWithProviders(<InventoryScreen />);

    const row = await screen.findByLabelText(
      'Low Sandal, size 9, Black, BIG, 8 at Shop, low stock',
    );
    expect(within(row).getByText('Min 10')).toBeTruthy();
  });
});

describe('the low-stock screen, fed by the real transport', () => {
  it('renders both attention states', async () => {
    signedIn();
    serveInventory([EMPTY, RUNNING_LOW]);

    await renderWithProviders(<LowStockScreen />);

    expect(await screen.findByText('Empty Loafer')).toBeTruthy();
    expect(await screen.findByText('Low Sandal')).toBeTruthy();
    expect(await screen.findByText('2 needing attention')).toBeTruthy();
  });
});

describe('the detail screen, fed by the real transport', () => {
  it.each([
    ['NORMAL', HEALTHY, 'In stock'],
    ['LOW', RUNNING_LOW, 'Low stock'],
    ['OUT_OF_STOCK', EMPTY, 'Out of stock'],
  ])('names the %s state out loud', async (_state, position, label) => {
    // The detail screen sets `showNormal`, because here the state is the answer
    // to the question somebody asked by opening the screen.
    signedIn();
    mockParams = { id: 'inv-detail' };
    serveInventory([position], position);

    await renderWithProviders(<InventoryDetailScreen />);

    // `findAllByText`, because the state is named TWICE on this screen — on the
    // position card and again on the all-locations row beneath it. Both come
    // from the same parsed value, and a single-match query would fail on the
    // agreement rather than on a defect.
    expect(await screen.findAllByText(label)).not.toHaveLength(0);
  });
});
