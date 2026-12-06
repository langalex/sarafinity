import { expect, test, type Page } from '@playwright/test';

/**
 * The pen-preset buttons and the calligraphic nib (M2-14, ADR 0019).
 *
 * The buttons show a glyph instead of a word, so the accessible name is the only
 * thing that still makes them usable to a screen reader, a voice user, and these
 * tests — it must survive the switch to icons. And the nib's whole feature is a
 * width that depends on the direction of travel, which no unit test can prove end
 * to end: the assertion reads the scene canvas, because "the thick line inks
 * more pixels" is the product contract, not "a factor changed".
 */

test('the preset buttons are icon-only but keep their accessible names', async ({ page }) => {
  await page.goto('/');
  // The bar shows a glyph instead of the word "Ink"/"Marker" (M2-14). The
  // accessible name is what still makes the button usable by a screen reader, a
  // voice tool, and these tests, so it must survive the switch to icons.
  for (const name of ['Ink', 'Pencil', 'Marker', 'Nib']) {
    const button = page.getByRole('button', { name, exact: true });
    await expect(button, `${name} button is missing`).toBeVisible();
    // A glyph, not a word: an SVG child and no text content.
    await expect(button.locator('svg')).toHaveCount(1);
    await expect(button).toHaveText('');
    // The glyph must actually *paint*: an SVG in the wrong namespace appends
    // fine and has correct HTML, but lays out at 0×0 and draws nothing (which is
    // how the icons first shipped invisible). Size and namespace are the check.
    const glyph = await button.locator('svg').evaluate((node) => ({
      width: node.getBoundingClientRect().width,
      height: node.getBoundingClientRect().height,
      isSvg: node instanceof SVGElement && node.namespaceURI === 'http://www.w3.org/2000/svg',
      // Each path is painted somehow: stroked (Lucide) or filled (the Phosphor
      // nib). A path with both `none` is invisible ink.
      paths: Array.from(node.querySelectorAll('path')).map((path) => {
        const style = getComputedStyle(path);
        return { stroke: style.stroke, fill: style.fill };
      }),
    }));
    expect(glyph.isSvg, `${name} glyph is not in the SVG namespace`).toBe(true);
    expect(glyph.width, `${name} glyph has no width`).toBeGreaterThan(0);
    expect(glyph.height, `${name} glyph has no height`).toBeGreaterThan(0);
    expect(glyph.paths.length, `${name} glyph has no paths`).toBeGreaterThan(0);
    for (const path of glyph.paths) {
      const painted = path.stroke !== 'none' || path.fill !== 'none';
      expect(painted, `${name} glyph path is neither stroked nor filled`).toBe(true);
    }
    // The target stays large enough to tap (48 pt, AGENTS.md §15).
    const box = await button.boundingBox();
    expect(box).not.toBeNull();
    if (box !== null) {
      expect(box.width).toBeGreaterThanOrEqual(48);
      expect(box.height).toBeGreaterThanOrEqual(48);
    }
    // Selection is still conveyed by `aria-pressed`, never by the icon alone.
    await expect(button).toHaveAttribute('aria-pressed', /true|false/);
  }
});

test('the nib preset draws a thinner line up/right than up/left', async ({ page }) => {
  // Up/right (thin) is (+x, −y) on the page; up/left is (−x, −y). Equal lengths
  // and equal sample density, so the inked pixel count is the width law's
  // signature. Each direction is measured on a fresh page so the strokes do not
  // overlap, and at a wide setting so the difference is many pixels, not AA.
  const thin = await inkedArea(page, 80, -80);
  const thick = await inkedArea(page, -80, -80);
  expect(thick, 'the nib did not draw a thicker up/left line').toBeGreaterThan(thin * 1.3);
});

test('the nib’s width is the same along the whole stroke, not just at one point', async ({
  page,
}) => {
  // A stroke whose vertices all get the same direction factor is uniformly wide;
  // one that alternates between facets and tips is visibly "janky" even though
  // its midpoint is the right width. So measure the *perpendicular* ink at two
  // points, a quarter and three-quarters along the line, and require them to
  // agree closely.
  const thin = await inkedWidths(page, 80, -80);
  const thick = await inkedWidths(page, -80, -80);
  const spread = (widths: readonly number[]): number => {
    const [a = 0, b = 0] = widths;
    return Math.abs(a - b) / Math.max(a, b, 1);
  };
  expect(spread(thin), `thin widths ${String(thin)} vary along the stroke`).toBeLessThan(0.25);
  expect(spread(thick), `thick widths ${String(thick)} vary along the stroke`).toBeLessThan(0.25);
});

/**
 * The nib stroke's width, in device pixels, at fractions `0.25` and `0.75` along
 * a `(dx, dy)` stroke drawn from the canvas centre.
 *
 * Samples the scene canvas along the line *perpendicular* to the stroke, so the
 * number is the stroke's width and not its length — the earlier count of all
 * inked pixels could not tell a uniformly wide line from a ragged one.
 */
async function inkedWidths(page: Page, dx: number, dy: number): Promise<readonly number[]> {
  const { cx, cy } = await drawNibStroke(page, dx, dy);
  const length = Math.hypot(dx, dy);
  const ux = dx / length;
  const uy = dy / length;
  return page.evaluate(
    ({ centreX, centreY, startX, startY, alongX, alongY }) => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="scene"]');
      const ctx = canvas?.getContext('2d', { willReadFrequently: true });
      if (canvas === null || ctx === null || ctx === undefined) {
        throw new Error('scene canvas missing');
      }
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const dpr = canvas.width / window.innerWidth;
      // The stroke's own axes: `along` is its length, `across` is its width.
      const acrossX = -alongY;
      const acrossY = alongX;
      const widthAt = (t: number): number => {
        const px = ((startX + alongX * t * length - centreX) * dpr) | 0;
        const py = ((startY + alongY * t * length - centreY) * dpr) | 0;
        let span = 0;
        for (let s = -60; s <= 60; s += 0.25) {
          const x = Math.round(px + acrossX * s * dpr);
          const y = Math.round(py + acrossY * s * dpr);
          if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) {
            continue;
          }
          if ((img.data[(y * canvas.width + x) * 4 + 3] ?? 0) > 40) {
            span += 0.25;
          }
        }
        return span;
      };
      return [widthAt(0.25), widthAt(0.75)];
    },
    {
      centreX: cx,
      centreY: cy,
      startX: cx,
      startY: cy,
      alongX: ux,
      alongY: uy,
    },
  );
}

/** Draws one straight nib stroke from the canvas centre and returns the centre. */
async function drawNibStroke(
  page: Page,
  dx: number,
  dy: number,
): Promise<{ readonly cx: number; readonly cy: number }> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Nib', exact: true }).click();
  await page.getByRole('slider', { name: 'Size' }).fill('40');
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    throw new Error('no canvas');
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const before = await inkCount(page);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx, cy + dy, { steps: 40 });
  await page.mouse.up();
  await expect
    .poll(async () => (await inkCount(page)) - before, { timeout: 4000, intervals: [50, 100] })
    .toBeGreaterThan(50);
  return { cx, cy };
}

/** Draws one straight nib stroke from the canvas centre and returns its inked pixels. */
async function inkedArea(page: Page, dx: number, dy: number): Promise<number> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Nib', exact: true }).click();
  await page.getByRole('slider', { name: 'Size' }).fill('24');
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return 0;
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  const before = await inkCount(page);
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx, cy + dy, { steps: 30 });
  await page.mouse.up();
  // The tile rasterizes on a later frame; poll until the new ink appears.
  await expect
    .poll(async () => (await inkCount(page)) - before, { timeout: 4000, intervals: [50, 100] })
    .toBeGreaterThan(50);
  return (await inkCount(page)) - before;
}

/** Counts scene-canvas pixels that are clearly inked (dark), not paper. */
async function inkCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="scene"]');
    const ctx = canvas?.getContext('2d', { willReadFrequently: true });
    if (canvas === null || ctx === null || ctx === undefined) {
      throw new Error('scene canvas missing');
    }
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let index = 0; index < data.length; index += 4) {
      const r = data[index] ?? 255;
      const g = data[index + 1] ?? 255;
      const b = data[index + 2] ?? 255;
      if (r < 120 && g < 120 && b < 120) {
        count += 1;
      }
    }
    return count;
  });
}

test('the nib’s width varies with direction while drawing, not only after release', async ({
  page,
}) => {
  // The report was that the stroke only showed its direction-dependent width once
  // the pen was lifted, because the overlay previewed a constant-width line. The
  // preview must be thin up/right and thick up/left *as it is drawn*.
  const thin = await previewWidthAcross(page, 120, -120);
  const thick = await previewWidthAcross(page, -120, -120);
  expect(thin, `overlay reported no ink (${String(thin)})`).toBeGreaterThan(0);
  expect(thick, `up/left preview ${String(thick)} vs up/right ${String(thin)}`).toBeGreaterThan(
    thin * 1.3,
  );
});

/**
 * The width the overlay paints while a stroke is still in progress.
 *
 * Reads the **overlay** canvas without lifting the pen, so it measures the live
 * preview and not the committed stroke: the scene canvas has no ink yet. Scans
 * across the stroke's midpoint along its own normal and returns the inked span
 * in CSS pixels.
 *
 * @param page - The page under test.
 * @param dx - Stroke end relative to the canvas centre, in CSS pixels.
 * @param dy - Stroke end relative to the canvas centre, in CSS pixels.
 * @returns The inked span across the stroke, or `-1` when no overlay is found.
 */
async function previewWidthAcross(page: Page, dx: number, dy: number): Promise<number> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Nib', exact: true }).click();
  await page.getByRole('slider', { name: 'Size' }).fill('40');
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  expect(box).not.toBeNull();
  if (box === null) {
    return -1;
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  await page.mouse.move(cx + dx, cy + dy, { steps: 40 });
  // Let the next frame paint the latest samples; do not lift the pen.
  await page.waitForTimeout(120);
  const span = await page.evaluate(
    ({ mx, my, acrossX, acrossY }) => {
      const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-layer="overlay"]');
      const ctx = canvas?.getContext('2d', { willReadFrequently: true });
      if (canvas === null || ctx === null || ctx === undefined) {
        return -1;
      }
      const dpr = canvas.width / window.innerWidth;
      let spanPx = 0;
      for (let s = -80; s <= 80; s += 0.25) {
        const x = Math.round((mx + acrossX * s) * dpr);
        const y = Math.round((my + acrossY * s) * dpr);
        if (x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) {
          continue;
        }
        const px = ctx.getImageData(x, y, 1, 1).data;
        if ((px[3] ?? 0) > 40) {
          spanPx += 0.25;
        }
      }
      return spanPx;
    },
    {
      mx: cx + dx / 2,
      my: cy + dy / 2,
      // Unit normal to the stroke: the direction its width is measured along.
      acrossX: -dy / Math.hypot(dx, dy),
      acrossY: dx / Math.hypot(dx, dy),
    },
  );
  await page.mouse.up();
  return span;
}
