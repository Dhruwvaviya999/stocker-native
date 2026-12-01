// ESLint 9 flat config. CommonJS on purpose: this package is not `"type": "module"`.
//
// `eslint-config-expo/flat` is the flat entry point shipped by eslint-config-expo 57.
// It exports a spreadable array and registers the import, expo, react, react-hooks
// and @typescript-eslint plugins. Nothing else is assumed to be installed.
const expoConfig = require('eslint-config-expo/flat');
const prettierConfig = require('eslint-config-prettier');

module.exports = [
  {
    ignores: ['dist/**', '.expo/**', 'node_modules/**', 'expo-env.d.ts'],
  },

  ...expoConfig,

  {
    rules: {
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },

  {
    // Node CLI tooling: printing a report to stdout is the whole job.
    files: ['scripts/**'],
    rules: {
      'no-console': 'off',
    },
  },

  {
    // eslint-config-expo only registers the @typescript-eslint plugin for TS files,
    // so this block must stay scoped — an unscoped rule would fail to resolve the
    // plugin when linting the plain-JS config files (babel/metro/tailwind/eslint).
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },

  {
    // Every tap answers with the Material 3 ripple, which lives in the design
    // system's Pressable. Tests may still mock or render the raw one.
    files: ['**/*.ts', '**/*.tsx'],
    ignores: ['components/ui/pressable.tsx', '**/*.spec.ts', '**/*.spec.tsx'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'react-native',
              importNames: ['Pressable'],
              message: "Import Pressable from '@/components/ui' so the tap gets the M3 ripple.",
            },
          ],
        },
      ],
    },
  },

  // Must stay last so it wins: turns off the stylistic rules Prettier owns.
  prettierConfig,
];
