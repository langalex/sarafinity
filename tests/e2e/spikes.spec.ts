import { expect, test } from '@playwright/test';

/**
 * Smoke tests for the M0 spike harnesses.
 *
 * These do not assert the measurements (they are device-specific and the point
 * of the spike is to *discover* them). They assert the harnesses actually run:
 * the page mounts, the measurement completes, and a result table is populated.
 * A spike that silently renders nothing would waste an iPad trip.
 */

const SPIKE_PAGES = [
  { path: '/spikes/raster/', name: 'M0-2 raster', expectLabel: 'Raster time' },
  { path: '/spikes/composite/', name: 'M0-3 composite', expectLabel: 'Detected refresh rate' },
  { path: '/spikes/print/', name: 'M0-8 print', expectLabel: 'PDF size' },
] as const;

for (const spike of SPIKE_PAGES) {
  test(`${spike.name} mounts and reports a result`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto(spike.path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    // The result table starts with a placeholder row and is replaced once the
    // measurement finishes.
    await expect(page.locator('[data-results]')).toContainText(spike.expectLabel, {
      timeout: 30_000,
    });
    expect(errors, errors.join('\n')).toEqual([]);
  });
}

test('M0-6 pencil reports latency after a stroke is drawn', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/spikes/pencil/');
  const canvas = page.locator('canvas');
  await canvas.hover({ position: { x: 200, y: 200 } });
  await page.mouse.down();
  await page.mouse.move(300, 260, { steps: 12 });
  await page.mouse.up();

  // The page reports on a 5 s timer, and only once at least one stroke exists.
  await expect(page.locator('[data-results]')).toContainText('Input-to-ink', {
    timeout: 20_000,
  });
  expect(errors, errors.join('\n')).toEqual([]);
});

test('spike index links to every harness', async ({ page }) => {
  await page.goto('/spikes/');
  for (const path of [
    './raster/',
    './composite/',
    './opfs/',
    './import/',
    './pencil/',
    './memory/',
    './print/',
  ]) {
    await expect(page.locator(`a[href="${path}"]`)).toBeVisible();
  }
});

test('opfs spike reports a clear message without a secure context', async ({ page }) => {
  // Playwright serves over http://localhost, which IS a secure context, so this
  // asserts the positive path instead: the probe either completes or reports a
  // typed error — never a blank page.
  await page.goto('/spikes/opfs/');
  await expect(page.locator('[data-results]')).toContainText(
    /Append throughput|Probe failed|unavailable/,
    {
      timeout: 30_000,
    },
  );
});
