import { expect, test } from '@playwright/test';

test.describe('app boot', () => {
  test('renders the shell and reports a detected refresh rate', async ({ page }) => {
    await page.goto('/');

    await expect(page.getByRole('heading', { name: 'Sarafinity' })).toBeVisible();

    // The HUD starts at "measuring…" and must be replaced by a measured rate
    // within the sampling window (plan §2.2).
    await expect(page.locator('[data-refresh-rate]')).not.toHaveText('measuring…', {
      timeout: 5000,
    });
    await expect(page.locator('[data-refresh-rate]')).toHaveText(/^\d+ Hz$/);
  });

  test('logs no console errors during boot', async ({ page }) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') {
        errors.push(message.text());
      }
    });
    page.on('pageerror', (error) => errors.push(error.message));

    await page.goto('/');
    await expect(page.locator('[data-refresh-rate]')).not.toHaveText('measuring…', {
      timeout: 5000,
    });

    expect(errors, errors.join('\n')).toEqual([]);
  });
});
