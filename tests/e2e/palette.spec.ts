import { expect, test, type Page } from '@playwright/test';

/**
 * The colour tray, end to end (plan §7.6, M2-11).
 *
 * These assert the product promise — one tap changes the ink, with no dialog —
 * and that the tray is a real, named, keyboard-reachable control rather than a
 * bitmap. The exact-hex assertion is deliberate: a style stores the resolved
 * swatch value, so a stroke drawn in Sun must rasterize to Sun's hex.
 */

interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

/** Counts scene-canvas pixels within `tolerance` of a colour, per channel. */
async function pixelsNear(page: Page, target: Rgb, tolerance: number): Promise<number> {
  return page.evaluate(
    ({ colour, limit }) => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="scene"]');
      if (canvas === null) {
        throw new Error('scene canvas missing');
      }
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx === null) {
        throw new Error('scene context missing');
      }
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let count = 0;
      for (let index = 0; index < data.length; index += 4) {
        const r = data[index] ?? 0;
        const g = data[index + 1] ?? 0;
        const b = data[index + 2] ?? 0;
        if (
          Math.abs(r - colour.r) <= limit &&
          Math.abs(g - colour.g) <= limit &&
          Math.abs(b - colour.b) <= limit
        ) {
          count += 1;
        }
      }
      return count;
    },
    { colour: target, limit: tolerance },
  );
}

test('the palette is visible with eighteen one-tap swatches', async ({ page }) => {
  await page.goto('/');
  const tray = page.getByRole('toolbar', { name: 'Colour palette' });
  await expect(tray).toBeVisible();
  await expect(tray.getByRole('button')).toHaveCount(18);
  // A fresh install starts on Black (plan §7.6), and it is marked selected.
  await expect(tray.getByRole('button', { name: 'Black' })).toHaveAttribute('aria-pressed', 'true');
});

test('tapping a swatch makes the next stroke that colour', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });

  await page.goto('/');
  const tray = page.getByRole('toolbar', { name: 'Colour palette' });
  const sun = tray.getByRole('button', { name: 'Sun' });
  await sun.click();
  await expect(sun).toHaveAttribute('aria-pressed', 'true');
  await expect(tray.getByRole('button', { name: 'Black' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );

  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  // Draw above the tray so the tray does not sit over the stroke.
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height * 0.3;
  await page.mouse.move(cx - 100, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 100, cy, { steps: 20 });
  await page.mouse.up();

  // Sun is #F5C518. The committed polygon is filled with that resolved hex.
  await expect
    .poll(async () => pixelsNear(page, { r: 0xf5, g: 0xc5, b: 0x18 }, 8), {
      timeout: 4000,
      intervals: [50, 100, 200],
    })
    .toBeGreaterThan(50);

  expect(errors, errors.join('\n')).toEqual([]);
});

test('number keys pick palette colours', async ({ page }) => {
  await page.goto('/');
  const tray = page.getByRole('toolbar', { name: 'Colour palette' });
  await page.locator('#app > div[tabindex="0"]').focus();

  // Curated order: 1 Smoke · 2 Ink Blue · 3 Sun · …; 0 is Black.
  await page.keyboard.press('3');
  await expect(tray.getByRole('button', { name: 'Sun' })).toHaveAttribute('aria-pressed', 'true');

  await page.keyboard.press('0');
  await expect(tray.getByRole('button', { name: 'Black' })).toHaveAttribute('aria-pressed', 'true');
});

test('the tray becomes a left rail in landscape and says so to a screen reader', async ({
  page,
}) => {
  // Plan §7.6: "Bottom dock in portrait, left rail in landscape on iPad".
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/');
  const tray = page.getByRole('toolbar', { name: 'Colour palette' });
  await expect(tray).toBeVisible();
  await expect(tray).toHaveAttribute('aria-orientation', 'vertical');

  const box = await tray.boundingBox();
  const viewport = page.viewportSize();
  expect(box).not.toBeNull();
  expect(viewport).not.toBeNull();
  if (box === null || viewport === null) {
    return;
  }
  // Left edge, vertically centred: the rail sits where a thumb reaches when the
  // tablet is held sideways, not at the foot.
  expect(box.x).toBeLessThan(60);
  const boxCentreY = box.y + box.height / 2;
  expect(Math.abs(boxCentreY - viewport.height / 2)).toBeLessThan(40);
  // Two columns of nine, taller than it is wide.
  expect(box.height).toBeGreaterThan(box.width);
  // Every swatch is still a 48 pt target.
  for (const swatch of await tray.getByRole('button').all()) {
    const swatchBox = await swatch.boundingBox();
    expect(swatchBox?.width ?? 0).toBeGreaterThanOrEqual(48);
    expect(swatchBox?.height ?? 0).toBeGreaterThanOrEqual(48);
  }
});

test('the tray returns to a bottom dock in portrait', async ({ page }) => {
  await page.setViewportSize({ width: 834, height: 1194 });
  await page.goto('/');
  const tray = page.getByRole('toolbar', { name: 'Colour palette' });
  await expect(tray).toHaveAttribute('aria-orientation', 'horizontal');
  const box = await tray.boundingBox();
  const viewport = page.viewportSize();
  if (box === null || viewport === null) {
    return;
  }
  // Flush with the bottom of the viewport, not the left edge.
  expect(box.y + box.height).toBeGreaterThan(viewport.height - 40);
});
