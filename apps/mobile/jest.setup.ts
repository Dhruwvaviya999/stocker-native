/**
 * Global test setup.
 *
 * Only true native boundaries are replaced. Everything else — the design
 * system, the axios client, the stores, the Zod schemas — runs for real, so a
 * passing test says something about the shipped code rather than about a mock.
 */

/* eslint-disable @typescript-eslint/no-require-imports */

import { configure as configureTestingLibrary } from '@testing-library/react-native';
// The gesture handler's native module, for the root view the sheet renders in.
import 'react-native-gesture-handler/jestSetup';

/**
 * How long `findBy*` and `waitFor` are allowed to wait.
 *
 * ============ WHY THE DEFAULT IS NOT ENOUGH ============
 * The library's default is one second, which is generous for a query that
 * resolves immediately and marginal for a screen suite sharing a machine with
 * two other Jest workers, a MongoDB replica set and whatever else is running.
 *
 * When it is exceeded the failure names a perfectly correct assertion and
 * points at code with nothing wrong with it — and it lands on a different suite
 * each run. That is the worst kind of failing test, because it teaches people
 * to re-run rather than to read.
 *
 * Five seconds does not hide a real hang: a query that never resolves still
 * fails, five seconds later, with the same message. It only stops a slow
 * machine being reported as a broken app.
 * ======================================================
 */
configureTestingLibrary({ asyncUtilTimeout: 5000 });

/**
 * The reliability singletons are required LAZILY, inside `beforeEach`.
 *
 * Importing them at the top of this file would load `lib/network/monitor` — and
 * everything it imports — before any spec's `jest.mock` factories have been
 * registered, so a spec that mocks the `/health` probe would find the monitor
 * already holding the real one. Requiring them after the spec module has been
 * evaluated puts the mock registry in charge, which is the whole point of it.
 */
function resetReliabilitySingletons(): void {
  const appState = require('@/lib/app-state') as typeof import('@/lib/app-state');
  const monitor = require('@/lib/network/monitor') as typeof import('@/lib/network/monitor');
  monitor.resetNetworkMonitorForTests();
  appState.resetAppStateForTests();
}

/**
 * expo-secure-store is a native keychain module with no JS implementation under
 * Jest. This in-memory stand-in has the same contract, which lets the token
 * storage layer and everything above it be exercised end to end.
 *
 * Declared with `var` and a `mock`-prefixed name: `jest.mock` factories are
 * hoisted above every other statement in the file, and only those two things
 * make a binding reachable from inside one.
 */
// eslint-disable-next-line no-var
var mockSecureStoreValues: Map<string, string>;

import { AccessibilityInfo } from 'react-native';

jest.mock('expo-secure-store', () => {
  mockSecureStoreValues = new Map<string, string>();

  return {
    __store: mockSecureStoreValues,
    setItemAsync: jest.fn(async (key: string, value: string) => {
      mockSecureStoreValues.set(key, value);
    }),
    getItemAsync: jest.fn(async (key: string) => mockSecureStoreValues.get(key) ?? null),
    deleteItemAsync: jest.fn(async (key: string) => {
      mockSecureStoreValues.delete(key);
    }),
  };
});

/** Fixed insets, so `Screen` can lay out without a native safe-area provider. */
jest.mock(
  'react-native-safe-area-context',
  () => require('react-native-safe-area-context/jest/mock').default,
);

/**
 * The bottom sheet's gestures and springs are native. Its own mock renders the
 * sheet's content in place, so a test opens a sheet and reads what is in it;
 * the native modal that hosts it still gates on `visible`.
 *
 * The library's mock makes `close()` a no-op, so a sheet would never report
 * that it has gone and would stay on screen. Here closing reports at once, as
 * the real sheet does when its closing animation ends.
 */
jest.mock('@gorhom/bottom-sheet', () => {
  const mock = require('@gorhom/bottom-sheet/mock');

  class BottomSheet extends mock.default {
    close(): void {
      this.props.onClose?.();
    }

    forceClose(): void {
      this.props.onClose?.();
    }
  }

  return {
    // The mock is CommonJS; without this flag Babel's interop would hand the
    // whole module object to `import BottomSheet from ...`.
    __esModule: true,
    ...mock,
    default: BottomSheet,
  };
});

/*
 * ============ REDUCE MOTION IS ON IN TESTS ============
 * A Jest environment has no motion, so reporting it as available is a fiction
 * with a cost: `Skeleton` starts an `Animated.loop`, the JS driver schedules
 * frames forever while it is mounted, and React Testing Library's `act` never
 * settles — so any `findBy*` that overlaps a loading skeleton times out rather
 * than failing on what it was actually asserting. Four suites hit exactly that
 * the moment the lists grew skeletons.
 *
 * Reporting it as ENABLED is both truthful here and the better default: every
 * screen test then renders the reduced-motion path, which is the one that has
 * to work for the people who turn the setting on. The animated path is covered
 * deliberately in `components/feedback/skeleton.spec.tsx`, which overrides this.
 * ======================================================
 */
jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockResolvedValue(true);

/**
 * The camera.
 *
 * A module reference rather than an inline factory, for the same reason the
 * safe-area mock above is one: `babel-plugin-jest-hoist` lifts a factory above
 * every other statement and rejects identifiers it cannot account for —
 * including identifiers that exist only inside a TypeScript type annotation, so
 * a typed inline factory fails to BUILD. `require` is on its allow-list.
 *
 * @see camera-mock.tsx for what the stand-in does and why it is the seam that
 *      makes the whole scanner testable without a camera.
 */
jest.mock('expo-camera', () => require('./camera-mock'));

/**
 * Connectivity.
 *
 * Same reasoning as the camera: a native module with no JS under Jest, replaced
 * by a stand-in that behaves like the real one — it holds a state, it notifies
 * listeners, and it counts its subscriptions so the leak tests have something
 * to assert on.
 */
jest.mock('expo-network', () => require('./network-mock'));

/**
 * AsyncStorage ships its own in-memory Jest mock, so the persistence layer runs
 * for real against something with the same contract.
 */
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

/**
 * The mock is a CommonJS module, so `requireMock` hands back the module object
 * itself on some resolutions and an ESM-style `{ default }` wrapper on others.
 * Unwrapping once here keeps every caller from having to know which.
 */
interface AsyncStorageLike {
  clear: () => Promise<void>;
}

export function resetAsyncStorage(): Promise<void> {
  const mock = jest.requireMock('@react-native-async-storage/async-storage') as
    AsyncStorageLike | { default: AsyncStorageLike };
  const storage = 'clear' in mock ? mock : mock.default;
  return storage.clear();
}

export type { MockCameraState, MockScanResult } from './camera-mock';
export type { MockNetworkState } from './network-mock';

/** The fake network's control surface, reached through the mock's own module. */
export function getMockNetwork(): typeof import('./network-mock') {
  return jest.requireMock('expo-network') as typeof import('./network-mock');
}

/**
 * Puts the device on, or off, the network — and notifies every listener, as the
 * OS would.
 */
export function setNetworkState(next: import('./network-mock').NetworkState): void {
  getMockNetwork().__setNetworkState(next);
}

/** Live `expo-network` subscriptions. Zero is what a clean teardown looks like. */
export function networkListenerCount(): number {
  return getMockNetwork().__state.listeners.size;
}

/** The fake camera's control surface, reached through the mock's own module. */
export function getMockCamera(): import('./camera-mock').MockCameraState {
  const camera = jest.requireMock('expo-camera') as typeof import('./camera-mock');
  return camera.__state;
}

/**
 * Puts a barcode in front of the fake camera.
 *
 * Returns `false` when the scanner is not accepting codes — which is not a
 * failure but the thing several tests assert. A detection arriving while the
 * scanner is resolving, or after it stopped, has nowhere to go, exactly as on a
 * device.
 */
export function scanBarcode(data: string, type = 'ean13'): boolean {
  const camera = getMockCamera();
  if (camera.emit === null) return false;
  camera.emit({ type, data });
  return true;
}

/**
 * Empties the fake keychain between tests. Exported through the mock's own
 * module object so a test can reach it without importing this file.
 */
export function resetSecureStore(): void {
  const secureStore = jest.requireMock('expo-secure-store') as { __store: Map<string, string> };
  secureStore.__store.clear();
}

beforeEach(() => {
  resetSecureStore();

  // Every suite starts online, with no listeners and an empty cache. A test
  // that cares about being offline says so; every other test gets a working
  // network without arranging one.
  (jest.requireMock('expo-network') as typeof import('./network-mock')).__reset();
  resetReliabilitySingletons();
  void resetAsyncStorage();

  // The camera starts granted, unblocked and with no history. A test that
  // cares says otherwise before rendering; every other test gets a working
  // viewfinder without arranging one.
  const camera = jest.requireMock('expo-camera') as typeof import('./camera-mock');
  camera.__reset();
});
