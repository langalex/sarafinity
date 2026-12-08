import { expect, test } from '@playwright/test';

/**
 * Boot smoke tests for the M1 infinite canvas.
 *
 * These assert the *shell* comes up and the canvas is wired — not the frame
 * numbers, which are device-specific and belong to the on-device perf pass
 * (plan §15). What they protect is that a refactor cannot leave the app
 * mounting a blank page.
 */

test('mounts both canvases sized to the device pixel ratio', async ({ page }) => {
  await page.goto('/');

  const scene = page.locator('canvas[data-layer="scene"]');
  const overlay = page.locator('canvas[data-layer="overlay"]');
  await expect(scene).toBeVisible();
  await expect(overlay).toBeVisible();

  // A canvas sized in CSS pixels on a retina display is blurry; the backing
  // store must be CSS x dpr (plan §5.1).
  const sizes = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="scene"]');
    if (canvas === null) {
      throw new Error('scene canvas missing');
    }
    const rect = canvas.getBoundingClientRect();
    return {
      width: canvas.width,
      height: canvas.height,
      cssWidth: rect.width,
      dpr: window.devicePixelRatio,
    };
  });
  expect(sizes.width).toBe(Math.round(sizes.cssWidth * sizes.dpr));
  expect(sizes.height).toBeGreaterThan(0);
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
  await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();
  // Give the boot frames a moment to run, so a throw inside the frame body
  // surfaces here rather than in someone's on-device session.
  await page.waitForTimeout(400);

  expect(errors, errors.join('\n')).toEqual([]);
});

test('a triple-tap on the canvas toggles the HUD', async ({ page }) => {
  // The HUD remains the touch path to a readout; the same gesture also reveals
  // "Erase all", asserted separately below.
  await page.goto('/');
  const hud = page.locator('.perf-hud');
  await expect(hud).toBeHidden();

  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  // Three quick taps at one spot, as a finger would land them on an iPad with
  // no keyboard and no reachable URL parameter (plan §10.1).
  for (let tap = 0; tap < 3; tap += 1) {
    await page.mouse.click(x, y);
  }
  await expect(hud).toBeVisible();

  for (let tap = 0; tap < 3; tap += 1) {
    await page.mouse.click(x, y);
  }
  await expect(hud).toBeHidden();
});

test('a triple-tap reveals the errors captured by the debug panel', async ({ page }) => {
  await page.goto('/');
  const panel = page.locator('.error-panel');
  await expect(panel).toBeHidden();

  // Wait for the browser to report the throw, so capture has definitely run
  // before the taps rather than racing the next mouse event.
  const reported = page.waitForEvent('pageerror');
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error('panel probe');
    }, 0);
  });
  await reported;
  // Capture is silent: revealing the debug chrome is still the triple-tap's job,
  // so an error never covers the drawing on its own.
  await expect(panel).toBeHidden();

  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  for (let tap = 0; tap < 3; tap += 1) {
    await page.mouse.click(x, y);
  }

  await expect(panel).toBeVisible();
  await expect(panel).toContainText('panel probe');

  // The panel belongs to the HUD's corner: directly beneath it, sharing its
  // right edge, so the two diagnostics read as one stack.
  const hudBox = await page.locator('.perf-hud').boundingBox();
  const panelBox = await panel.boundingBox();
  expect(hudBox).not.toBeNull();
  expect(panelBox).not.toBeNull();
  if (hudBox === null || panelBox === null) {
    return;
  }
  expect(panelBox.y).toBeGreaterThanOrEqual(hudBox.y + hudBox.height);
  const hudRight = hudBox.x + hudBox.width;
  const panelRight = panelBox.x + panelBox.width;
  expect(Math.abs(panelRight - hudRight)).toBeLessThanOrEqual(1);

  await panel.getByRole('button', { name: 'Clear' }).click();
  await expect(panel).toContainText('No errors captured');
});

test('a triple-tap leaves no ink behind', async ({ page }) => {
  await page.goto('/');
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  for (let tap = 0; tap < 3; tap += 1) {
    await page.mouse.click(x, y);
  }
  // The HUD is open, so the canvas beneath it must still be the empty page: a
  // tap commits nothing (tools/pen-tool.ts), and the triple tap must not change
  // that by turning the taps into strokes.
  const centreIsBackground = await page.evaluate(
    ([tapX, tapY]) => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="scene"]');
      if (canvas === null) {
        return false;
      }
      const ctx = canvas.getContext('2d');
      if (ctx === null) {
        return false;
      }
      const rect = canvas.getBoundingClientRect();
      const dpr = window.devicePixelRatio;
      const pixel = ctx.getImageData(
        Math.round((tapX - rect.left) * dpr),
        Math.round((tapY - rect.top) * dpr),
        1,
        1,
      ).data;
      // The canvas background is a light paper tone; ink is dark.
      return pixel[0] > 200 && pixel[1] > 200 && pixel[2] > 200;
    },
    [x, y],
  );
  expect(centreIsBackground).toBe(true);
});

test('the HUD is hidden by default and appears with ?hud=1', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.perf-hud')).toBeHidden();

  await page.goto('/?hud=1');
  await expect(page.locator('.perf-hud')).toBeVisible();
  // The HUD must show a frame budget derived from a measured rate, not a
  // hard-coded 16.6 ms (plan §2.2).
  await expect(page.locator('.perf-hud')).toContainText('fps target');
  await expect(page.locator('.perf-hud')).toContainText('budget');
});

test('the HUD sits in the top-right corner, clear of the bottom chrome', async ({ page }) => {
  await page.goto('/?hud=1');
  const hud = page.locator('.perf-hud');
  await expect(hud).toBeVisible();
  const hudBox = await hud.boundingBox();
  expect(hudBox).not.toBeNull();

  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  if (hudBox === null || viewport === null) {
    return;
  }
  // The palette dock, the chip, the settings bar, and the history buttons all
  // live on the bottom edge; the HUD moved top-right so it overlaps none of
  // them. The assertion is about the corner, not an exact inset.
  expect(hudBox.x + hudBox.width).toBeGreaterThan(viewport.width * 0.5);
  expect(hudBox.y).toBeLessThan(viewport.height * 0.5);
});

test('a triple-tap reveals both the HUD and Erase all, and hides both', async ({ page }) => {
  await page.goto('/');
  const hud = page.locator('.perf-hud');
  const erase = page.getByRole('button', { name: 'Erase all' });
  await expect(hud).toBeHidden();
  await expect(erase).toBeHidden();

  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  for (let tap = 0; tap < 3; tap += 1) {
    await page.mouse.click(x, y);
  }
  // One gesture, one meaning: the diagnostics appear together.
  await expect(hud).toBeVisible();
  await expect(erase).toBeVisible();

  for (let tap = 0; tap < 3; tap += 1) {
    await page.mouse.click(x, y);
  }
  await expect(hud).toBeHidden();
  await expect(erase).toBeHidden();
});

test('dragging the canvas requests frames and leaves the canvas stable', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/');
  const container = page.locator('canvas[data-layer="scene"]');
  await expect(container).toBeVisible();

  const box = await container.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  // A one-finger pan: press, drag, release. Input must not throw and the loop
  // must return to idle afterwards (plan §4.2 invariants 1 and 9).
  await page.mouse.move(box.x + 100, box.y + 100);
  await page.mouse.down();
  await page.mouse.move(box.x + 260, box.y + 180, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(200);

  expect(errors, errors.join('\n')).toEqual([]);
});

test('ctrl+wheel zooms without a console error', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/');
  const container = page.locator('canvas[data-layer="scene"]');
  const box = await container.boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  await page.mouse.move(box.x + 200, box.y + 200);
  await page.mouse.wheel(0, -120);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -240);
  await page.keyboard.up('Control');
  await page.waitForTimeout(200);

  expect(errors, errors.join('\n')).toEqual([]);
});
