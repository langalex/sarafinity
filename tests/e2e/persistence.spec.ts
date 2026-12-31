import { expect, test, type Page } from '@playwright/test';

/**
 * Persistence end to end (plan §12.1 "open → draw → undo → reload → state
 * restored", M4).
 *
 * The unit suite proves the codec, the journal, and the file protocol in
 * isolation. This proves the *wiring*: a real Chromium, a real OPFS write from a
 * real worker, and a reload that brings the ink back. That chain is where a
 * correct module can still produce a document that never reaches disk.
 *
 * The document is the app's default one; each test starts from a clean origin so
 * one test's strokes do not leak into the next.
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

/** Waits until the app's OPFS document is present and non-empty. */
async function waitForSavedDocument(page: Page): Promise<void> {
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
}

test('a committed stroke survives a reload', async ({ page }) => {
  await page.goto('/');
  const scene = page.locator('canvas[data-layer="scene"]');
  await expect(scene).toBeVisible();
  const box = await scene.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }

  const startX = box.x + box.width / 2 - 100;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 200, startY + 60, { steps: 20 });
  await page.mouse.up();

  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(50);

  // The autosave debounce is under 500 ms; wait for the file to grow past the
  // empty-container size before reloading, so the test does not race the flush.
  await waitForSavedDocument(page);

  await page.reload();
  await expect(scene).toBeVisible();

  // The reloaded document must bring the ink back without a new gesture.
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 6000, intervals: [100, 200, 400] })
    .toBeGreaterThan(50);
});

test('an undo survives a reload, so the journal replays history', async ({ page }) => {
  await page.goto('/');
  const scene = page.locator('canvas[data-layer="scene"]');
  const box = await scene.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  const startX = box.x + box.width / 2 - 80;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + 160, startY + 40, { steps: 16 });
  await page.mouse.up();
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(40);

  // Undo removes the ink, and the journal must record the removal too.
  await page.keyboard.press('Control+z');
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeLessThan(10);

  await waitForSavedDocument(page);
  await page.reload();
  await expect(scene).toBeVisible();
  // The reloaded document is empty: the add and its undo both replayed.
  await page.waitForTimeout(800);
  expect(await inkPixelCount(page)).toBeLessThan(10);
});

test('a fresh origin starts with an empty document and no errors', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });
  await page.goto('/');
  await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();
  await page.waitForTimeout(600);
  expect(await inkPixelCount(page)).toBeLessThan(10);
  expect(errors, errors.join('\n')).toEqual([]);
});

test('says nothing about saving while saves are landing', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();
  // The save banner is a failure report, not chrome: a healthy session must not
  // see it at all (ADR 0025). Its absence here is what keeps a stuck banner from
  // covering the canvas for the whole session.
  await expect(page.locator('.save-error-banner')).toBeHidden();
});

test('says the drawing is not being saved when the file is held by another page', async ({
  context,
}) => {
  // Two pages of one origin cannot both hold an OPFS access handle on the same
  // document: the second boot is refused with STORAGE_LOCKED. That used to leave
  // the canvas fully editable with nothing reaching disk and no message at all.
  const holder = await context.newPage();
  await holder.goto('/');
  await expect(holder.locator('canvas[data-layer="scene"]')).toBeVisible();
  await waitForSavedDocument(holder);

  const blocked = await context.newPage();
  await blocked.goto('/');

  const banner = blocked.locator('.save-error-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText('Not saved');
  await expect(banner).toHaveAttribute('role', 'alert');
});
