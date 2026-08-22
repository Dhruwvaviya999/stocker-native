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
 * Empties the fake keychain between tests. Exported through the mock's own
 * module object so a test can reach it without importing this file.
 */
export function resetSecureStore(): void {
  const secureStore = jest.requireMock('expo-secure-store') as { __store: Map<string, string> };
  secureStore.__store.clear();
}

beforeEach(() => {
  resetSecureStore();
});
