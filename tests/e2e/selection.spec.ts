import { expect, test, type Page } from '@playwright/test';

/**
 * Chrome text is not selectable, except in the error log.
 *
 * The app is drawn with a pen on an iPad, where a drag across a label must never
 * start a text selection: on iOS it raises the magnifier and the callout menu,
 * and what the user ends up with is a stray label rather than anything they
 * asked for. Nothing in the chrome, the gallery included, is meant to be copied.
 * The one exception is the debug error panel, whose whole purpose is to be read
 * out and pasted into a bug report (ADR 0026).
 *
 * These assert the computed value, not the rule that produces it: the baseline
 * lives in `index.html` and the exception is inline on the panel, but a refactor
 * may move either as long as the behaviour holds. Chromium resolves `auto`
 * against the parent, so a descendant with no rule of its own answers `none`
 * under a non-selectable ancestor.
 */

/** The computed `user-select` of the first element matching `selector`. */
async function userSelectOf(page: Page, selector: string): Promise<string> {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => getComputedStyle(element).getPropertyValue('user-select'));
}

/** Drags a pointer across the first match of `selector`, as a stray gesture would. */
async function dragAcross(page: Page, selector: string): Promise<void> {
  const box = await page.locator(selector).first().boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  await page.mouse.move(box.x + 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
}

/** What the drag above left selected, if anything. */
async function selectedText(page: Page): Promise<string> {
  return page.evaluate(() => window.getSelection()?.toString() ?? '');
}

test('the document baseline makes the drawing chrome unselectable', async ({ page }) => {
  await page.goto('/?hud=1');

  expect(await userSelectOf(page, 'body')).toBe('none');
  expect(await userSelectOf(page, '.palette-tray')).toBe('none');
  expect(await userSelectOf(page, '.tool-settings-bar')).toBe('none');
  expect(await userSelectOf(page, '.history-bar')).toBe('none');
  expect(await userSelectOf(page, '.current-colour-chip')).toBe('none');
  expect(await userSelectOf(page, '.perf-hud')).toBe('none');
});

test('the gallery is unselectable too', async ({ page }) => {
  // Opening the gallery from the drawing leaves one card behind, so the dates
  // below are real text rather than the empty-state message.
  await page.goto('/');
  await page.getByRole('button', { name: 'Images' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Images' })).toBeVisible();

  expect(await userSelectOf(page, '.gallery-screen')).toBe('none');
  expect(await userSelectOf(page, '.gallery-dates')).toBe('none');

  // The dates are the gallery's running text; before the baseline, dragging over
  // them selected a fragment of a date instead of doing nothing.
  await dragAcross(page, '.gallery-dates');
  expect(await selectedText(page)).toBe('');
});

test('the error log stays selectable so a failure can be copied out', async ({ page }) => {
  await page.goto('/?hud=1');
  const panel = page.locator('.error-panel');
  await expect(panel).toBeVisible();

  expect(await userSelectOf(page, '.error-panel')).toBe('text');
  expect(await userSelectOf(page, '.error-panel li')).toBe('text');
});
