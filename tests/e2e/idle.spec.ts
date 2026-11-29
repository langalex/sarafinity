import { expect, test, type Page } from '@playwright/test';

/**
 * Plan §4.2 invariant 9: **rAF stops when idle.**
 *
 * This is the invariant most likely to rot silently — nothing looks broken when
 * a drawing app renders at 120 Hz forever, it just drains the battery and heats
 * the device until ProMotion throttles. So it gets an automated test rather than
 * a note in a doc.
 *
 * The measurement wraps `requestAnimationFrame` before the app boots and counts
 * callbacks over a window well after the refresh-rate sample (30 frames) has
 * finished.
 */

test('the frame loop stops once the document is idle', async ({ page }) => {
  await page.addInitScript(() => {
    // A plain global with no type assertion: the test reads it through
    // `page.evaluate`, which is untyped boundary data anyway (AGENTS.md §3).
    const rafState = { frames: 0 };
    const original = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
      rafState.frames += 1;
      return original(callback);
    };
    Reflect.set(window, '__frameCount', rafState);
  });

  await page.goto('/');
  await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();

  const readFrames = async (): Promise<number> => readFrameCount(page);

  // Let the boot-time refresh sample (30 frames) and the first tile fill finish.
  await page.waitForTimeout(600);
  const afterBoot = await readFrames();
  expect(afterBoot).toBeGreaterThan(0);

  // Nothing is dirty now. Over the next second the loop must schedule nothing.
  await page.waitForTimeout(1000);
  const afterIdle = await readFrames();
  expect(afterIdle - afterBoot).toBe(0);
});

test('input wakes the loop and it goes back to sleep', async ({ page }) => {
  await page.addInitScript(() => {
    // A plain global with no type assertion: the test reads it through
    // `page.evaluate`, which is untyped boundary data anyway (AGENTS.md §3).
    const rafState = { frames: 0 };
    const original = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
      rafState.frames += 1;
      return original(callback);
    };
    Reflect.set(window, '__frameCount', rafState);
  });

  await page.goto('/');
  await page.waitForTimeout(600);
  const readFrames = async (): Promise<number> => readFrameCount(page);

  const beforeDrag = await readFrames();
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  await page.mouse.move(box.x + 120, box.y + 120);
  await page.mouse.down();
  await page.mouse.move(box.x + 300, box.y + 240, { steps: 12 });
  await page.mouse.up();

  await page.waitForTimeout(300);
  const duringDrag = await readFrames();
  expect(duringDrag).toBeGreaterThan(beforeDrag);

  // And it settles again: no permanent loop left behind by the gesture.
  await page.waitForTimeout(600);
  const settled = await readFrames();
  await page.waitForTimeout(600);
  const stillSettled = await readFrames();
  expect(stillSettled - settled).toBe(0);
});

/**
 * Reads the injected frame counter.
 *
 * The page-side closure declares its own return type, so this crosses the
 * boundary as `number` with no cast or `any` on either side (AGENTS.md §3).
 */
async function readFrameCount(page: Page): Promise<number> {
  return page.evaluate((): number => {
    const counter: unknown = Reflect.get(window, '__frameCount');
    if (typeof counter !== 'object' || counter === null) {
      throw new Error('frame counter was not installed');
    }
    const frames: unknown = Reflect.get(counter, 'frames');
    if (typeof frames !== 'number') {
      throw new Error('frame counter is not a number');
    }
    return frames;
  });
}
