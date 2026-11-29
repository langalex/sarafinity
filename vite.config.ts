import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite-plus';

export default defineConfig({
  plugins: [svelte()],

  // Config lives here and nowhere else (docs/TOOLING.md). Oxlint and Oxfmt read
  // these blocks; nested .oxlintrc/.oxfmtrc files are disabled in Vite+ mode.
  lint: {
    ignorePatterns: ['dist/**', 'node_modules/**', 'spikes/**', 'test-results/**'],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    plugins: ['typescript', 'unicorn', 'oxc', 'vitest'],
    rules: {
      // AGENTS.md §3 — types are the cheapest test suite we have.
      'typescript/no-explicit-any': 'error',
      'typescript/no-non-null-assertion': 'error',
      'typescript/ban-ts-comment': 'error',
      'typescript/consistent-type-imports': 'error',
      'typescript/no-unsafe-type-assertion': 'error',
      'typescript/no-unsafe-argument': 'error',
      'typescript/no-unsafe-assignment': 'error',
      'typescript/no-unsafe-call': 'error',
      'typescript/no-unsafe-member-access': 'error',
      'typescript/no-unsafe-return': 'error',

      // AGENTS.md §4 — no console in src/; use the injected Logger.
      'no-console': 'error',

      // AGENTS.md §2.2 — no committed .only, no silent skips.
      'vitest/no-focused-tests': 'error',

      // AGENTS.md §6 — size limits. Test files are split by behavior group, so
      // they get the 600 LOC hard limit in the override below.
      'max-lines': ['error', { max: 350, skipBlankLines: true, skipComments: true }],
      'max-lines-per-function': ['error', { max: 50, skipBlankLines: true, skipComments: true }],
      'max-depth': ['error', 4],
      'max-params': ['error', 4],
      complexity: ['error', 12],
    },
    overrides: [
      {
        files: ['**/*.test.ts', '**/*.golden.test.ts', '**/*.types.test.ts'],
        rules: {
          'max-lines': ['error', { max: 600, skipBlankLines: true, skipComments: true }],
          'max-lines-per-function': 'off',
          'no-console': 'off',
        },
      },
    ],
  },

  fmt: {
    ignorePatterns: [
      'dist/**',
      'node_modules/**',
      'test-results/**',
      'playwright-report/**',
      'docs/**',
      '*.md',
    ],
    singleQuote: true,
    semi: true,
    sortPackageJson: true,
  },

  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    passWithNoTests: false,
    // Coverage is deliberately unconfigured: the v8 provider is a separate
    // package (@vitest/coverage-v8) and adding a dependency needs an ADR
    // (AGENTS.md §12, §17). Wire it up with the §8.3 gates when that lands.
  },
});
