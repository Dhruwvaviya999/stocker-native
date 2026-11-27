/**
 * The scanner, driven through the fake camera.
 *
 * The real screen, the real reducer, the real scan gate, the real permission
 * hook and the real design system all run; only the two transports are mocked —
 * the barcode lookup and the inventory positions the result panel reads. So a
 * pass here says the flow a person walks at a shelf actually works, rather than
 * saying that a mock returned what it was told to.
 *
 * The camera is `camera-mock.tsx`, installed by `jest.setup.ts`. It records its
 * mounts and its props and hands the test a way to say "a barcode just came
 * into frame" — which is the only reason any of this is testable.
 *
 * TWO THINGS ARE ASSERTED THAT LOOK LIKE INTERNALS AND ARE NOT:
 *
 *   `getMockCamera().active`  the camera is released by UNMOUNTING it, because
 *                             `CameraView`'s `active` prop is iOS-only. A test
 *                             that only checked a prop would pass on a build
 *                             that held the hardware for a screen nobody is
 *                             looking at.
 *   `getMockCamera().emit`    `null` means the preview was never handed an
 *                             `onBarcodeScanned` at all. That is stronger than
 *                             counting requests: it proves a busy scanner is
 *                             not merely discarding frames.
 */

import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { AppState, Linking, type AppStateStatus } from 'react-native';

import ScanScreen from '@/app/(app)/scan';
import { BARCODE_MESSAGE } from '@/features/catalog';
import { getMockCamera, scanBarcode } from '@/jest.setup';
import { ApiError } from '@/lib/api';
import { useAuthStore } from '@/store/auth-store';
import { useCompanyStore } from '@/store/company-store';
import {
  createTestQueryClient,
  renderWithProviders,
  type RenderWithProvidersResult,
} from '@/test-utils';

import { PRODUCT_BARCODE_FORMATS, type BarcodeLookup } from './types';

/* -------------------------------------------------------------------------- */
/* Doubles                                                                    */
/* -------------------------------------------------------------------------- */

const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockBack = jest.fn();
let mockParams: Record<string, string> = {};

/**
 * `useFocusEffect` is modelled as a mount/unmount effect.
 *
 * That is the half of focus a single-screen test can reproduce — the callback
 * runs when the screen appears and its cleanup when it goes away — and it is
 * the half the camera's lifecycle hangs off. Blurring while Expo Router keeps
 * the screen mounted underneath another is not reachable from here.
 */
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: mockBack, canGoBack: () => true }),
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (cb: () => undefined | (() => void)) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const React = require('react') as typeof import('react');
    React.useEffect(cb, [cb]);
  },
}));

jest.mock('@/features/scanner/api', () => ({ fetchVariantByBarcode: jest.fn() }));

/**
 * The result panel reads live stock through `useVariantPositions`, so the
 * inventory transport is mocked too. Every export is listed: a partial factory
 * would leave the rest of the module undefined for anything else reaching for
 * it.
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

const scannerApi = jest.requireMock('@/features/scanner/api') as {
  fetchVariantByBarcode: jest.Mock;
};

const inventoryApi = jest.requireMock('@/features/inventory/api') as {
  fetchVariantPositions: jest.Mock;
};

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const BARCODE = '8901234567890';
/** A second, unrelated label. Not subject to the same-code quiet window. */
const OTHER_BARCODE = '8901234567891';

interface LookupOverrides {
  variant?: Partial<BarcodeLookup['variant']>;
  product?: Partial<BarcodeLookup['product']>;
}

function lookupFor(overrides: LookupOverrides = {}): BarcodeLookup {
  return {
    variant: {
      id: 'var-1',
      sku: 'AIR-1024-9-BLK',
      sizeType: 'BIG',
      barcode: BARCODE,
      size: '9',
      color: 'Black',
      effectiveSellingPricePaise: 450_000,
      effectivePurchasePricePaise: 300_000,
      isActive: true,
      ...overrides.variant,
    },
    product: {
      id: 'prod-1',
      articleNo: 'AIR-1024',
      articleName: 'Nike Air Max',
      unit: 'PIECE',
      primaryImage: null,
      isActive: true,
      ...overrides.product,
    },
  };
}

const LOOKUP = lookupFor();

/** `describeScan` — the one label a resolved scan is named by. */
const SCANNED_LABEL = 'Nike Air Max · 9 · Black · BIG';

const READ_ONLY = ['product:read'];
const STOCK_IN_ONLY = ['product:read', 'inventory:read', 'inventory:stock_in'];
const STAFF = ['product:read', 'inventory:read', 'inventory:stock_in', 'inventory:stock_out'];

function signedIn(permissions: readonly string[]): void {
  useAuthStore.setState({
    status: 'authenticated',
    user: { id: 'u1', name: 'A', email: 'a@b.c', globalRole: 'MEMBER', isActive: true },
  });
  useCompanyStore.setState({
    companies: [],
    activeCompanyId: 'company-a',
    permissions: new Set(permissions),
  });
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * One detection, inside `act`.
 *
 * The return value is the assertion in more than one test: `false` means the
 * preview holds no handler at all, which is how a paused scanner is
 * distinguished from one quietly throwing frames away.
 */
async function detect(data: string): Promise<boolean> {
  let accepted = false;
  await act(async () => {
    accepted = scanBarcode(data);
  });
  return accepted;
}

/**
 * A detection the scan gate should judge as a NEW scan rather than as the label
 * still sitting in frame.
 *
 * The gate measures a 400 ms global cooldown and a 1200 ms per-code quiet
 * window against `Date.now()`, and a whole scan/resolve/resume cycle runs here
 * in a few milliseconds. The clock is moved forward for the synchronous
 * detection ONLY — restored before anything else can observe it — so the second
 * scan is judged the way one a few seconds later would be on a device.
 */
async function detectSecondsLater(data: string, secondsLater = 5): Promise<boolean> {
  let accepted = false;
  await act(async () => {
    const realNow = Date.now.bind(Date);
    const clock = jest
      .spyOn(Date, 'now')
      .mockImplementation(() => realNow() + secondsLater * 1_000);
    try {
      accepted = scanBarcode(data);
    } finally {
      clock.mockRestore();
    }
  });
  return accepted;
}

/** The camera's `barcodeScannerSettings`, as the preview actually received them. */
function cameraFormats(): string[] | undefined {
  const settings = getMockCamera().lastProps?.barcodeScannerSettings as
    | { barcodeTypes: string[] }
    | undefined;
  return settings?.barcodeTypes;
}

/**
 * The scanner's own `AppState` subscription.
 *
 * React Native's Jest setup replaces `AppState` with a bare stub — no emitter,
 * and `currentState` is a mock function rather than a status string — so there
 * is nothing to emit through. The handler the app registered is reachable
 * through the stub's call list, and that IS the real subscription: invoking it
 * is what the native module would do.
 */
function appStateListener(): (status: AppStateStatus) => void {
  const addEventListener = AppState.addEventListener as unknown as jest.Mock;
  const calls = addEventListener.mock.calls as [string, (status: AppStateStatus) => void][];
  const latest = calls[calls.length - 1];
  if (latest === undefined) {
    throw new Error('The scanner never subscribed to AppState.');
  }
  return latest[1];
}

/**
 * One query client per test, emptied afterwards.
 *
 * `useBarcodeLookup` asks `fetchQuery` for a 60 second `gcTime` — short for a
 * counter doing thousands of scans an hour, and long enough that the collection
 * timer keeps the Jest worker alive for a minute after the last assertion.
 * Clearing the cache drops the timer with it.
 */
let queryClient: QueryClient = createTestQueryClient();

async function renderScanner(): Promise<RenderWithProvidersResult> {
  return renderWithProviders(<ScanScreen />, { queryClient });
}

/** Fills the open manual sheet and submits it. */
async function typeBarcode(value: string): Promise<void> {
  await fireEvent.changeText(await screen.findByLabelText('Barcode'), value);
  await fireEvent.press(screen.getByLabelText('Find product'));
}

beforeEach(() => {
  mockPush.mockClear();
  mockReplace.mockClear();
  mockBack.mockClear();
  mockParams = { context: 'inventory' };
  queryClient = createTestQueryClient();

  useCompanyStore.setState({
    companies: [],
    activeCompanyId: null,
    permissions: new Set<string>(),
  });

  scannerApi.fetchVariantByBarcode.mockReset();
  scannerApi.fetchVariantByBarcode.mockResolvedValue(LOOKUP);
  inventoryApi.fetchVariantPositions.mockReset();
  inventoryApi.fetchVariantPositions.mockResolvedValue([]);

  // `Linking` is a native module. React Native's Jest setup leaves
  // `openSettings` a `jest.fn()` returning undefined, and the app calls
  // `.catch()` on what it returns.
  (Linking.openSettings as unknown as jest.Mock).mockResolvedValue(undefined);
});

afterEach(() => {
  queryClient.clear();
  jest.restoreAllMocks();
});

/* -------------------------------------------------------------------------- */
/* The viewfinder                                                             */
/* -------------------------------------------------------------------------- */

describe('ScanScreen — the viewfinder', () => {
  it('opens exactly one camera and says it is ready', async () => {
    signedIn(STAFF);

    await renderScanner();

    expect(await screen.findByText('Ready to scan')).toBeTruthy();
    expect(getMockCamera().active).toBe(1);
    expect(getMockCamera().mounts).toBe(1);
  });

  it('configures the seven retail symbologies and deliberately not QR', async () => {
    signedIn(STAFF);

    await renderScanner();
    await screen.findByText('Ready to scan');

    // QR, Aztec, PDF417 and DataMatrix carry arbitrary payloads. A product
    // scanner that read them would be a scanner that can be handed a URL.
    expect(cameraFormats()).toEqual([...PRODUCT_BARCODE_FORMATS]);
    expect(cameraFormats()).not.toContain('qr');
  });

  it('shows the product, its SKU and the barcode that was read', async () => {
    signedIn(STAFF);

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);

    expect(await screen.findByText(SCANNED_LABEL)).toBeTruthy();
    // The SKU is what this business calls the item; the barcode is what the
    // manufacturer printed. Both, or nobody can tell whether the scanner found
    // the right row.
    expect(screen.getByText('AIR-1024 · AIR-1024-9-BLK')).toBeTruthy();
    expect(screen.getByText(`Barcode ${BARCODE}`)).toBeTruthy();
  });

  it('sends the code exactly as printed, with only the decoder noise stripped', async () => {
    signedIn(STAFF);

    await renderScanner();
    await screen.findByText('Ready to scan');

    // A keyboard-wedge style decoder appends the "enter" it would have typed,
    // and some emit a zero-width space. Those are transport, not digits — and
    // nothing else may be touched, so the leading zero has to survive.
    await detect(`​0${BARCODE}\r\n`);

    await waitFor(() => {
      expect(scannerApi.fetchVariantByBarcode).toHaveBeenCalledWith(`0${BARCODE}`, expect.anything());
    });
    expect(scannerApi.fetchVariantByBarcode).toHaveBeenCalledTimes(1);
  });
});

/* -------------------------------------------------------------------------- */
/* Duplicate protection                                                       */
/* -------------------------------------------------------------------------- */

describe('ScanScreen — one scan per intention', () => {
  it('turns a burst of twenty-five detections of one label into one request', async () => {
    signedIn(STAFF);

    await renderScanner();
    await screen.findByText('Ready to scan');

    // A camera reports a visible code roughly once per frame. Resolving each
    // one would be a request storm from a phone nobody moved.
    await act(async () => {
      for (let i = 0; i < 25; i += 1) scanBarcode(BARCODE);
    });

    expect(await screen.findByText(SCANNED_LABEL)).toBeTruthy();
    expect(scannerApi.fetchVariantByBarcode).toHaveBeenCalledTimes(1);
    expect(scannerApi.fetchVariantByBarcode).toHaveBeenCalledWith(BARCODE, expect.anything());
  });

  it('hands the preview no detection handler at all while it is resolving', async () => {
    signedIn(STAFF);
    const releases: ((value: BarcodeLookup) => void)[] = [];
    scannerApi.fetchVariantByBarcode.mockImplementation(
      () =>
        new Promise<BarcodeLookup>((resolve) => {
          releases.push(resolve);
        }),
    );

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);
    expect(await screen.findByText(`Looking up ${BARCODE}`)).toBeTruthy();

    // Stronger than counting requests: there is nothing for a detection to
    // reach, so `CameraView` stops decoding entirely.
    expect(getMockCamera().emit).toBeNull();
    expect(scanBarcode(BARCODE)).toBe(false);
    expect(scannerApi.fetchVariantByBarcode).toHaveBeenCalledTimes(1);

    const release = releases[0];
    if (release === undefined) throw new Error('The lookup was never started.');
    await act(async () => {
      release(LOOKUP);
    });

    expect(await screen.findByText(SCANNED_LABEL)).toBeTruthy();
  });

  it('re-arms the camera when the next item is scanned', async () => {
    signedIn(STAFF);

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);
    await screen.findByText(SCANNED_LABEL);

    await fireEvent.press(screen.getByLabelText('Scan another'));

    expect(await screen.findByText('Ready to scan')).toBeTruthy();
    expect(screen.queryByText(SCANNED_LABEL)).toBeNull();
    expect(getMockCamera().emit).not.toBeNull();

    // And the re-armed viewfinder actually accepts the next label.
    expect(await detectSecondsLater(OTHER_BARCODE)).toBe(true);
    await waitFor(() => {
      expect(scannerApi.fetchVariantByBarcode).toHaveBeenCalledTimes(2);
    });
    expect(scannerApi.fetchVariantByBarcode).toHaveBeenLastCalledWith(OTHER_BARCODE, expect.anything());
  });
});

/* -------------------------------------------------------------------------- */
/* Everything that can go wrong                                               */
/* -------------------------------------------------------------------------- */

describe('ScanScreen — when a scan cannot be used', () => {
  it('shows the digits back and offers two ways on when the barcode is unknown', async () => {
    signedIn(STAFF);
    scannerApi.fetchVariantByBarcode.mockRejectedValue(
      new ApiError('no such barcode', { code: 'NOT_FOUND', status: 404 }),
    );

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);

    expect(await screen.findByText('Barcode not found')).toBeTruthy();
    // Half the time the answer is that the camera caught the wrong label,
    // which is only visible if the digits are on screen.
    expect(screen.getByText(BARCODE)).toBeTruthy();
    expect(screen.getByLabelText('Scan again')).toBeTruthy();
    expect(screen.getByLabelText('Enter manually')).toBeTruthy();
  });

  it('refuses a code the catalog could not hold without asking the server', async () => {
    signedIn(STAFF);

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect('AB12');

    expect(await screen.findByText('That is not a product barcode')).toBeTruthy();
    expect(screen.getByText('AB12')).toBeTruthy();
    // A code the shared pattern rejects cannot be in the database, so the
    // request would be a guaranteed 400 that cost somebody a second of
    // standing still.
    expect(scannerApi.fetchVariantByBarcode).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Scan again')).toBeTruthy();
    expect(screen.getByLabelText('Enter manually')).toBeTruthy();
  });

  it('says the code WAS read when the lookup cannot reach the server', async () => {
    signedIn(STAFF);
    scannerApi.fetchVariantByBarcode.mockRejectedValue(
      new ApiError('Unable to reach the server.', { code: 'NETWORK_ERROR' }),
    );

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);

    // Titled for the CAUSE the user can act on. A network failure is an
    // ordinary condition in a stockroom, not a broken scanner, and it is
    // presented in the warning tone rather than the destructive one.
    expect(await screen.findByText('No connection')).toBeTruthy();
    // The difference between "clean the label" and "check the signal".
    expect(
      screen.getByText(
        'No connection. The barcode was read, but the product could not be loaded.',
      ),
    ).toBeTruthy();
    expect(screen.getByText(BARCODE)).toBeTruthy();

    // NOT identified. Nothing is navigated to and no product is claimed.
    expect(screen.queryByText(SCANNED_LABEL)).toBeNull();
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('offers a retry that returns to the viewfinder after a server error', async () => {
    signedIn(STAFF);
    scannerApi.fetchVariantByBarcode.mockRejectedValue(
      new ApiError('boom', { code: 'INTERNAL_SERVER_ERROR', status: 500 }),
    );

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);

    expect(await screen.findByText('Could not load the product')).toBeTruthy();
    expect(
      screen.getByText('Something went wrong on our end. Please try again shortly.'),
    ).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Try again'));

    expect(await screen.findByText('Ready to scan')).toBeTruthy();
    expect(getMockCamera().emit).not.toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Permission                                                                 */
/* -------------------------------------------------------------------------- */

describe('ScanScreen — camera permission', () => {
  it('explains itself before prompting, and prompts only when asked to', async () => {
    signedIn(STAFF);
    getMockCamera().granted = false;

    await renderScanner();

    expect(await screen.findByText('Use the camera to scan')).toBeTruthy();
    // A system dialog out of nowhere is the commonest reason a camera
    // permission is refused, and on Android a refusal is close to permanent.
    expect(getMockCamera().requests).toBe(0);
    expect(getMockCamera().active).toBe(0);
    expect(screen.getByLabelText('Enter barcode instead')).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Allow camera access'));

    expect(getMockCamera().requests).toBe(1);
  });

  it('sends a blocked camera to Settings instead of a button that does nothing', async () => {
    signedIn(STAFF);
    getMockCamera().granted = false;
    getMockCamera().canAskAgain = false;

    await renderScanner();

    expect(await screen.findByText('Camera access is off')).toBeTruthy();
    expect(screen.queryByLabelText('Allow camera access')).toBeNull();
    // Manual entry works right now; Settings is the only thing that fixes the
    // camera. Both are offered.
    expect(screen.getByLabelText('Enter barcode instead')).toBeTruthy();

    await fireEvent.press(screen.getByLabelText('Open Settings'));

    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
    // Re-prompting when the OS has stopped showing its dialog would resolve
    // instantly with the same refusal and read as a broken app.
    expect(getMockCamera().requests).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* Manual entry                                                               */
/* -------------------------------------------------------------------------- */

describe('ScanScreen — typing the barcode', () => {
  it('resolves a typed barcode through the same lookup as a scan', async () => {
    signedIn(STAFF);

    await renderScanner();
    await screen.findByText('Ready to scan');

    await fireEvent.press(screen.getByLabelText('Enter barcode manually'));
    await typeBarcode(BARCODE);

    expect(await screen.findByText(SCANNED_LABEL)).toBeTruthy();
    expect(scannerApi.fetchVariantByBarcode).toHaveBeenCalledTimes(1);
    expect(scannerApi.fetchVariantByBarcode).toHaveBeenCalledWith(BARCODE, expect.anything());
  });

  it('rejects a typed code with the same message the catalog uses', async () => {
    signedIn(STAFF);

    await renderScanner();
    await screen.findByText('Ready to scan');

    await fireEvent.press(screen.getByLabelText('Enter barcode manually'));
    await typeBarcode('AB12');

    expect(await screen.findByText(BARCODE_MESSAGE)).toBeTruthy();
    expect(scannerApi.fetchVariantByBarcode).not.toHaveBeenCalled();
  });

  it('still asks the server when the camera has been refused', async () => {
    signedIn(STAFF);
    getMockCamera().granted = false;

    await renderScanner();
    await screen.findByText('Use the camera to scan');

    await fireEvent.press(screen.getByLabelText('Enter barcode instead'));
    await typeBarcode(BARCODE);

    await waitFor(() => {
      expect(scannerApi.fetchVariantByBarcode).toHaveBeenCalledWith(BARCODE, expect.anything());
    });
  });

  /**
   * The fallback actually completing, which is the point of having one.
   *
   * This was a REAL BUG, found by this suite and fixed rather than accommodated:
   * `submitManual` used to resolve through the same `DETECTED` event a camera
   * frame does, and the reducer honours `DETECTED` only while `scanning`. From
   * `permission_denied` the state never reached `resolving`, so the answer that
   * arrived moments later was dropped by the late-answer guard. The request was
   * spent and the person kept looking at the permission notice — in exactly the
   * state where typing the digits was meant to be the way through, and the only
   * route in for somebody using a screen reader.
   *
   * The fix gave typed codes their own events, `MANUAL_SUBMITTED` and
   * `MANUAL_INVALID`, accepted from any state but `resolving`.
   */
  it('shows what a typed barcode resolved to when the camera is refused', async () => {
    signedIn(STAFF);
    getMockCamera().granted = false;

    await renderScanner();
    await screen.findByText('Use the camera to scan');

    await fireEvent.press(screen.getByLabelText('Enter barcode instead'));
    await typeBarcode(BARCODE);

    expect(await screen.findByText(SCANNED_LABEL)).toBeTruthy();
    // And no camera was mounted to show it — the result stands on its own.
    expect(getMockCamera().active).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* Lifecycle                                                                  */
/* -------------------------------------------------------------------------- */

describe('ScanScreen — the camera lifecycle', () => {
  it('releases the camera when the screen goes away', async () => {
    signedIn(STAFF);

    const view = await renderScanner();
    await screen.findByText('Ready to scan');
    expect(getMockCamera().active).toBe(1);

    await act(async () => {
      view.unmount();
    });

    // Unmounted, not merely deactivated: `CameraView`'s `active` prop is
    // iOS-only, so nothing else lets go of the hardware on Android.
    expect(getMockCamera().active).toBe(0);
  });

  it('does not leave a second camera behind when it is reopened', async () => {
    signedIn(STAFF);

    const first = await renderScanner();
    await screen.findByText('Ready to scan');
    expect(getMockCamera().mounts).toBe(1);

    await act(async () => {
      first.unmount();
    });
    expect(getMockCamera().active).toBe(0);

    await renderScanner();
    await screen.findByText('Ready to scan');

    expect(getMockCamera().active).toBe(1);
    expect(getMockCamera().mounts).toBe(2);
  });

  it('releases the camera when the app is backgrounded and restarts it on return', async () => {
    signedIn(STAFF);

    await renderScanner();
    await screen.findByText('Ready to scan');
    const notify = appStateListener();

    await act(async () => {
      notify('background');
    });

    // A process holding a camera it is showing nobody is what an OS privacy
    // indicator exists to expose.
    expect(getMockCamera().active).toBe(0);

    await act(async () => {
      notify('active');
    });

    expect(await screen.findByText('Ready to scan')).toBeTruthy();
    expect(getMockCamera().active).toBe(1);
    // Remounted rather than assumed to have survived, which on Android it may
    // not have.
    expect(getMockCamera().mounts).toBe(2);
  });

  it('keeps the preview alive behind a result so the next scan needs no restart', async () => {
    signedIn(STAFF);

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);
    await screen.findByText(SCANNED_LABEL);

    // Restarting a camera costs the better part of a second, which is what
    // makes a fast counter feel slow.
    expect(getMockCamera().active).toBe(1);
    expect(getMockCamera().mounts).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/* What a resolved scan offers                                                */
/* -------------------------------------------------------------------------- */

describe('ScanScreen — what a result offers', () => {
  it('resolves an inactive variant and explains why it cannot be moved', async () => {
    signedIn(STAFF);
    scannerApi.fetchVariantByBarcode.mockResolvedValue(lookupFor({ variant: { isActive: false } }));

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);

    // The lookup succeeded, and saying so is useful — "this is the
    // discontinued one" is an answer.
    expect(await screen.findByText(SCANNED_LABEL)).toBeTruthy();
    expect(screen.getByText('Inactive')).toBeTruthy();
    expect(
      screen.getByText(
        'This variant is inactive, so it cannot take new stock movements or be sold.',
      ),
    ).toBeTruthy();
    // A button whose only outcome is a 409 is worse than no button.
    expect(screen.queryByLabelText('Stock in')).toBeNull();
    expect(screen.queryByLabelText('Stock out')).toBeNull();
  });

  it('does the same for an active variant of an inactive product', async () => {
    signedIn(STAFF);
    scannerApi.fetchVariantByBarcode.mockResolvedValue(lookupFor({ product: { isActive: false } }));

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);

    expect(await screen.findByText(SCANNED_LABEL)).toBeTruthy();
    expect(screen.getByText('Inactive')).toBeTruthy();
    expect(
      screen.getByText(
        'This product is inactive, so it cannot take new stock movements or be sold.',
      ),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Stock in')).toBeNull();
    expect(screen.queryByLabelText('Stock out')).toBeNull();
  });

  it('offers no stock movement to somebody who may only read the catalog', async () => {
    signedIn(READ_ONLY);

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);
    await screen.findByText(SCANNED_LABEL);

    // Hidden, not disabled: a greyed button invites a tap and answers with a
    // refusal.
    expect(screen.queryByLabelText('Stock in')).toBeNull();
    expect(screen.queryByLabelText('Stock out')).toBeNull();
    expect(screen.getByLabelText('Open product')).toBeTruthy();
  });

  it('offers stock in without stock out when only that permission is held', async () => {
    signedIn(STOCK_IN_ONLY);

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);
    await screen.findByText(SCANNED_LABEL);

    expect(screen.getByLabelText('Stock in')).toBeTruthy();
    expect(screen.queryByLabelText('Stock out')).toBeNull();
  });

  it('offers both to somebody who holds both', async () => {
    signedIn(STAFF);

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);
    await screen.findByText(SCANNED_LABEL);

    expect(screen.getByLabelText('Stock in')).toBeTruthy();
    expect(screen.getByLabelText('Stock out')).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* Routing                                                                    */
/* -------------------------------------------------------------------------- */

describe('ScanScreen — where a scan leads', () => {
  it('opens the product straight away in the lookup context', async () => {
    mockParams = { context: 'lookup' };
    signedIn(READ_ONLY);

    await renderScanner();
    expect(await screen.findByText('Scan barcode')).toBeTruthy();

    await detect(BARCODE);

    // `replace`, so "back" returns to whatever opened the scanner rather than
    // to a viewfinder pointed at the label still under the lens.
    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith({
        pathname: '/products/[id]',
        params: { id: 'prod-1' },
      });
    });
    expect(mockPush).not.toHaveBeenCalled();

    // NOT ASSERTED: that no result panel appears. On a device `replace`
    // unmounts this screen in the same commit as the result, so nothing paints
    // one. A mocked router leaves the screen mounted, so a panel the test found
    // here would be an artefact of the double rather than something a person
    // could ever see. The navigation is the honest half.
  });

  it('waits for the person to choose in the inventory context', async () => {
    signedIn(STAFF);

    await renderScanner();
    expect(await screen.findByText('Scan stock')).toBeTruthy();

    await detect(BARCODE);
    await screen.findByText(SCANNED_LABEL);

    // A scan must never move stock — or the screen — on its own.
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('sends "Stock in" to the one operation route that already exists', async () => {
    signedIn(STAFF);

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);
    await screen.findByText(SCANNED_LABEL);

    await fireEvent.press(screen.getByLabelText('Stock in'));

    // The exact params, because `/inventory/operation` already owns the
    // idempotency key, the live availability read and all five operation
    // shapes. A scanner-specific stock form would be a second place for every
    // one of those to drift.
    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/operation',
      params: { kind: 'stock-in', variantId: 'var-1' },
    });
  });

  it('sends "Stock out" to the same route with the other kind', async () => {
    signedIn(STAFF);

    await renderScanner();
    await screen.findByText('Ready to scan');

    await detect(BARCODE);
    await screen.findByText(SCANNED_LABEL);

    await fireEvent.press(screen.getByLabelText('Stock out'));

    expect(mockPush).toHaveBeenCalledWith({
      pathname: '/inventory/operation',
      params: { kind: 'stock-out', variantId: 'var-1' },
    });
  });

  it('falls back to lookup when the route parameter is not a scan context', async () => {
    // A hand-typed deep link is untrusted input like any other, and must not
    // produce a screen with an undefined handler.
    mockParams = { context: 'definitely-not-a-context' };
    signedIn(READ_ONLY);

    await renderScanner();

    // The lookup context's own header, rather than a crash or an empty title.
    expect(await screen.findByText('Scan barcode')).toBeTruthy();
    expect(await screen.findByText('Ready to scan')).toBeTruthy();

    await detect(BARCODE);

    await waitFor(() => {
      expect(mockReplace).toHaveBeenCalledWith({
        pathname: '/products/[id]',
        params: { id: 'prod-1' },
      });
    });
  });
});
