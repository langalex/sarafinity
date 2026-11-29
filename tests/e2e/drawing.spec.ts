import { expect, test, type Page } from '@playwright/test';

/**
 * The drawing vertical slice, end to end (plan M2-4…M2-8).
 *
 * These assert the product behaviour that unit tests cannot: a pointer drag on
 * the real canvas leaves ink on the scene canvas, a second finger voids the
 * stroke, and undo removes it. The unit tests prove each rule in isolation; this
 * proves the wiring between them, which is where a correct module can still
 * produce a blank page.
 */

/**
 * Counts pixels on the scene canvas that are not the background.
 *
 * The background is `#14141a` (20, 20, 26) and the default ink is `#1a1a1a`
 * (26, 26, 26) — deliberately not pure black (plan Appendix C), and only six
 * levels above the background. A brightness threshold would therefore be both
 * wrong and fragile; this compares against the background colour instead, which
 * is what "ink" actually means here.
 */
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
    // Background is #14141a. Antialiased background pixels shimmer by a level or
    // two, so the comparison allows a small tolerance rather than demanding an
    // exact match.
    const BACKGROUND = { r: 0x14, g: 0x14, b: 0x1a };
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

test('dragging with the pen leaves ink on the scene canvas', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });

  await page.goto('/');
  const scene = page.locator('canvas[data-layer="scene"]');
  await expect(scene).toBeVisible();

  // An empty document at boot: background only.
  const before = await inkPixelCount(page);
  expect(before).toBeLessThan(10);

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

  // The commit enqueues tiles; give the frame loop a moment to rasterize and
  // composite them. This is a wait for a condition, not a fixed sleep — the loop
  // is idle-driven, so there is no other signal to await.
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(50);

  expect(errors, errors.join('\n')).toEqual([]);
});

test('undo removes the ink a stroke committed', async ({ page }) => {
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

  // The keyboard undo path is the accessibility requirement; it drives the same
  // undo stack the UI will.
  await page.keyboard.press('Control+z');

  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeLessThan(10);
});

test('a second finger voids the stroke instead of leaving partial ink', async ({ page }) => {
  await page.goto('/');
  const scene = page.locator('canvas[data-layer="scene"]');
  const box = await scene.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  // A pen stroke in progress, then a second pointer lands (palm rejection).
  await page.mouse.move(cx - 100, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 50, cy + 20, { steps: 8 });
  // A touch pointer arriving mid-stroke. Playwright's mouse cannot simulate two
  // simultaneous pointers, so the palm is delivered through a synthetic event —
  // the handler path it exercises is the same one the real device takes.
  await page.evaluate(
    ({ x, y }) => {
      const target = document.querySelector<HTMLElement>('[data-layer="scene"]')?.parentElement;
      if (target === null || target === undefined) {
        throw new Error('canvas container missing');
      }
      target.dispatchEvent(
        new PointerEvent('pointerdown', {
          pointerId: 99,
          pointerType: 'touch',
          clientX: x,
          clientY: y,
          bubbles: true,
        }),
      );
    },
    { x: cx + 100, y: cy + 100 },
  );
  await page.mouse.move(cx + 40, cy + 60, { steps: 8 });
  await page.mouse.up();

  // The stroke was voided, so nothing was committed: the canvas stays empty.
  await page.waitForTimeout(500);
  expect(await inkPixelCount(page)).toBeLessThan(10);
});

test('drawing works again after a palm lands and lifts', async ({ page }) => {
  await page.goto('/');
  const scene = page.locator('canvas[data-layer="scene"]');
  const box = await scene.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;

  // A palm lands mid-stroke and then lifts, then the pen lifts, then the user
  // tries to draw again. The failure this guards: if the recognizer is not fed
  // the pen's own `up` (because the tool consumed it), it still holds the pen
  // pointer, so `pointerCount()` never returns to zero, `releaseAll()` never
  // runs, and the tool stays disabled — every later stroke is silently dropped.
  // The fix is to let the recognizer track every pointer and let the tool veto
  // only the camera update, not the tracking.
  await page.mouse.move(cx - 100, cy);
  await page.mouse.down();
  await page.mouse.move(cx - 60, cy + 10, { steps: 4 });
  await page.evaluate(
    ({ x, y }) => {
      const container = document.querySelector<HTMLElement>('[data-layer="scene"]')?.parentElement;
      if (container === null || container === undefined) {
        throw new Error('canvas container missing');
      }
      const down = new PointerEvent('pointerdown', {
        pointerId: 77,
        pointerType: 'touch',
        clientX: x,
        clientY: y,
        bubbles: true,
      });
      const up = new PointerEvent('pointerup', {
        pointerId: 77,
        pointerType: 'touch',
        clientX: x,
        clientY: y,
        bubbles: true,
      });
      container.dispatchEvent(down);
      container.dispatchEvent(up);
    },
    { x: cx + 150, y: cy + 150 },
  );
  await page.mouse.up();
  await page.waitForTimeout(300);
  expect(await inkPixelCount(page)).toBeLessThan(10);

  // Now draw a fresh stroke. It must commit: a palm that came and went must not
  // leave the tool disabled.
  await page.mouse.move(cx - 80, cy - 40);
  await page.mouse.down();
  await page.mouse.move(cx + 80, cy - 10, { steps: 12 });
  await page.mouse.up();

  await expect
    .poll(async () => inkPixelCount(page), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(40);
});
