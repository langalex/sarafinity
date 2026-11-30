import { expect, test, type Page } from '@playwright/test';

/**
 * The undo and redo buttons, end to end (plan §6.5, AGENTS.md §15, M5-8).
 *
 * Undo/redo already worked from the keyboard; what these assert is the *chrome*:
 * two real, named, always-visible buttons that mirror the history, are disabled
 * exactly when nothing can be undone or redone, and drive the same stack the
 * ctrl+z shortcut does. The disabled state is not decoration — a button that is
 * enabled when the action is a no-op lies to a screen-reader user about what is
 * possible, which is the failure mode AGENTS.md §15 exists to prevent.
 *
 * Docked bottom-right so it never overlaps the palette tray's centred rows.
 */

/** Counts scene-canvas pixels that are not the paper background. */
async function inkPixelCount(page: Page): Promise<number> {
  return page.evaluate((): number => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="scene"]');
    if (canvas === null) {
      throw new Error('scene canvas missing');
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx === null) {
      throw new Error('scene context missing');
    }
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    const BACKGROUND = { r: 0xff, g: 0xff, b: 0xff };
    const TOLERANCE = 3;
    let ink = 0;
    for (let index = 0; index < data.length; index += 4) {
      const r = data[index] ?? 0;
      const g = data[index + 1] ?? 0;
      const b = data[index + 2] ?? 0;
      const nearBackground =
        Math.abs(r - BACKGROUND.r) <= TOLERANCE &&
        Math.abs(g - BACKGROUND.g) <= TOLERANCE &&
        Math.abs(b - BACKGROUND.b) <= TOLERANCE;
      if (!nearBackground) {
        ink += 1;
      }
    }
    return ink;
  });
}

/** Draws one stroke above the tray, clear of both pieces of chrome. */
async function drawStroke(page: Page): Promise<void> {
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height * 0.3;
  await page.mouse.move(cx - 100, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 100, cy, { steps: 20 });
  await page.mouse.up();
}

test('undo and redo are named buttons that start disabled', async ({ page }) => {
  await page.goto('/');
  const undo = page.getByRole('button', { name: 'Undo' });
  const redo = page.getByRole('button', { name: 'Redo' });
  await expect(undo).toBeVisible();
  await expect(redo).toBeVisible();
  // A fresh document has no history: both are off.
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
});

test('the undo button turns enabled after a stroke and removes the ink', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });

  await page.goto('/');
  await drawStroke(page);
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(40);

  const undo = page.getByRole('button', { name: 'Undo' });
  const redo = page.getByRole('button', { name: 'Redo' });
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();

  await undo.click();
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeLessThan(10);
  // The history moved: redo is now the available action.
  await expect(undo).toBeDisabled();
  await expect(redo).toBeEnabled();

  expect(errors, errors.join('\n')).toEqual([]);
});

test('the redo button restores the undone stroke', async ({ page }) => {
  await page.goto('/');
  await drawStroke(page);
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(40);

  await page.getByRole('button', { name: 'Undo' }).click();
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeLessThan(10);

  await page.getByRole('button', { name: 'Redo' }).click();
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(40);
  await expect(page.getByRole('button', { name: 'Redo' })).toBeDisabled();
});

test('a new stroke after undo disables redo, matching the history', async ({ page }) => {
  await page.goto('/');
  await drawStroke(page);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('button', { name: 'Redo' })).toBeEnabled();

  await drawStroke(page);
  // The redo branch is gone; the button must say so.
  await expect(page.getByRole('button', { name: 'Redo' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
});

test('the buttons and ctrl+z share one history', async ({ page }) => {
  await page.goto('/');
  await drawStroke(page);
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(40);

  // Undo from the keyboard, redo from the button: one stack, two entry points.
  await page.locator('#app > div[tabindex]').focus();
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('button', { name: 'Redo' })).toBeEnabled();
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(40);
  await expect(page.getByRole('button', { name: 'Redo' })).toBeDisabled();
});
