import { defineConfig, devices } from '@playwright/test';

/**
 * Playwright config for integration, golden-image, and a11y tests (plan §12.1).
 *
 * Tests run against the Vite dev server so a local edit is reflected without a
 * build step. Chromium only — Safari-on-iPad behaviour is covered by the manual
 * device matrix (docs/DEVICES.md), not by CI (plan §3, "Testing").
 */
/** CI sets one worker so a race cannot hide behind parallel scheduling. */
const isCi = Boolean(process.env['CI']);

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  forbidOnly: isCi,
  retries: isCi ? 1 : 0,
  // Spread rather than `workers: undefined` — exactOptionalPropertyTypes is on,
  // so an explicitly-undefined optional property is a type error.
  ...(isCi ? { workers: 1 } : {}),
  reporter: isCi ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'vp dev --port 5173',
    url: 'http://localhost:5173',
    reuseExistingServer: !isCi,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
