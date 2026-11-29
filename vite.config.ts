import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite-plus';

const CERT_DIR = resolve(import.meta.dirname, '.cert');
const CERT_KEY = resolve(CERT_DIR, 'dev-key.pem');
const CERT_CRT = resolve(CERT_DIR, 'dev-cert.pem');

/**
 * HTTPS options for serving the M0 spikes to an iPad.
 *
 * OPFS and Web Share need a secure context, and a LAN address over plain HTTP is
 * not one — so the device spikes cannot run without this.
 *
 * Opt-in via `SPIKES_HTTPS=1` rather than automatic-when-cert-exists: an
 * unconditional HTTPS server breaks Playwright, which waits on an `http://` URL.
 * The spike npm scripts set the variable; `npm run dev` and CI stay plain HTTP.
 */
function devHttps(): { readonly key: Buffer; readonly cert: Buffer } | undefined {
  if (process.env['SPIKES_HTTPS'] !== '1') {
    return undefined;
  }
  if (!existsSync(CERT_KEY) || !existsSync(CERT_CRT)) {
    throw new Error('SPIKES_HTTPS=1 but no certificate — run scripts/gen-dev-cert.sh first');
  }
  return { key: readFileSync(CERT_KEY), cert: readFileSync(CERT_CRT) };
}

const https = devHttps();

export default defineConfig({
  plugins: [svelte()],

  server: {
    host: true,
    // Spread, not `https: undefined` — exactOptionalPropertyTypes is on
    // (AGENTS.md §3) and an explicit undefined is a type error here.
    ...(https === undefined ? {} : { https }),
  },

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

  // M0 device spikes. These are throwaway code (AGENTS.md §2.2) kept out of the
  // app bundle: `vp build` emits them as static pages so they can be served to
  // the iPads over HTTPS. Delete the whole folder when M0 closes.
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        spikesIndex: resolve(import.meta.dirname, 'spikes/index.html'),
        spikeRaster: resolve(import.meta.dirname, 'spikes/raster/index.html'),
        spikeComposite: resolve(import.meta.dirname, 'spikes/composite/index.html'),
        spikeOpfs: resolve(import.meta.dirname, 'spikes/opfs/index.html'),
        spikeImport: resolve(import.meta.dirname, 'spikes/import/index.html'),
        spikePencil: resolve(import.meta.dirname, 'spikes/pencil/index.html'),
        spikeMemory: resolve(import.meta.dirname, 'spikes/memory/index.html'),
        spikePrint: resolve(import.meta.dirname, 'spikes/print/index.html'),
      },
    },
  },
});
