import { expect, test, type CDPSession, type Page } from '@playwright/test';

/**
 * Multi-touch gestures on the real canvas (plan §8.2, M1-3/M2-4).
 *
 * The unit tests prove the recognizer and the router in isolation. These prove
 * the wiring: that a two-finger drag on the canvas actually moves the document,
 * that a pinch actually zooms, and that a mouse hover does neither. A correct
 * module can still leave the canvas frozen if an arbitration rule downstream
 * swallows the camera update — which is exactly what happened before this suite
 * existed: the router voided the stroke when the second finger landed, but then
 * also reported every later move as tool input, so the camera never saw a pan or
 * a scale.
 *
 * Touch is dispatched through CDP's `Input.dispatchTouchEvent`, which produces
 * genuine multi-touch pointer events with distinct pointer ids — Playwright's
 * mouse API cannot. The suite runs in the default (drawing) app, where the
 * arbitration rules are the strictest.
 */

/**
 * Reads the camera zoom from the perf HUD.
 *
 * The HUD is the app's own readout, so this asserts the camera the renderer is
 * using rather than a test-only hook.
 */
async function readZoom(page: Page): Promise<number> {
  const text = await page.locator('.perf-hud').innerText();
  const match = /zoom ([\d.]+)/.exec(text);
  if (match?.[1] === undefined) {
    throw new Error(`zoom not found in HUD: ${text}`);
  }
  return Number.parseFloat(match[1]);
}

/**
 * The horizontal centre of the dark ink on the scene canvas, in device pixels.
 *
 * Returns `NaN` when the canvas is still blank. The callers poll this while the
 * budgeted rasterizer fills tiles, and `expect.poll` retries a failed assertion
 * but not a thrown error — a bare throw would fail the first attempt.
 */
async function inkCentreX(page: Page): Promise<number> {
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
    let sum = 0;
    let count = 0;
    for (let index = 0; index < data.length; index += 4) {
      const nearBackground =
        (data[index] ?? 0) > 250 && (data[index + 1] ?? 0) > 250 && (data[index + 2] ?? 0) > 250;
      if (!nearBackground) {
        sum += (index / 4) % canvas.width;
        count += 1;
      }
    }
    if (count === 0) {
      return Number.NaN;
    }
    return sum / count;
  });
}

/** Opens the app and waits out the boot frame sample. */
async function openApp(page: Page): Promise<void> {
  await page.goto('/?hud=1');
  await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();
  await expect(page.locator('.perf-hud')).toContainText('camera');
}

/** Draws one committed stroke across the canvas centre. */
async function drawStroke(page: Page): Promise<void> {
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  if (box === null) {
    throw new Error('scene canvas has no box');
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx - 150, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 150, cy, { steps: 20 });
  await page.mouse.up();
  // `NaN > 0` is false, so the poll retries until the committed tile rasterizes.
  await expect.poll(async () => inkCentreX(page), { timeout: 4000 }).toBeGreaterThan(0);
}

/** Dispatches one CDP touch phase with the given points. */
async function dispatchTouch(
  cdp: CDPSession,
  type: 'touchStart' | 'touchMove' | 'touchEnd',
  points: readonly { readonly x: number; readonly y: number }[],
): Promise<void> {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map((point) => ({ x: point.x, y: point.y })),
  });
}

test('a mouse hover over the canvas pans nothing', async ({ page }) => {
  await openApp(page);
  await drawStroke(page);
  const before = await inkCentreX(page);

  // No button is held. The document must not follow the cursor: hover is not a
  // drag, and a hovering Apple Pencil produces the same events.
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  if (box === null) {
    throw new Error('scene canvas has no box');
  }
  await page.mouse.move(box.x + box.width / 2 + 200, box.y + box.height / 2, { steps: 8 });
  await page.waitForTimeout(300);

  expect(await inkCentreX(page)).toBeCloseTo(before, 0);
});

test('a two-finger drag pans the document by the fingers’ movement', async ({ page }) => {
  await openApp(page);
  await drawStroke(page);
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  if (box === null) {
    throw new Error('scene canvas has no box');
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const zoomBefore = await readZoom(page);
  const before = await inkCentreX(page);
  // `inkCentreX` reads device pixels; the fingers move in CSS pixels.
  const dpr = await page.evaluate((): number => window.devicePixelRatio);

  const cdp = await page.context().newCDPSession(page);
  await dispatchTouch(cdp, 'touchStart', [
    { x: cx - 100, y: cy },
    { x: cx + 100, y: cy },
  ]);
  // Both fingers travel 120 px right together. The gap never changes, so this is
  // a pure pan: the document must move by exactly that distance.
  for (let step = 1; step <= 10; step += 1) {
    await dispatchTouch(cdp, 'touchMove', [
      { x: cx - 100 + step * 12, y: cy },
      { x: cx + 100 + step * 12, y: cy },
    ]);
    await page.waitForTimeout(16);
  }
  await dispatchTouch(cdp, 'touchEnd', []);
  await page.waitForTimeout(300);

  // The ink moved right by 120 CSS px, and the zoom did not change.
  expect((await inkCentreX(page)) - before).toBeCloseTo(120 * dpr, -1);
  expect(await readZoom(page)).toBeCloseTo(zoomBefore, 2);
});

test('a two-finger pinch zooms the camera', async ({ page }) => {
  await openApp(page);
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  if (box === null) {
    throw new Error('scene canvas has no box');
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const zoomBefore = await readZoom(page);

  const cdp = await page.context().newCDPSession(page);
  await dispatchTouch(cdp, 'touchStart', [
    { x: cx - 60, y: cy },
    { x: cx + 60, y: cy },
  ]);
  // The fingers separate symmetrically, so this is a pure scale about the
  // midpoint. 60 -> 300 is a 5x separation.
  for (let step = 1; step <= 10; step += 1) {
    const half = 60 + step * 24;
    await dispatchTouch(cdp, 'touchMove', [
      { x: cx - half, y: cy },
      { x: cx + half, y: cy },
    ]);
    await page.waitForTimeout(16);
  }
  await dispatchTouch(cdp, 'touchEnd', []);
  await page.waitForTimeout(300);

  expect(await readZoom(page)).toBeGreaterThan(zoomBefore * 2);
});

/** One synthetic pointer event to deliver to the canvas container. */
interface SyntheticPointer {
  readonly type: 'pointerdown' | 'pointermove' | 'pointerup';
  readonly pointerId: number;
  readonly pointerType: 'pen' | 'touch';
  readonly xPx: number;
  readonly yPx: number;
}

/**
 * Dispatches a synthetic pointer event with an explicit pointer type.
 *
 * Playwright's mouse always reports `pointerType: 'mouse'`, and the palm rules
 * key on `'pen'`, so the only way to exercise the real arbitration is an
 * explicit event. Dispatching on the container is what the app listens to, so
 * the capture and routing paths run unchanged.
 */
async function dispatchPointer(page: Page, pointer: SyntheticPointer): Promise<void> {
  await page.evaluate((event) => {
    const container = document.querySelector<HTMLElement>('[data-layer="scene"]')?.parentElement;
    if (container === null || container === undefined) {
      throw new Error('canvas container missing');
    }
    container.dispatchEvent(
      new PointerEvent(event.type, {
        pointerId: event.pointerId,
        pointerType: event.pointerType,
        clientX: event.xPx,
        clientY: event.yPx,
        bubbles: true,
        buttons: event.type === 'pointerup' ? 0 : 1,
        isPrimary: true,
      }),
    );
  }, pointer);
}

/**
 * Writes a pen stroke while a palm rests on the glass and lifts again.
 *
 * The palm lands mid-stroke, moves, and lifts before the pen does. Both pointer
 * ids keep their own positions so the router can tell them apart.
 */
async function drawWithPalmDown(page: Page, cx: number, cy: number): Promise<void> {
  const events: readonly SyntheticPointer[] = [
    { type: 'pointerdown', pointerId: 1, pointerType: 'pen', xPx: cx - 150, yPx: cy },
    { type: 'pointermove', pointerId: 1, pointerType: 'pen', xPx: cx - 100, yPx: cy },
    // The palm lands mid-sentence. It must not void the stroke.
    { type: 'pointerdown', pointerId: 99, pointerType: 'touch', xPx: cx + 150, yPx: cy + 150 },
    { type: 'pointermove', pointerId: 1, pointerType: 'pen', xPx: cx + 100, yPx: cy },
    { type: 'pointermove', pointerId: 99, pointerType: 'touch', xPx: cx + 160, yPx: cy + 160 },
    { type: 'pointerup', pointerId: 1, pointerType: 'pen', xPx: cx + 150, yPx: cy },
    { type: 'pointerup', pointerId: 99, pointerType: 'touch', xPx: cx + 160, yPx: cy + 160 },
  ];
  for (const event of events) {
    await dispatchPointer(page, event);
  }
}

test('a palm landing mid-pen-stroke does not void the stroke', async ({ page }) => {
  await openApp(page);
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  if (box === null) {
    throw new Error('scene canvas has no box');
  }
  await drawWithPalmDown(page, box.x + box.width / 2, box.y + box.height / 2);

  // The stroke committed rather than being discarded.
  await expect.poll(async () => inkCentreX(page), { timeout: 4000 }).toBeGreaterThan(0);
});
