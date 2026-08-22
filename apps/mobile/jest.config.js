/**
 * Jest for the mobile app.
 *
 * `jest-expo` supplies the React Native transform, the Expo module registry and
 * the platform-aware resolver, so the suite runs the real modules rather than a
 * pile of hand-written stubs. Only genuinely native boundaries are mocked, and
 * those live in `jest.setup.ts`.
 */
// Set before the workers fork, so they inherit it. Without it `lib/env.ts`
// warns on every suite that no API origin is configured — true of the Jest
// process, and pure noise here since nothing under test makes a real request.
process.env.EXPO_PUBLIC_API_URL ??= 'http://localhost:3000';

module.exports = {
  preset: 'jest-expo',
  setupFilesAfterEnv: ['<rootDir>/jest.setup.ts'],
  // Mirrors the `@/*` alias in tsconfig.json.
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
  },
  testMatch: ['<rootDir>/**/*.spec.ts', '<rootDir>/**/*.spec.tsx'],
  testPathIgnorePatterns: ['/node_modules/', '/dist/', '/.expo/'],
  clearMocks: true,
};
