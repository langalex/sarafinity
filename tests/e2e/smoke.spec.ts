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
