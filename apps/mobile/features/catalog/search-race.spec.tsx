/**
 * Search races, cancellation and company isolation (sections 14, 15, 26, 28, 46,
 * 47, 70 and 71).
 *
 * The real products screen, the real debounce, the real query layer — only the
 * HTTP transport is mocked, and it is mocked with DEFERRED promises so a test
 * can decide the order answers come back in. That is the whole point: the bug
 * this file exists to catch only happens when a slow early request settles after
 * a fast later one.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react-native';

import ProductsScreen from '@/app/(app)/(tabs)/products';
import { setNetworkState } from '@/jest.setup';
import { resetNetworkMonitorForTests, startNetworkMonitor } from '@/lib/network';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import { renderWithProviders } from '@/test-utils';

import type { ProductListItem } from './types';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useLocalSearchParams: () => ({}),
}));

jest.mock('@/features/catalog/api', () => ({
  fetchProducts: jest.fn(),
  fetchCategories: jest.fn(),
  fetchBrands: jest.fn(),
  fetchProduct: jest.fn(),
  createProduct: jest.fn(),
  updateProduct: jest.fn(),
  setProductStatus: jest.fn(),
  createCategory: jest.fn(),
  updateCategory: jest.fn(),
  setCategoryStatus: jest.fn(),
  createBrand: jest.fn(),
  updateBrand: jest.fn(),
  setBrandStatus: jest.fn(),
  addProductVariant: jest.fn(),
  updateProductVariant: jest.fn(),
  deactivateProductVariant: jest.fn(),
}));

const api = jest.requireMock('@/features/catalog/api') as { fetchProducts: jest.Mock };

/** The debounce the search box uses, plus a little. */
const AFTER_DEBOUNCE_MS = 400;

function listItem(id: string, name: string): ProductListItem {
  return {
    id,
    articleNo: id.toUpperCase(),
    articleName: name,
    brand: { id: 'brand-1', name: 'Nike', isActive: true },
    category: { id: 'cat-1', name: 'Shoes', isActive: true },
    baseSellingPricePaise: 499900,
    unit: 'PAIR',
    primaryImage: null,
    variantCount: 1,
    isActive: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function page(items: ProductListItem[]) {
  return { items, meta: { page: 1, limit: 20, total: items.length, totalPages: 1, hasMore: false } };
}

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function signedIn(companyId = 'company-a'): void {
  useAuthStore.setState({
    status: 'authenticated',
    verified: true,
    user: { id: 'u1', name: 'A', email: 'a@b.c', globalRole: 'MEMBER', isActive: true },
  });
  useCompanyStore.setState({
    companies: [],
    activeCompanyId: companyId,
    permissions: new Set(['product:read']),
  });
}

/** Real time, because the debounce is a real timer and so is the RN scheduler. */
function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

beforeEach(() => {
  api.fetchProducts.mockReset();
});

afterEach(() => {
  resetNetworkMonitorForTests();
});

/* -------------------------------------------------------------------------- */
/* Races                                                                      */
/* -------------------------------------------------------------------------- */

describe('a slow early search must not overwrite a fast later one', () => {
  it('keeps the newest results when the older request settles last', async () => {
    signedIn();

    const first = deferred<ReturnType<typeof page>>();
    const second = deferred<ReturnType<typeof page>>();

    api.fetchProducts
      // The initial, unfiltered load.
      .mockResolvedValueOnce(page([listItem('p0', 'Everything')]))
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    await renderWithProviders(<ProductsScreen />);
    await screen.findByText('Everything');

    const field = screen.getByPlaceholderText('Search name, article, SKU or barcode');

    await fireEvent.changeText(field, 'nik');
    await wait(AFTER_DEBOUNCE_MS);

    await fireEvent.changeText(field, 'nike');
    await wait(AFTER_DEBOUNCE_MS);

    await waitFor(() => {
      expect(api.fetchProducts).toHaveBeenCalledTimes(3);
    });

    // B answers first, and the screen shows B.
    second.resolve(page([listItem('p2', 'Nike Air Max')]));
    await screen.findByText('Nike Air Max');

    // Now A finally answers. It belongs to a query key nothing is watching any
    // more, so it must not reach the screen.
    first.resolve(page([listItem('p1', 'Nikon Camera')]));
    await wait(50);

    expect(screen.queryByText('Nikon Camera')).toBeNull();
    expect(screen.getByText('Nike Air Max')).toBeTruthy();
  });

  it('sends the settled term, not every keystroke', async () => {
    // The debounce is the first line of defence: without it a seven-letter
    // search is seven requests and seven chances to race.
    signedIn();
    api.fetchProducts.mockResolvedValue(page([]));

    await renderWithProviders(<ProductsScreen />);
    await waitFor(() => {
      expect(api.fetchProducts).toHaveBeenCalledTimes(1);
    });

    const field = screen.getByPlaceholderText('Search name, article, SKU or barcode');
    await fireEvent.changeText(field, 'n');
    await fireEvent.changeText(field, 'ni');
    await fireEvent.changeText(field, 'nik');
    await fireEvent.changeText(field, 'nike');
    await wait(AFTER_DEBOUNCE_MS);

    await waitFor(() => {
      expect(api.fetchProducts).toHaveBeenCalledTimes(2);
    });
    expect(api.fetchProducts).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: 'nike' }),
      expect.anything(),
    );
  });

  it('hands every request an abort signal', async () => {
    // Cancellation is what stops a superseded request costing bandwidth as well
    // as being ignored.
    signedIn();
    api.fetchProducts.mockResolvedValue(page([]));

    await renderWithProviders(<ProductsScreen />);
    await waitFor(() => {
      expect(api.fetchProducts).toHaveBeenCalled();
    });

    const options = api.fetchProducts.mock.calls[0]?.[1] as { signal?: AbortSignal };
    expect(options.signal).toBeInstanceOf(AbortSignal);
  });
});

/* -------------------------------------------------------------------------- */
/* Company isolation                                                          */
/* -------------------------------------------------------------------------- */

describe('company isolation', () => {
  it('never renders one company rows under another company name', async () => {
    // The query key carries the company, so switching reads a DIFFERENT cache
    // entry rather than briefly showing the previous tenant's catalog.
    signedIn('company-a');
    api.fetchProducts.mockResolvedValueOnce(page([listItem('p1', 'Alpha Trainers')]));

    await renderWithProviders(<ProductsScreen />);
    await screen.findByText('Alpha Trainers');

    const pending = deferred<ReturnType<typeof page>>();
    api.fetchProducts.mockReturnValueOnce(pending.promise);

    await waitFor(() => {
      useCompanyStore.setState({ activeCompanyId: 'company-b' });
    });

    // Company B's list has not arrived yet, and company A's rows are gone.
    await waitFor(() => {
      expect(screen.queryByText('Alpha Trainers')).toBeNull();
    });

    pending.resolve(page([listItem('p9', 'Beta Boots')]));
    await screen.findByText('Beta Boots');
  });

  it('does not apply a company A answer that lands after the switch', async () => {
    signedIn('company-a');

    const slowA = deferred<ReturnType<typeof page>>();
    api.fetchProducts.mockReturnValueOnce(slowA.promise);

    await renderWithProviders(<ProductsScreen />);
    await waitFor(() => {
      expect(api.fetchProducts).toHaveBeenCalledTimes(1);
    });

    api.fetchProducts.mockResolvedValueOnce(page([listItem('p9', 'Beta Boots')]));
    await waitFor(() => {
      useCompanyStore.setState({ activeCompanyId: 'company-b' });
    });
    await screen.findByText('Beta Boots');

    // A's request finally returns. Its answer belongs to a key the screen is no
    // longer watching.
    slowA.resolve(page([listItem('p1', 'Alpha Trainers')]));
    await wait(50);

    expect(screen.queryByText('Alpha Trainers')).toBeNull();
    expect(screen.getByText('Beta Boots')).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* Offline reads                                                              */
/* -------------------------------------------------------------------------- */

describe('offline reads', () => {
  /**
   * The monitor is started explicitly here.
   *
   * In the app it is owned by `NetworkStatusProvider` at the root; a screen
   * rendered on its own has no root, so the test plays that part. Everything
   * else — the derivation, the hook, the notices — is the shipped code.
   */
  let stopMonitor: (() => void) | null = null;

  beforeEach(async () => {
    stopMonitor = startNetworkMonitor();
    await Promise.resolve();
  });

  afterEach(() => {
    stopMonitor?.();
    stopMonitor = null;
  });

  it('keeps the rows it already has and says they are saved', async () => {
    signedIn();
    api.fetchProducts.mockResolvedValue(page([listItem('p1', 'Nike Air Max')]));

    await renderWithProviders(<ProductsScreen />);
    await screen.findByText('Nike Air Max');

    await waitFor(() => {
      setNetworkState({ isConnected: false, isInternetReachable: false });
    });

    // The rows stay. They are the best answer available, and they are labelled
    // as saved rather than presented as live.
    expect(await screen.findByText(/^Offline · /)).toBeTruthy();
    expect(screen.getByText('Nike Air Max')).toBeTruthy();
  });

  it('says "you are offline" rather than "no products" when nothing is cached', async () => {
    // The distinction that stops somebody concluding the catalog is empty and
    // creating duplicates of everything in it.
    signedIn();
    const never = deferred<ReturnType<typeof page>>();
    api.fetchProducts.mockReturnValue(never.promise);

    await renderWithProviders(<ProductsScreen />);
    await waitFor(() => {
      setNetworkState({ isConnected: false, isInternetReachable: false });
    });

    expect(await screen.findByText("You're offline")).toBeTruthy();
    expect(screen.queryByText('No products yet')).toBeNull();

    never.resolve(page([]));
  });
});
