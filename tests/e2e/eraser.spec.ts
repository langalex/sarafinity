import { expect, test, type Page } from '@playwright/test';

/**
 * The whole-stroke eraser, end to end (plan §7.3, M2-9).
 *
 * Unit tests prove the hit test and the tool's invalidation. These prove the
 * wiring: that `e` selects the eraser, that a drag removes the ink, that the
 * cursor appears, and — the one a user would notice first — that undo restores
 * what the eraser removed.
 */

/** Counts pixels on the scene canvas that are not the background. */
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

/** Pixel count on the overlay canvas; the eraser cursor draws here. */
async function overlayPixelCount(page: Page): Promise<number> {
  return page.evaluate((): number => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="overlay"]');
    if (canvas === null) {
      throw new Error('overlay canvas missing');
    }
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (ctx === null) {
      throw new Error('overlay context missing');
    }
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let painted = 0;
    for (let index = 3; index < data.length; index += 4) {
      if ((data[index] ?? 0) > 0) {
        painted += 1;
      }
    }
    return painted;
  });
}

/** Draws one committed stroke across the canvas centre at `yOffsetPx`. */
async function drawStroke(page: Page, yOffsetPx = 0): Promise<void> {
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  if (box === null) {
    throw new Error('scene canvas has no box');
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2 + yOffsetPx;
  await page.mouse.move(cx - 120, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 120, cy, { steps: 24 });
  await page.mouse.up();
}

test('the eraser removes committed ink', async ({ page }) => {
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

  // `e` selects the eraser (plan §7.5 keyboard shortcuts).
  await page.locator('#app > div[tabindex]').focus();
  await page.keyboard.press('e');

  // Drag across the middle of the committed stroke.
  await drawStroke(page);
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeLessThan(10);

  expect(errors, errors.join('\n')).toEqual([]);
});

test('undo restores what the eraser removed', async ({ page }) => {
  await page.goto('/');
  await drawStroke(page);
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(40);

  await page.locator('#app > div[tabindex]').focus();
  await page.keyboard.press('e');
  await drawStroke(page);
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeLessThan(10);

  // The erase went through the same undo path as a commit.
  await page.keyboard.press('Control+z');
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(40);
});

test('the eraser draws a cursor on the overlay and the pen does not', async ({ page }) => {
  await page.goto('/');
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  if (box === null) {
    throw new Error('scene canvas has no box');
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  // The pen shows no ring: a hover with the pen active must leave the overlay
  // empty, or the app looks like it is permanently erasing.
  await page.mouse.move(cx, cy);
  await page.waitForTimeout(150);
  expect(await overlayPixelCount(page)).toBe(0);

  await page.locator('#app > div[tabindex]').focus();
  await page.keyboard.press('e');
  await page.mouse.move(cx + 4, cy + 4);
  // The cursor is drawn in the frame loop the pointer wakes.
  await expect
    .poll(async () => overlayPixelCount(page), { timeout: 3000, intervals: [50, 100, 200] })
    .toBeGreaterThan(0);

  // Switching back to the pen hides it again.
  await page.keyboard.press('p');
  await page.mouse.move(cx + 8, cy + 8);
  await expect
    .poll(async () => overlayPixelCount(page), { timeout: 3000, intervals: [50, 100, 200] })
    .toBe(0);
});
