// @ts-check
import eslint from '@eslint/js';
// `eslint-plugin-prettier` is intentionally NOT a dependency — formatting is run
// by Prettier itself (`pnpm format`), not through ESLint. This package only
// switches off the stylistic rules that would fight Prettier, so it goes LAST.
import prettierConfig from 'eslint-config-prettier/flat';
import tseslint from 'typescript-eslint';

/**
 * Node globals, declared inline rather than via the `globals` package: only
 * `@eslint/js`, `typescript-eslint` and `eslint-config-prettier` are real
 * dependencies of this workspace, and `globals` is merely hoisted here.
 */
const nodeGlobals = {
  process: 'readonly',
  console: 'readonly',
  Buffer: 'readonly',
  URL: 'readonly',
  URLSearchParams: 'readonly',
  TextEncoder: 'readonly',
  TextDecoder: 'readonly',
  AbortController: 'readonly',
  AbortSignal: 'readonly',
  fetch: 'readonly',
  structuredClone: 'readonly',
  queueMicrotask: 'readonly',
  performance: 'readonly',
  setTimeout: 'readonly',
  clearTimeout: 'readonly',
  setInterval: 'readonly',
  clearInterval: 'readonly',
  setImmediate: 'readonly',
  clearImmediate: 'readonly',
  global: 'readonly',
  globalThis: 'readonly',
  module: 'writable',
  require: 'readonly',
  exports: 'writable',
  __dirname: 'readonly',
  __filename: 'readonly',
};

/** Jest injects these into spec files without an import. */
const jestGlobals = {
  jest: 'readonly',
  describe: 'readonly',
  it: 'readonly',
  test: 'readonly',
  expect: 'readonly',
  beforeAll: 'readonly',
  afterAll: 'readonly',
  beforeEach: 'readonly',
  afterEach: 'readonly',
};

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'coverage/**', 'eslint.config.mjs'],
  },

  eslint.configs.recommended,
  // Non-type-checked on purpose for Phase 1: the type-aware presets need
  // `parserOptions.project`, which makes linting several times slower.
  ...tseslint.configs.recommended,

  {
    languageOptions: {
      ecmaVersion: 2023,
      // Nest compiles to CommonJS (see tsconfig `module`).
      sourceType: 'commonjs',
      globals: nodeGlobals,
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
      // The project forbids `any` outright.
      '@typescript-eslint/no-explicit-any': 'error',
      // A Nest module is a decorated class with an empty body by design; this
      // rule would flag every one of them. (Not in `recommended` — disabled
      // defensively so enabling a stricter preset later stays painless.)
      '@typescript-eslint/no-extraneous-class': 'off',
    },
  },

  {
    files: ['**/*.spec.ts', '**/*.e2e-spec.ts', 'test/**/*.ts'],
    languageOptions: {
      globals: { ...nodeGlobals, ...jestGlobals },
    },
  },

  prettierConfig,
);
