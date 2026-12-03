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
  // jest-expo's own allowlist plus @material/material-color-utilities, which
  // ships untranspiled ES modules.
  transformIgnorePatterns: [
    '/node_modules/(?!(.pnpm|react-native|@react-native|@react-native-community|expo|@expo|@expo-google-fonts|react-navigation|@react-navigation|@sentry/react-native|native-base|standard-navigation|@material/material-color-utilities))',
    '/node_modules/react-native-reanimated/plugin/',
    '/node_modules/@react-native/babel-preset/',
  ],
  clearMocks: true,

  /*
   * ================== WHY THE WORKER COUNT IS CAPPED ==================
   * Every screen suite drives a real concurrent React root and waits on real
   * timers through `waitFor`. Jest's default — one worker per core minus one —
   * oversubscribes a developer machine badly enough that those waits start
   * timing out, and the suites that lose the race are different on every run.
   *
   * That is the worst kind of failing test: it names an assertion that is
   * perfectly correct, it points at code that has nothing wrong with it, and it
   * moves each time you look. Three workers is measurably slower in wall-clock
   * and it is deterministic, which is the trade worth making for a suite people
   * are supposed to believe.
   *
   * If a real failure ever hides behind this, it will still fail at three
   * workers — the cap changes scheduling pressure, not what the tests assert.
   * ====================================================================
   */
  maxWorkers: 3,
};
