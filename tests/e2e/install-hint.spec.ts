import { expect, test } from '@playwright/test';

/**
 * The Add to Home Screen hint (ADR 0024).
 *
 * Unit tests cover the user-agent matrix; this proves the composition root
 * actually mounts and tears down the banner, and that the standalone branch
 * reaches the real boot path. Chromium is driven with an iOS Safari user agent on
 * purpose: the decision is a user-agent fact, and emulating it here is how the
 * one non-standalone iOS path is exercised without an iPad in CI.
 */

const IOS_SAFARI_USER_AGENT =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 ' +
  '(KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const HINT_TITLE = 'Add Sarafinity to your Home Screen';

test.describe('in iOS Safari', () => {
  test.use({ userAgent: IOS_SAFARI_USER_AGENT, viewport: { width: 390, height: 844 } });

  test('explains the Share flow and dismisses on request', async ({ page }) => {
    await page.goto('/');

    // The standalone check only protects an installed user if iOS actually
    // launches the Home-Screen app standalone; this flag is what makes that true
    // before M5-11 adds a manifest.
    const capable = await page
      .locator('meta[name="apple-mobile-web-app-capable"]')
      .getAttribute('content');
    expect(capable).toBe('yes');

    const hint = page.getByRole('note', { name: HINT_TITLE });
    await expect(hint).toBeVisible();
    await expect(hint).toContainText('Add to Home Screen');

    await hint.getByRole('button', { name: 'Got it' }).click();
    await expect(hint).toHaveCount(0);
  });

  test('paints dark text on a light panel, distinct from the dark app chrome', async ({ page }) => {
    await page.goto('/');
    const hint = page.getByRole('note', { name: HINT_TITLE });
    await expect(hint).toBeVisible();

    const colors = await hint.evaluate((element) => {
      const style = getComputedStyle(element);
      return { background: style.backgroundColor, text: style.color };
    });
    expect(colors.background).toBe('rgb(255, 255, 255)');
    expect(colors.text).toBe('rgb(26, 26, 26)');
  });

  test('stays hidden when the app was launched from the Home Screen', async ({ page }) => {
    // iOS reports an installed web app through the non-standard
    // `navigator.standalone`, which is what the hint checks.
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'standalone', {
        configurable: true,
        get: () => true,
      });
    });
    await page.goto('/');
    await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();
    await expect(page.getByRole('note', { name: HINT_TITLE })).toHaveCount(0);
  });
});

test('does not appear outside iOS Safari', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();
  await expect(page.locator('.install-hint')).toHaveCount(0);
});
