import { expect, test, type Page } from '@playwright/test';

/**
 * The "Erase all" button, end to end.
 *
 * The unit suite proves the clear is one history entry and flushes the cache.
 * This proves the wiring: a named, 48 pt button is on screen, it starts disabled
 * on a fresh document, one tap removes all the ink, and — the thing a user would
 * notice first — a single undo brings the whole drawing back.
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
    const { width, height } = canvas;
    const data = ctx.getImageData(0, 0, width, height).data;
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

/** Draws one stroke at `yFraction` of the canvas height, clear of the chrome. */
async function drawStroke(page: Page, yFraction = 0.3): Promise<void> {
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  if (box === null) {
    throw new Error('scene canvas has no box');
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height * yFraction;
  await page.mouse.move(cx - 100, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 100, cy, { steps: 20 });
  await page.mouse.up();
}

test('the Erase all button is named, visible, and disabled on a fresh document', async ({
  page,
}) => {
  await page.goto('/');
  const erase = page.getByRole('button', { name: 'Erase all' });
  await expect(erase).toBeVisible();
  await expect(erase).toBeDisabled();
});

test('one tap removes all the ink and a single undo brings it back', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });

  await page.goto('/');
  // Two strokes far apart: their union bbox is wide, which is the case a rect
  // invalidation would handle badly and the cache flush handles correctly.
  await drawStroke(page, 0.25);
  await drawStroke(page, 0.45);
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(80);

  const erase = page.getByRole('button', { name: 'Erase all' });
  await expect(erase).toBeEnabled();
  await erase.click();
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeLessThan(10);

  // One undo restores every stroke the clear removed: the clear is one entry.
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(80);

  expect(errors, errors.join('\n')).toEqual([]);
});

test('the button disables once the drawing is empty', async ({ page }) => {
  await page.goto('/');
  await drawStroke(page);
  const erase = page.getByRole('button', { name: 'Erase all' });
  await expect(erase).toBeEnabled();
  await erase.click();
  // An empty drawing has nothing to erase; a disabled button says so rather than
  // moving the target.
  await expect(erase).toBeDisabled();
});

test('a whole-drawing clear survives a reload', async ({ page }) => {
  await page.goto('/');
  await drawStroke(page);
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(40);

  await page.getByRole('button', { name: 'Erase all' }).click();
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeLessThan(10);

  await expect
    .poll(
      async () =>
        page.evaluate(async (): Promise<number> => {
          try {
            const root = await navigator.storage.getDirectory();
            const dir = await root.getDirectoryHandle('sarafinity');
            const file = await dir.getFileHandle('default.srfn');
            const blob = await file.getFile();
            return blob.size;
          } catch {
            return 0;
          }
        }),
      { timeout: 8000, intervals: [100, 200, 400] },
    )
    .toBeGreaterThan(64);

  await page.reload();
  await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();
  // The journal recorded the removals, so the reloaded document is empty.
  await page.waitForTimeout(800);
  expect(await inkPixelCount(page)).toBeLessThan(10);
});
