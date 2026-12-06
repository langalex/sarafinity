import { expect, test, type Page } from '@playwright/test';

/**
 * Tool settings, the shade sheet, and per-tool persistence (plan §7.6, M2-12,
 * M2-14).
 *
 * The product rules under test are the ones a unit test cannot see: the sheet is
 * *behind the current-colour chip*, a sheet tap is one tap to a new ink colour,
 * the recents row appears only after a shade is used, and the size controls edit
 * the **active tool** and survive a reload. The size is shown as a circle drawn
 * at the tool's true width, not a pixel number, and there is no opacity slider:
 * the preset owns opacity.
 *
 * Where a colour assertion is needed, it reads the actual scene canvas rather
 * than the settings object: the contract is "the next stroke is that colour",
 * not "a number changed".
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

/** Draws one horizontal stroke in the upper part of the canvas, clear of chrome. */
async function drawStroke(page: Page, yFraction = 0.3): Promise<void> {
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height * yFraction;
  await page.mouse.move(cx - 100, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 100, cy, { steps: 20 });
  await page.mouse.up();
}

test('the current-colour chip opens a shade sheet for the active colour', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });

  await page.goto('/');
  const tray = page.getByRole('toolbar', { name: 'Colour palette' });
  const chip = page.getByRole('button', { name: /Current colour/ });
  await expect(chip).toBeVisible();

  // Choose Ocean first, so the sheet must be Ocean's — derived, not fixed.
  await tray.getByRole('button', { name: 'Ocean' }).click();
  await chip.click();

  const sheet = page.getByRole('dialog', { name: /^Shades/ });
  await expect(sheet).toBeVisible();
  // Five tints and five shades. A tint/shade swatch's accessible name is
  // "<base name>, tint 1" and so on. There is no grayscale row: blacks and
  // greys are already in the palette.
  await expect(sheet.getByRole('button', { name: /tint/ })).toHaveCount(5);
  await expect(sheet.getByRole('button', { name: /shade/ })).toHaveCount(5);
  await expect(sheet.getByRole('button', { name: /grey/ })).toHaveCount(0);
  // The recents row does not exist until a shade is used.
  await expect(page.getByRole('group', { name: 'Recent colours' })).toHaveCount(0);

  expect(errors, errors.join('\n')).toEqual([]);
});

test('a shade tap changes the next stroke and closes the sheet', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });

  await page.goto('/');
  await page
    .getByRole('toolbar', { name: 'Colour palette' })
    .getByRole('button', { name: 'Ocean' })
    .click();
  await page.getByRole('button', { name: /Current colour/ }).click();

  const sheet = page.getByRole('dialog', { name: /^Shades/ });
  const swatch = sheet.getByRole('button', { name: /tint/ }).first();
  const chosen = await swatch.getAttribute('data-shade-hex');
  expect(chosen).toMatch(/^#[0-9A-F]{6}$/);
  await swatch.click();
  await expect(sheet).toBeHidden();

  // The chip shows the chosen colour...
  await expect(page.getByRole('button', { name: /Current colour/ })).toBeVisible();
  const chipBackground = await page
    .getByRole('button', { name: /Current colour/ })
    .evaluate(
      (element) =>
        getComputedStyle(element.querySelector('.current-colour-chip-disc') ?? element)
          .backgroundColor,
    );
  const expectedRgb = hexToRgbStyle(chosen ?? '#000000');
  expect(chipBackground).toBe(expectedRgb);

  // ...and a stroke now rasterizes to it, which is the promise that matters.
  await drawStroke(page);
  const rgb = hexToRgb(chosen ?? '#000000');
  await expect
    .poll(async () => pixelsNear(page, rgb, 8), { timeout: 4000, intervals: [50, 100, 200] })
    .toBeGreaterThan(50);

  expect(errors, errors.join('\n')).toEqual([]);
});

test('the recents row appears after a shade and brings back that colour', async ({ page }) => {
  await page.goto('/');
  await page
    .getByRole('toolbar', { name: 'Colour palette' })
    .getByRole('button', { name: 'Ocean' })
    .click();
  await page.getByRole('button', { name: /Current colour/ }).click();
  const tint = page
    .getByRole('dialog', { name: /^Shades/ })
    .getByRole('button', { name: /tint/ })
    .first();
  const chosen = await tint.getAttribute('data-shade-hex');
  await tint.click();
  // The sheet closes on a choice; the recents row lives inside it, so reopen.
  await page.getByRole('button', { name: /Current colour/ }).click();

  const recents = page.getByRole('group', { name: 'Recent colours' });
  await expect(recents).toBeVisible();
  const entry = recents.getByRole('button', { name: 'Recent colour 1' });
  await expect(entry).toHaveAttribute('data-recent-hex', chosen ?? '');

  // Close, pick another palette colour, reopen, then the recent restores it.
  await page.keyboard.press('Escape');
  await page
    .getByRole('toolbar', { name: 'Colour palette' })
    .getByRole('button', { name: 'Lava' })
    .click();
  await page.getByRole('button', { name: /Current colour/ }).click();
  await page
    .getByRole('group', { name: 'Recent colours' })
    .getByRole('button', { name: 'Recent colour 1' })
    .click();
  const chipBackground = await page
    .getByRole('button', { name: /Current colour/ })
    .evaluate(
      (element) =>
        getComputedStyle(element.querySelector('.current-colour-chip-disc') ?? element)
          .backgroundColor,
    );
  expect(chipBackground).toBe(hexToRgbStyle(chosen ?? '#000000'));
});

test('the size control is a named slider whose circle matches the drawn width', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });

  await page.goto('/');
  const size = page.getByRole('slider', { name: 'Size' });
  await expect(size).toBeVisible();
  // The number is hidden as a visible readout, but not from assistive tech: the
  // slider announces the exact width it used to show.
  await expect(size).toHaveAttribute('aria-valuetext', /\d+(\.\d+)? px/);

  // A 30 px setting draws a 30 px mark, and the preview circle is that same
  // width: the control shows the size instead of describing it.
  await size.fill('30');
  await expect(size).toHaveAttribute('aria-valuetext', '30 px');
  const circle = page.locator('.tool-settings-preview-disc');
  await expect(circle).toBeVisible();
  const circleBox = await circle.boundingBox();
  expect(circleBox).not.toBeNull();
  if (circleBox === null) {
    return;
  }
  expect(circleBox.width).toBeCloseTo(30, 0);

  // The same holds at the tiny end: a 1 px setting is a 1 px disc, not a
  // legible-but-larger stand-in, so the control never overstates the mark.
  await size.fill('1');
  await expect(size).toHaveAttribute('aria-valuetext', '1 px');
  const hairline = await circle.boundingBox();
  expect(hairline).not.toBeNull();
  if (hairline === null) {
    return;
  }
  expect(hairline.width).toBeCloseTo(1, 0);

  await size.fill('30');
  await drawStroke(page);
  // Poll the read, not a captured value: the tile rasterizes on a later frame.
  await expect
    .poll(async () => pixelsNear(page, { r: 0x1a, g: 0x1a, b: 0x1a }, 8), {
      timeout: 4000,
      intervals: [50, 100, 200],
    })
    .toBeGreaterThan(200);

  expect(errors, errors.join('\n')).toEqual([]);
});

test('the bar has no opacity slider; opacity follows the preset', async ({ page }) => {
  await page.goto('/');
  // Plan §7.6 keeps opacity a tool setting, but the everyday control is the
  // preset. A second percentage slider asked a child to reason about a number.
  await expect(page.getByRole('slider', { name: 'Opacity' })).toHaveCount(0);
  // The marker preset still paints at its own 0.4 opacity; the circle previews
  // it, so choosing a preset is still one tap rather than a preset plus a slider.
  await page.getByRole('button', { name: 'Marker', exact: true }).click();
  const opacity = await page
    .locator('.tool-settings-preview-disc')
    .evaluate((element) => getComputedStyle(element).opacity);
  expect(Number(opacity)).toBeCloseTo(0.4, 1);
});

test('the settings bar keeps its height across every size', async ({ page }) => {
  await page.goto('/');
  const bar = page.getByRole('group', { name: 'Tool settings' });
  const size = page.getByRole('slider', { name: 'Size' });

  // The preview circle's slot reserves the largest size (64 px), so dragging the
  // slider from a hairline to a fat marker cannot make the bar jump (M2-14).
  await size.fill('0.5');
  const resting = await bar.boundingBox();
  expect(resting).not.toBeNull();

  await size.fill('64');
  const largest = await bar.boundingBox();
  expect(largest).not.toBeNull();
  if (resting === null || largest === null) {
    return;
  }
  expect(largest.height).toBe(resting.height);
  expect(largest.width).toBe(resting.width);
});

test('tool settings persist per tool across a reload', async ({ page }) => {
  await page.goto('/');
  const tray = page.getByRole('toolbar', { name: 'Colour palette' });

  // Pen: Sun at a wide size. Eraser: a different colour and size.
  await tray.getByRole('button', { name: 'Sun' }).click();
  await page.getByRole('slider', { name: 'Size' }).fill('14');
  await page.locator('#app > div[tabindex]').focus();
  await page.keyboard.press('e');
  await expect(page.getByRole('slider', { name: 'Size' })).toHaveValue('3');
  await page.getByRole('slider', { name: 'Size' }).fill('20');

  await page.reload();

  // Reload lands on the eraser, because that is the tool that was active.
  await expect(page.getByRole('slider', { name: 'Size' })).toHaveValue('20');
  await page.locator('#app > div[tabindex]').focus();
  await page.keyboard.press('p');

  // The pen kept its own colour and size; it did not follow the eraser.
  await expect(page.getByRole('slider', { name: 'Size' })).toHaveValue('14');
  await expect(tray.getByRole('button', { name: 'Sun' })).toHaveAttribute('aria-pressed', 'true');
});

test('the marker preset paints a translucent stroke yet keeps the exact colour', async ({
  page,
}) => {
  await page.goto('/');
  await page
    .getByRole('toolbar', { name: 'Colour palette' })
    .getByRole('button', { name: 'Ocean' })
    .click();
  await page.getByRole('button', { name: 'Marker', exact: true }).click();
  await page.getByRole('slider', { name: 'Size' }).fill('24');
  await drawStroke(page);

  // The marker paints Ocean (#2B6CB0) at 40% over white paper: 0.4 × channel +
  // 0.6 × 255, rounded, is (170, 196, 223) in 8-bit sRGB. The multiply blend
  // darkens only overlapping passes, so a single stroke composites to this.
  // If opacity had been baked into a lighter colour instead, the pixels would
  // not land on this value, and if it had been dropped they would be
  // full-strength Ocean.
  const composited = { r: 170, g: 196, b: 223 };
  await expect
    .poll(async () => pixelsNear(page, composited, 4), {
      timeout: 4000,
      intervals: [50, 100, 200],
    })
    .toBeGreaterThan(200);
  // And it is not full-strength Ocean.
  await expect
    .poll(async () => pixelsNear(page, { r: 0x2b, g: 0x6c, b: 0xb0 }, 6), {
      timeout: 4000,
      intervals: [50, 100, 200],
    })
    .toBeLessThan(50);
});

test('the eraser size slider changes the eraser reach', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      errors.push(message.text());
    }
  });

  await page.goto('/');
  // A thin stroke at the top, well clear of the chrome.
  await page.getByRole('slider', { name: 'Size' }).fill('2');
  await drawStroke(page, 0.25);
  await page.locator('#app > div[tabindex]').focus();
  await page.keyboard.press('e');

  // With a tiny eraser, a single tap beside the stroke misses it.
  await page.getByRole('slider', { name: 'Size' }).fill('2');
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height * 0.25;
  await page.mouse.click(cx, cy + 30);
  await page.waitForTimeout(300);
  await expect
    .poll(async () => pixelsNear(page, { r: 0x1a, g: 0x1a, b: 0x1a }, 8), {
      timeout: 3000,
      intervals: [50, 100, 200],
    })
    .toBeGreaterThan(20);

  // With a large eraser the same tap reaches the ink and removes the stroke.
  await page.getByRole('slider', { name: 'Size' }).fill('64');
  await page.mouse.click(cx, cy + 30);
  await expect
    .poll(async () => pixelsNear(page, { r: 0x1a, g: 0x1a, b: 0x1a }, 8), {
      timeout: 4000,
      intervals: [50, 100, 200],
    })
    .toBeLessThan(5);

  expect(errors, errors.join('\n')).toEqual([]);
});

test('the preset buttons change the next stroke and show the selection', async ({ page }) => {
  await page.goto('/');
  // Exact name match: "Ink" alone also matches the palette's "Ink Blue".
  const ink = page.getByRole('button', { name: 'Ink', exact: true });
  const marker = page.getByRole('button', { name: 'Marker', exact: true });
  await expect(ink).toHaveAttribute('aria-pressed', 'true');
  await expect(marker).toHaveAttribute('aria-pressed', 'false');

  await marker.click();
  await expect(marker).toHaveAttribute('aria-pressed', 'true');
  await expect(ink).toHaveAttribute('aria-pressed', 'false');

  // The marker is a 0.4-opacity multiply. With no opacity slider, the preview
  // circle is where that shows: choosing a preset is one tap, and the circle
  // fades with it.
  const opacity = await page
    .locator('.tool-settings-preview-disc')
    .evaluate((element) => getComputedStyle(element).opacity);
  expect(Number(opacity)).toBeCloseTo(0.4, 1);
});

test('a palette shortcut while the sheet is open updates the ink and dismisses', async ({
  page,
}) => {
  await page.goto('/');
  const tray = page.getByRole('toolbar', { name: 'Colour palette' });
  await page.getByRole('button', { name: /Current colour/ }).click();
  const sheet = page.getByRole('dialog', { name: /^Shades/ });
  await expect(sheet).toBeVisible();

  // "3" is Sun. The shortcut must both take effect and close a sheet that would
  // otherwise show shades of the old hue.
  await page.locator('#app > div[tabindex]').focus();
  await page.keyboard.press('3');
  await expect(sheet).toBeHidden();
  await expect(tray.getByRole('button', { name: 'Sun' })).toHaveAttribute('aria-pressed', 'true');
});

test('the shade sheet dismisses with Escape and with a tap on the paper', async ({ page }) => {
  await page.goto('/');
  const chip = page.getByRole('button', { name: /Current colour/ });
  const sheet = page.getByRole('dialog', { name: /^Shades/ });

  await chip.click();
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  // Focus returns to the chip, so a keyboard user is not dropped at the top.
  await expect(chip).toBeFocused();

  await chip.click();
  await expect(sheet).toBeVisible();
  // A tap on the paper away from the sheet dismisses it.
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return;
  }
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.2);
  await expect(sheet).toBeHidden();
});

/** Parses `#rrggbb` into an rgb triple. */
function hexToRgb(hex: string): Rgb {
  return {
    r: Number.parseInt(hex.slice(1, 3), 16),
    g: Number.parseInt(hex.slice(3, 5), 16),
    b: Number.parseInt(hex.slice(5, 7), 16),
  };
}

/** The CSS colour string a browser reports for a hex background. */
function hexToRgbStyle(hex: string): string {
  const rgb = hexToRgb(hex);
  return `rgb(${String(rgb.r)}, ${String(rgb.g)}, ${String(rgb.b)})`;
}
