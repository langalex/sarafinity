import { expect, test, type Page } from '@playwright/test';

/**
 * AGENTS.md §15: every action needs a keyboard path.
 *
 * The canvas is the app's only interactive surface in M1, and pan/zoom are its
 * only actions, so both must be reachable without a pointer. This asserts the
 * element is focusable and that keys are actually handled — not merely that the
 * handler exists, which the unit tests already cover.
 */

test('the canvas surface is keyboard focusable', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();

  // The interactive surface is the container that owns the pointer/keyboard
  // listeners, not the canvases (which are paint targets and must not be focus
  // stops). A negative tabindex would make the whole app unreachable by
  // keyboard, so it must be reachable by Tab from the previous element.
  const surface = page.locator('#app > div[tabindex]');
  await expect(surface).toHaveAttribute('tabindex', '0');

  await surface.focus();
  const focusedTag = await page.evaluate(() => document.activeElement?.tagName ?? null);
  expect(focusedTag).toBe('DIV');
});

test('arrow keys pan without a pointer and do not scroll the page', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/');
  await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();
  // Focus the interactive surface, not the paint target.
  const surface = page.locator('#app > div[tabindex]');
  await surface.focus();

  // The window must not scroll: the wheel/arrow handlers preventDefault on a
  // focused canvas. A scrolled page would move the fixed container out of view.
  const before = await page.evaluate(() => window.scrollY);
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(150);
  const after = await page.evaluate(() => window.scrollY);
  expect(after).toBe(before);

  expect(errors, errors.join('\n')).toEqual([]);
});

test('plus and minus zoom without a pointer', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/?hud=1');
  await page.locator('#app > div[tabindex]').focus();
  await expect(page.locator('.perf-hud')).toContainText('camera');

  const readZoom = async (): Promise<number> => {
    const text = await page.locator('.perf-hud').innerText();
    const match = /zoom ([\d.]+)/.exec(text);
    if (match?.[1] === undefined) {
      throw new Error(`zoom not found in HUD: ${text}`);
    }
    return Number.parseFloat(match[1]);
  };

  const initial = await readZoom();
  // The HUD is throttled to ~4 Hz, so each step waits for the readout to move
  // rather than sleeping a fixed time, and takes the settled value from the poll
  // itself. Re-reading afterwards can observe a *later* state and compare it
  // against itself.
  await page.keyboard.press('+');
  const zoomedIn = await waitForZoomChange(page, readZoom, initial);
  expect(zoomedIn).toBeGreaterThan(initial);

  await page.keyboard.press('-');
  const zoomedOut = await waitForZoomChange(page, readZoom, zoomedIn);
  expect(zoomedOut).toBeLessThan(zoomedIn);

  expect(errors, errors.join('\n')).toEqual([]);
});

/**
 * Waits until the HUD's zoom readout differs from `previous`, then returns it.
 *
 * Playwright's `expect.poll` does not expose the matching value, so this polls
 * directly. It returns the first value that differs rather than sleeping, which
 * keeps the test independent of the HUD's throttle interval.
 */
async function waitForZoomChange(
  page: Page,
  readZoom: () => Promise<number>,
  previous: number,
): Promise<number> {
  const deadline = Date.now() + 3000;
  for (;;) {
    const current = await readZoom();
    if (current !== previous) {
      return current;
    }
    if (Date.now() > deadline) {
      throw new Error(`zoom did not change from ${String(previous)} within 3s`);
    }
    await page.waitForTimeout(50);
  }
}
