/**
 * The activity log and its detail screen.
 *
 * ==================== WHY THE TRANSPORT IS THE SEAM ====================
 * Every other screen suite in this app mocks its feature's own `api` module —
 * the module that PARSES. That is the right seam for testing what a screen does
 * with data, and it is exactly the seam the Phase 12 casing defect slipped
 * through: the Zod schemas were never handed a payload, so a schema expecting
 * one vocabulary and a server sending another could coexist for a whole phase.
 *
 * This file mocks one layer lower, so the payloads are the server's, the parse
 * is real, and what reaches the screen has survived both. The strings below are
 * written in the SERVER's vocabulary and are not derived from any client type;
 * `wire-contract.spec.ts` pins them against the enum definitions.
 * ======================================================================
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react-native';

import AuditDetailScreen from '@/app/(app)/audit/[id]';
import AuditScreen from '@/app/(app)/audit';
import SettingsScreen from '@/app/(app)/(tabs)/settings';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

const mockPush = jest.fn();
const mockBack = jest.fn();
let mockParams: Record<string, string> = {};

jest.mock('expo-router', () => ({
  useRouter: () => ({
    push: mockPush,
    back: mockBack,
    replace: jest.fn(),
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
import { ApiError, apiGet } from '@/lib/api';

const mockGet = apiGet as jest.MockedFunction<typeof apiGet>;

const MANAGER_PERMISSIONS = ['company:read', 'audit:read', 'inventory:read', 'category:read'];
const STAFF_PERMISSIONS = ['company:read', 'inventory:read', 'category:read'];

function signedIn(permissions: readonly string[], companyId = 'company-a'): void {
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
      {
        company: { id: 'company-b', name: 'Beta', code: 'BETA', isActive: true },
        username: 'user01',
        membershipId: 'm-2',
        role: 'MANAGER',
        isActive: true,
      },
    ],
    activeCompanyId: companyId,
    permissions: new Set(permissions),
  });
}

/** One record, exactly as the API writes it. Enum fields are plain strings. */
function serverRecord(overrides: Record<string, unknown> = {}): unknown {
  return {
    id: 'audit-1',
    action: 'SALE_FULFILLED',
    summary: 'Fulfilled sale SO-2026-000143 at SHOP',
    actor: { id: 'user-9', name: 'Priya', role: 'MANAGER', type: 'USER' },
    targetType: 'SALE',
    targetId: 'sale-1',
    requestId: 'a1b2c3d4e5f60718',
    metadata: { salesOrderNumber: 'SO-2026-000143', location: 'SHOP', unitCount: 3 },
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

function serverPage(items: unknown[], overrides: Record<string, unknown> = {}): unknown {
  return {
    items,
    meta: {
      page: 1,
      limit: 20,
      total: items.length,
      totalPages: 1,
      hasMore: false,
      ...overrides,
    },
  };
}

/** Records every audit path the screen asks for, so filters can be asserted. */
let requested: string[] = [];

function serveList(pages: unknown[]): void {
  let call = 0;
  mockGet.mockImplementation((path: string) => {
    requested.push(path);

    if (path.startsWith('/api/v1/audit-logs?') || path === '/api/v1/audit-logs') {
      const page = pages[Math.min(call, pages.length - 1)];
      call += 1;
      return Promise.resolve(page);
    }
    if (path.startsWith('/api/v1/audit-logs/')) {
      return Promise.resolve(serverRecord());
    }
    // Anything else a screen reaches for answers empty rather than throwing, so
    // a missing route shows up as a missing row instead of a rejection.
    return Promise.resolve(serverPage([]));
  });
}

beforeEach(() => {
  mockPush.mockClear();
  mockBack.mockClear();
  mockParams = {};
  requested = [];
  mockGet.mockReset();
  useAuthStore.setState({ status: 'unauthenticated', user: null });
  useCompanyStore.setState({ companies: [], activeCompanyId: null, permissions: new Set() });
});

/* ========================================================================== */
/* The feed                                                                   */
/* ========================================================================== */

describe('the activity log', () => {
  it('renders events grouped under a day heading', async () => {
    signedIn(MANAGER_PERMISSIONS);
    serveList([
      serverPage([
        serverRecord(),
        serverRecord({
          id: 'audit-2',
          action: 'MEMBER_ROLE_CHANGED',
          summary: "Changed Rahul's role from STAFF to MANAGER",
          actor: { id: 'user-8', name: 'Ada', role: 'ADMIN', type: 'USER' },
          targetType: 'MEMBERSHIP',
        }),
      ]),
    ]);

    await renderWithProviders(<AuditScreen />);

    // Finding rows at all is half the assertion: a schema that rejected the
    // server's vocabulary would have failed the whole page, not one row.
    expect(await screen.findByText('Sale fulfilled')).toBeTruthy();
    expect(await screen.findByText('Member role changed')).toBeTruthy();
    expect(await screen.findByText('TODAY')).toBeTruthy();
    expect(screen.getByText('2 recorded')).toBeTruthy();
  });

  it('names the actor and the role they held at the time', async () => {
    signedIn(MANAGER_PERMISSIONS);
    serveList([serverPage([serverRecord()])]);

    await renderWithProviders(<AuditScreen />);
    await screen.findByText('Sale fulfilled');

    // "Priya · MANAGER · 14:32" — the role is the snapshot, not a lookup.
    expect(screen.getByText(/Priya · MANAGER/)).toBeTruthy();
  });

  it('renders a system event as System rather than as a blank', async () => {
    signedIn(MANAGER_PERMISSIONS);
    serveList([
      serverPage([
        serverRecord({
          action: 'PRODUCT_CREATED',
          summary: 'Created product Nike Air Max',
          actor: { id: null, name: null, role: null, type: 'SYSTEM' },
          targetType: 'PRODUCT',
        }),
      ]),
    ]);

    await renderWithProviders(<AuditScreen />);
    await screen.findByText('Product created');

    expect(screen.getByText(/^System · /)).toBeTruthy();
  });

  it('reads a whole row as one label for a screen reader', async () => {
    signedIn(MANAGER_PERMISSIONS);
    serveList([serverPage([serverRecord()])]);

    await renderWithProviders(<AuditScreen />);

    const row = await screen.findByLabelText(/Sale fulfilled\. Fulfilled sale SO-2026-000143/);
    expect(row).toBeTruthy();
  });

  it('opens the detail screen when an event is tapped', async () => {
    signedIn(MANAGER_PERMISSIONS);
    serveList([serverPage([serverRecord()])]);

    await renderWithProviders(<AuditScreen />);
    await fireEvent.press(await screen.findByLabelText(/Sale fulfilled\./));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/audit/[id]',
      params: { id: 'audit-1' },
    });
  });

  it('shows a loading state before anything arrives', async () => {
    signedIn(MANAGER_PERMISSIONS);
    mockGet.mockImplementation(() => new Promise(() => undefined));

    await renderWithProviders(<AuditScreen />);

    /*
     * By LABEL, not by text. The feed now draws a skeleton of its own rows
     * rather than a captioned spinner, so there is nothing to read on screen —
     * and that is the point. A screen reader still hears "Loading activity",
     * which is what the assertion checks.
     */
    expect(screen.getByLabelText('Loading activity')).toBeTruthy();
  });

  it('distinguishes "nothing has happened" from "nothing matches"', async () => {
    /*
     * Section 83. Two empty states, because they mean different things and a
     * person needs to know which one they are looking at — one is a new company,
     * the other is a filter they can clear.
     */
    signedIn(MANAGER_PERMISSIONS);
    serveList([serverPage([])]);

    await renderWithProviders(<AuditScreen />);

    expect(await screen.findByText('No activity yet')).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('7 days'));

    await waitFor(() => {
      expect(screen.getByText('No activity matches these filters')).toBeTruthy();
    });
  });

  it('offers a retry when the feed fails to load', async () => {
    signedIn(MANAGER_PERMISSIONS);
    mockGet.mockRejectedValue(new ApiError('Server unavailable', { code: 'SERVICE_UNAVAILABLE', status: 503 }));

    await renderWithProviders(<AuditScreen />);

    // The user-facing message, never the raw backend error. Section 85.
    expect(await screen.findByText('Try again')).toBeTruthy();
  });

  it('asks for the next page when the list is scrolled to the end', async () => {
    signedIn(MANAGER_PERMISSIONS);
    serveList([
      serverPage([serverRecord()], { hasMore: true, total: 2, totalPages: 2 }),
      serverPage([serverRecord({ id: 'audit-2', summary: 'Second page event' })], {
        page: 2,
        total: 2,
        totalPages: 2,
      }),
    ]);

    await renderWithProviders(<AuditScreen />);
    await screen.findByText('Sale fulfilled');

    // `onEndReached` is a prop no accessible query can reach, so the list
    // carries the one testID in the screen. Firing it exercises the paging path
    // a scroll would trigger.
    await fireEvent(screen.getByTestId('audit-feed'), 'endReached');

    await waitFor(() => {
      expect(screen.getByText('Second page event')).toBeTruthy();
    });
    expect(requested.some((path) => path.includes('page=2'))).toBe(true);
  });
});

/* ========================================================================== */
/* Filters                                                                    */
/* ========================================================================== */

describe('narrowing the feed', () => {
  it('sends a date bound when a range is chosen', async () => {
    signedIn(MANAGER_PERMISSIONS);
    serveList([serverPage([serverRecord()])]);

    await renderWithProviders(<AuditScreen />);
    await screen.findByText('Sale fulfilled');

    await fireEvent.press(screen.getByLabelText('Today'));

    await waitFor(() => {
      expect(requested.some((path) => path.includes('from='))).toBe(true);
    });
  });

  it('sends a target type when one is picked', async () => {
    signedIn(MANAGER_PERMISSIONS);
    serveList([serverPage([serverRecord()])]);

    await renderWithProviders(<AuditScreen />);
    await screen.findByText('Sale fulfilled');

    await fireEvent.press(screen.getByLabelText('More filters'));
    await fireEvent.press(await screen.findByLabelText('Sale'));

    await waitFor(() => {
      expect(requested.some((path) => path.includes('targetType=SALE'))).toBe(true);
    });
  });

  it('sends a specific action when one is picked', async () => {
    signedIn(MANAGER_PERMISSIONS);
    serveList([serverPage([serverRecord()])]);

    await renderWithProviders(<AuditScreen />);
    await screen.findByText('Sale fulfilled');

    await fireEvent.press(screen.getByLabelText('More filters'));
    await fireEvent.press(await screen.findByLabelText('Stock adjusted'));

    await waitFor(() => {
      expect(requested.some((path) => path.includes('action=INVENTORY_ADJUSTMENT'))).toBe(true);
    });
  });

  it('clears a filter when its chip is tapped again', async () => {
    signedIn(MANAGER_PERMISSIONS);
    serveList([serverPage([serverRecord()])]);

    await renderWithProviders(<AuditScreen />);
    await screen.findByText('Sale fulfilled');

    await fireEvent.press(screen.getByLabelText('More filters'));
    await fireEvent.press(await screen.findByLabelText('Sale'));
    await waitFor(() => {
      expect(requested.some((path) => path.includes('targetType=SALE'))).toBe(true);
    });

    requested = [];
    await fireEvent.press(screen.getByLabelText('Sale'));

    await waitFor(() => {
      expect(requested.length).toBeGreaterThan(0);
    });
    expect(requested.every((path) => !path.includes('targetType='))).toBe(true);
  });

  it('searches the summary', async () => {
    signedIn(MANAGER_PERMISSIONS);
    serveList([serverPage([serverRecord()])]);

    await renderWithProviders(<AuditScreen />);
    await screen.findByText('Sale fulfilled');

    await fireEvent.changeText(screen.getByPlaceholderText('Search what happened'), 'SO-2026');

    await waitFor(
      () => {
        expect(requested.some((path) => path.includes('search=SO-2026'))).toBe(true);
      },
      { timeout: 3_000 },
    );
  });

  it('counts applied filters without counting the search box', async () => {
    signedIn(MANAGER_PERMISSIONS);
    serveList([serverPage([serverRecord()])]);

    await renderWithProviders(<AuditScreen />);
    await screen.findByText('Sale fulfilled');

    await fireEvent.press(screen.getByLabelText('Today'));

    await waitFor(() => {
      expect(screen.getByLabelText('More filters, 1 applied')).toBeTruthy();
    });
  });
});

/* ========================================================================== */
/* Detail                                                                     */
/* ========================================================================== */

describe('one event in full', () => {
  it('shows what happened, who did it and when', async () => {
    signedIn(MANAGER_PERMISSIONS);
    mockParams = { id: 'audit-1' };
    mockGet.mockResolvedValue(serverRecord());

    await renderWithProviders(<AuditDetailScreen />);

    expect(await screen.findByText('Sale fulfilled')).toBeTruthy();
    expect(screen.getByText('Fulfilled sale SO-2026-000143 at SHOP')).toBeTruthy();
    expect(screen.getByLabelText('Performed by: Priya')).toBeTruthy();
    expect(screen.getByLabelText('Role at the time: MANAGER')).toBeTruthy();
  });

  it('shows the request id, which is what correlates with the API logs', async () => {
    signedIn(MANAGER_PERMISSIONS);
    mockParams = { id: 'audit-1' };
    mockGet.mockResolvedValue(serverRecord());

    await renderWithProviders(<AuditDetailScreen />);
    await screen.findByText('Sale fulfilled');

    expect(screen.getByLabelText('Request id: a1b2c3d4e5f60718')).toBeTruthy();
  });

  it('labels the metadata it knows and hides what it does not', async () => {
    /*
     * Section 45: only display metadata that was intentionally stored, and do
     * not render arbitrary object trees. A key the app has no label for is
     * invisible — including one a later phase adds without anybody deciding how
     * it should read.
     */
    signedIn(MANAGER_PERMISSIONS);
    mockParams = { id: 'audit-1' };
    mockGet.mockResolvedValue(
      serverRecord({
        action: 'INVENTORY_ADJUSTMENT',
        summary: 'Adjusted AIR-1024 at SHOP from 15 to 13',
        targetType: 'INVENTORY',
        metadata: {
          delta: -2,
          quantityBefore: 15,
          quantityAfter: 13,
          location: 'SHOP',
          somethingUnlabelled: 'should not be rendered',
        },
      }),
    );

    await renderWithProviders(<AuditDetailScreen />);
    await screen.findByText('Stock adjusted');

    expect(screen.getByLabelText('Change: -2')).toBeTruthy();
    expect(screen.getByLabelText('Before: 15')).toBeTruthy();
    expect(screen.getByLabelText('After: 13')).toBeTruthy();
    expect(screen.queryByText('should not be rendered')).toBeNull();
  });

  it('says out loud that the record cannot be changed', async () => {
    signedIn(MANAGER_PERMISSIONS);
    mockParams = { id: 'audit-1' };
    mockGet.mockResolvedValue(serverRecord());

    await renderWithProviders(<AuditDetailScreen />);
    await screen.findByText('Sale fulfilled');

    expect(screen.getByText(/cannot be edited or removed/)).toBeTruthy();
  });

  it('offers no way to edit or delete', async () => {
    signedIn(MANAGER_PERMISSIONS);
    mockParams = { id: 'audit-1' };
    mockGet.mockResolvedValue(serverRecord());

    await renderWithProviders(<AuditDetailScreen />);
    await screen.findByText('Sale fulfilled');

    for (const label of ['Edit', 'Delete', 'Remove', 'Save']) {
      expect(screen.queryByText(label)).toBeNull();
    }
  });

  it('handles a deep link to another company record gracefully', async () => {
    /*
     * Section 81. The server answers 404 for a record that is not this
     * company's — not 403, which would confirm the id exists — and the client
     * cannot and does not make that decision. All it does is show the refusal
     * without crashing, and offer a way back.
     */
    signedIn(MANAGER_PERMISSIONS);
    mockParams = { id: 'someone-elses-record' };
    mockGet.mockRejectedValue(new ApiError('Audit event not found.', { code: 'NOT_FOUND', status: 404 }));

    await renderWithProviders(<AuditDetailScreen />);

    expect(await screen.findByText('Try again')).toBeTruthy();
    expect(screen.queryByText('Sale fulfilled')).toBeNull();
  });
});

/* ========================================================================== */
/* Permission, company and session                                            */
/* ========================================================================== */

describe('who can reach the screen', () => {
  it('offers the activity log to a manager', async () => {
    signedIn(MANAGER_PERMISSIONS);
    mockGet.mockResolvedValue(serverPage([]));

    await renderWithProviders(<SettingsScreen />);

    expect(await screen.findByText('Activity log')).toBeTruthy();
  });

  it('hides it from staff', async () => {
    /*
     * Hiding is a COURTESY, not the protection: the API refuses `GET
     * /audit-logs` without `audit:read` whatever the app renders, and
     * `audit.e2e.spec.ts` asserts that. Section 80.
     */
    signedIn(STAFF_PERMISSIONS);
    mockGet.mockResolvedValue(serverPage([]));

    await renderWithProviders(<SettingsScreen />);
    await screen.findByText('Settings');

    expect(screen.queryByText('Activity log')).toBeNull();
  });
});

describe('company and session boundaries', () => {
  it('shows no trace of the previous company after a switch', async () => {
    /*
     * Section 51. The query key carries the company id, so a switch reads a
     * different cache entry rather than briefly rendering the previous tenant's
     * activity under the new company's name.
     */
    signedIn(MANAGER_PERMISSIONS, 'company-a');
    mockGet.mockImplementation((path: string) => {
      requested.push(path);
      const companyA = useCompanyStore.getState().activeCompanyId === 'company-a';
      return Promise.resolve(
        serverPage([
          serverRecord({
            id: companyA ? 'alpha-1' : 'beta-1',
            summary: companyA ? 'Alpha only event' : 'Beta only event',
          }),
        ]),
      );
    });

    const { rerender } = await renderWithProviders(<AuditScreen />);
    expect(await screen.findByText('Alpha only event')).toBeTruthy();

    useCompanyStore.setState({ activeCompanyId: 'company-b' });
    rerender(<AuditScreen />);

    expect(await screen.findByText('Beta only event')).toBeTruthy();
    expect(screen.queryByText('Alpha only event')).toBeNull();
  });

  it('asks for nothing at all when no company is selected', async () => {
    // The hook is disabled without a company, so a signed-in user between
    // companies makes no request rather than one the server would refuse.
    signedIn(MANAGER_PERMISSIONS);
    useCompanyStore.setState({ activeCompanyId: null });
    serveList([serverPage([serverRecord()])]);

    await renderWithProviders(<AuditScreen />);

    expect(requested.filter((path) => path.startsWith('/api/v1/audit-logs'))).toHaveLength(0);
  });

  it('keeps audit data out of the persisted cache', async () => {
    /*
     * Section 49. `audit` is absent from the persistence allow-list, so this
     * root never reaches disk. A device left on a counter should not carry a
     * copy of who did what, days after the app was last opened.
     */
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { shouldPersistQuery } = require('@/lib/query') as typeof import('@/lib/query');

    const persisted = shouldPersistQuery(
      {
        queryKey: ['audit', 'company-a', 'list', {}],
        state: { status: 'success', data: { items: [] } },
      } as never,
      'company-a',
    );

    expect(persisted).toBe(false);
  });
});
