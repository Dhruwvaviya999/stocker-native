/**
 * Global test setup.
 *
 * Only true native boundaries are replaced. Everything else — the design
 * system, the axios client, the stores, the Zod schemas — runs for real, so a
 * passing test says something about the shipped code rather than about a mock.
 */

/* eslint-disable @typescript-eslint/no-require-imports */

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
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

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

export type { MockCameraState, MockScanResult } from './camera-mock';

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

  // The camera starts granted, unblocked and with no history. A test that
  // cares says otherwise before rendering; every other test gets a working
  // viewfinder without arranging one.
  const camera = jest.requireMock('expo-camera') as typeof import('./camera-mock');
  camera.__reset();
});
