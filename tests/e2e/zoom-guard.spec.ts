import { expect, test, type Page } from '@playwright/test';

/**
 * Browser zoom must never take over the app (plan §8.1, §8.3).
 *
 * The drawing canvas already declares `touch-action: none`, but the chrome sits
 * outside it: pinching on the palette tray used to zoom the whole page, which
 * leaves the fixed-position UI cropped and the canvas misaligned. These tests
 * pin the app-wide guard rather than one element's CSS: a two-finger touch move
 * must be cancelled, Safari's gesture events must be cancelled, and ctrl/⌘ zoom
 * shortcuts must be claimed so the page scale cannot change behind the canvas.
 */

/** Opens the drawing app and waits for the chrome the gesture tests touch. */
async function openApp(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('toolbar', { name: 'Colour palette' })).toBeVisible();
}

test('the viewport is declared not user-scalable', async ({ page }) => {
  await openApp(page);
  const content = await page.locator('meta[name="viewport"]').getAttribute('content');
  expect(content).toContain('maximum-scale=1');
  expect(content).toContain('user-scalable=no');
  // Pinch-zoom is the gesture Safari ignores `user-scalable=no` for, so the
  // document baseline must also disallow it. `pan-x pan-y` keeps scrolling but
  // drops the pinch-zoom permission `manipulation` grants.
  const bodyTouchAction = await page.evaluate(
    (): string => getComputedStyle(document.body).touchAction,
  );
  expect(bodyTouchAction).toBe('pan-x pan-y');
});

test('the gallery route is guarded too', async ({ page }) => {
  // The guard belongs to the composition root, not the drawing variant: a
  // pinch on the gallery's scrolling list must not zoom the page either.
  await page.goto('/?view=gallery');
  await expect(page.locator('.gallery-screen')).toBeVisible();
  const prevented = await page.evaluate(
    (): boolean =>
      !document.dispatchEvent(new Event('gesturestart', { bubbles: true, cancelable: true })),
  );
  expect(prevented).toBe(true);
});

test('a pinch over the palette is cancelled before the browser can zoom', async ({ page }) => {
  await openApp(page);
  const result = await page.evaluate(
    (): { readonly touchAction: string; readonly prevented: boolean } => {
      const tray = document.querySelector<HTMLElement>('.palette-tray');
      if (tray === null) {
        throw new Error('palette tray missing');
      }
      const touches = [
        new Touch({ identifier: 1, target: tray, clientX: 10, clientY: 10 }),
        new Touch({ identifier: 2, target: tray, clientX: 60, clientY: 10 }),
      ];
      return {
        touchAction: getComputedStyle(tray).touchAction,
        // `dispatchEvent` returns false when a listener called preventDefault.
        prevented: !tray.dispatchEvent(
          new TouchEvent('touchmove', {
            bubbles: true,
            cancelable: true,
            touches,
            targetTouches: touches,
            changedTouches: touches,
          }),
        ),
      };
    },
  );
  // The tray used to say `manipulation`, which permits pinch-zoom.
  expect(result.touchAction).toBe('pan-x pan-y');
  expect(result.prevented).toBe(true);
});

test('a single-finger touch move is not cancelled, so the UI still scrolls', async ({ page }) => {
  await openApp(page);
  const prevented = await page.evaluate((): boolean => {
    const tray = document.querySelector<HTMLElement>('.palette-tray');
    if (tray === null) {
      throw new Error('palette tray missing');
    }
    const touches = [new Touch({ identifier: 1, target: tray, clientX: 10, clientY: 10 })];
    return !tray.dispatchEvent(
      new TouchEvent('touchmove', {
        bubbles: true,
        cancelable: true,
        touches,
        targetTouches: touches,
        changedTouches: touches,
      }),
    );
  });
  expect(prevented).toBe(false);
});

test('Safari gesture events are cancelled', async ({ page }) => {
  await openApp(page);
  const prevented = await page.evaluate(
    (): boolean =>
      !document.dispatchEvent(new Event('gesturestart', { bubbles: true, cancelable: true })),
  );
  expect(prevented).toBe(true);
});

test('ctrl+wheel over the palette does not zoom the page', async ({ page }) => {
  await openApp(page);
  const outcomes = await page.evaluate(
    (): { readonly withCtrl: boolean; readonly plain: boolean } => {
      const tray = document.querySelector<HTMLElement>('.palette-tray');
      if (tray === null) {
        throw new Error('palette tray missing');
      }
      const dispatch = (ctrlKey: boolean): boolean =>
        !tray.dispatchEvent(
          new WheelEvent('wheel', {
            bubbles: true,
            cancelable: true,
            ctrlKey,
            deltaY: -10,
          }),
        );
      return { withCtrl: dispatch(true), plain: dispatch(false) };
    },
  );
  expect(outcomes.withCtrl).toBe(true);
  // A plain wheel must stay available (the tray scrolls in landscape).
  expect(outcomes.plain).toBe(false);
});

test('browser keyboard zoom shortcuts are claimed', async ({ page }) => {
  await openApp(page);
  const prevented = await page.evaluate((): Readonly<Record<string, boolean>> => {
    const dispatch = (key: string, ctrlKey: boolean): boolean =>
      !document.dispatchEvent(
        new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true, cancelable: true }),
      );
    return {
      zoomIn: dispatch('=', true),
      zoomOut: dispatch('-', true),
      reset: dispatch('0', true),
      // The app's own unmodified zoom shortcuts must still work.
      appZoomIn: dispatch('=', false),
    };
  });
  expect(prevented.zoomIn).toBe(true);
  expect(prevented.zoomOut).toBe(true);
  expect(prevented.reset).toBe(true);
  expect(prevented.appZoomIn).toBe(false);
});
