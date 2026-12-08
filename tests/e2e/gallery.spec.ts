import { expect, test, type Page } from '@playwright/test';

/**
 * The image gallery, end to end (ADR 0018).
 *
 * The unit suite proves catalog parsing, discovery, preview geometry, and date
 * formatting. This proves the wiring a user actually touches: the Images button
 * leaves the drawing with its journal flushed, the gallery lists images most
 * recently opened first, Open loads the chosen document, and Delete needs an
 * inline confirmation plus a modal dialog before the file disappears from OPFS.
 *
 * Every test starts from a fresh browser context, so the first document is the
 * legacy `default.srfn` exactly as a first install would create it.
 */

const DEFAULT_ID = 'sarafinity-default';

// Pin the date locale so these assertions can name the rendered format; the app
// itself formats with whatever locale and time zone the browser reports.
test.use({ locale: 'en-US' });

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
    let ink = 0;
    for (let index = 0; index < data.length; index += 4) {
      const r = data[index] ?? 255;
      const g = data[index + 1] ?? 255;
      const b = data[index + 2] ?? 255;
      if (r < 200 && g < 200 && b < 200) {
        ink += 1;
      }
    }
    return ink;
  });
}

/** Draws one horizontal stroke clear of the bottom chrome. */
async function drawStroke(page: Page, yFraction = 0.4): Promise<void> {
  const box = await page.locator('canvas[data-layer="scene"]').boundingBox();
  if (box === null) {
    throw new Error('scene canvas has no box');
  }
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height * yFraction;
  await page.mouse.move(cx - 100, cy);
  await page.mouse.down();
  await page.mouse.move(cx + 100, cy + 30, { steps: 20 });
  await page.mouse.up();
}

/** Waits for the scene canvas and asserts the store reached the screen. */
async function expectSceneInk(page: Page): Promise<void> {
  await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();
  await expect
    .poll(async () => inkPixelCount(page), { timeout: 5000, intervals: [50, 100, 200] })
    .toBeGreaterThan(50);
}

/** Presses the Images button and waits for the gallery route. */
async function openGallery(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Images' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Images' })).toBeVisible();
}

/** The card ids in display order. */
async function cardIds(page: Page): Promise<readonly string[]> {
  return page
    .locator('.gallery-card')
    .evaluateAll((cards) => cards.map((card) => card.getAttribute('data-document-id') ?? ''));
}

/** Waits for the asynchronous catalog load, then asserts the display order. */
async function expectCardIds(page: Page, expected: readonly string[]): Promise<void> {
  await expect.poll(async () => cardIds(page), { timeout: 5000 }).toEqual(expected);
}

/** True when the named file exists in the app's OPFS directory. */
async function documentExists(page: Page, name: string): Promise<boolean> {
  return page.evaluate(async (fileName: string): Promise<boolean> => {
    try {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('sarafinity');
      await dir.getFileHandle(fileName);
      return true;
    } catch {
      return false;
    }
  }, name);
}

/**
 * Counts dark pixels in a stored preview, decoded in the page.
 *
 * This is the assertion that separates "a preview element exists" from "the
 * drawing is in the preview": a blank JPEG would be all paper.
 */
async function previewInkPixelCount(page: Page, id: string): Promise<number> {
  return page
    .locator(`.gallery-card[data-document-id="${id}"] img.gallery-preview`)
    .evaluate(async (image: HTMLImageElement): Promise<number> => {
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx === null) {
        throw new Error('preview context missing');
      }
      ctx.drawImage(image, 0, 0);
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      let ink = 0;
      for (let index = 0; index < data.length; index += 4) {
        const r = data[index] ?? 255;
        const g = data[index + 1] ?? 255;
        const b = data[index + 2] ?? 255;
        if (r < 200 && g < 200 && b < 200) {
          ink += 1;
        }
      }
      return ink;
    });
}

test('the gallery shows a captured preview and both dates', async ({ page }) => {
  await page.goto('/');
  await drawStroke(page);
  await expectSceneInk(page);

  await openGallery(page);

  const card = page.locator('.gallery-card').first();
  await expect(card).toBeVisible();
  await expect(card).toHaveAttribute('data-document-id', DEFAULT_ID);
  await expect(card.locator('h2')).toHaveCount(0);
  await expect(card.locator('img.gallery-preview')).toBeVisible();
  const created = card.locator('.gallery-created');
  const opened = card.locator('.gallery-opened');
  await expect(created).toHaveJSProperty('tagName', 'TIME');
  await expect(opened).toHaveJSProperty('tagName', 'TIME');
  await expect(created).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
  await expect(opened).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
  await expect(created).toHaveText(/^Created [A-Z][a-z]{2} \d{1,2}, \d{4}$/);
  await expect(opened).toHaveText(/^Opened [A-Z][a-z]{2} \d{1,2}, \d{4}$/);
  // The opened date always sits above the created date, even when both dates
  // are the same day.
  const createdBox = await created.boundingBox();
  const openedBox = await opened.boundingBox();
  expect(createdBox).not.toBeNull();
  expect(openedBox).not.toBeNull();
  expect(createdBox?.y ?? 0).toBeGreaterThanOrEqual((openedBox?.y ?? 0) + (openedBox?.height ?? 0));

  // The preview is a real rendering of the stroke, not a placeholder bitmap.
  expect(await previewInkPixelCount(page, DEFAULT_ID)).toBeGreaterThan(100);
  // The image itself is the open control; there is no separate Open button.
  const previewButton = card.getByRole('button', { name: /^Open / });
  await expect(previewButton.locator('img.gallery-preview')).toBeVisible();
  await expect(card.getByRole('button', { name: 'Open', exact: true })).toHaveCount(0);
  const previewBox = await previewButton.boundingBox();
  expect(previewBox?.width ?? 0).toBeGreaterThanOrEqual(48);
  expect(previewBox?.height ?? 0).toBeGreaterThanOrEqual(48);
});

test('a double-tap on Images starts one hand-off and still lands on the gallery', async ({
  page,
}) => {
  await page.goto('/');
  await drawStroke(page);
  await expectSceneInk(page);

  // Two taps in the same event-loop turn, as an impatient double-tap delivers
  // them. The first starts the flush; the second must not start a competing one
  // that releases the same files underneath it.
  await page.getByRole('button', { name: 'Images' }).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });

  await expect(page.getByRole('heading', { level: 1, name: 'Images' })).toBeVisible();
  expect(new URL(page.url()).searchParams.has('saveFailed')).toBe(false);
  const card = page.locator(`.gallery-card[data-document-id="${DEFAULT_ID}"]`);
  await expect(card).toBeVisible();
  // A stored preview proves the flush completed before the navigation.
  expect(await previewInkPixelCount(page, DEFAULT_ID)).toBeGreaterThan(100);
});

test('a new image opens empty, then last-access sorting puts it first', async ({ page }) => {
  await page.goto('/');
  await drawStroke(page, 0.35);
  await expectSceneInk(page);
  await openGallery(page);
  await expectCardIds(page, [DEFAULT_ID]);

  await page.getByRole('button', { name: 'New image' }).click();
  await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();
  const newId = new URL(page.url()).searchParams.get('doc');
  expect(newId).not.toBeNull();
  if (newId === null) {
    return;
  }
  expect(newId).not.toBe(DEFAULT_ID);
  // A new image starts blank rather than inheriting the previous drawing.
  await expect.poll(async () => inkPixelCount(page)).toBeLessThan(10);

  await drawStroke(page, 0.6);
  await expectSceneInk(page);
  await openGallery(page);
  await expectCardIds(page, [newId, DEFAULT_ID]);

  // Opening the older image restores its own ink and moves it to the top.
  await page
    .locator(`.gallery-card[data-document-id="${DEFAULT_ID}"] .gallery-preview-button`)
    .click();
  await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();
  await expect.poll(async () => inkPixelCount(page), { timeout: 5000 }).toBeGreaterThan(50);
  await openGallery(page);
  await expectCardIds(page, [DEFAULT_ID, newId]);
});

test('opening an image frames content drawn away from the origin', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('canvas[data-layer="scene"]')).toBeVisible();

  // Pan far enough that the world origin — where the boot camera starts — is
  // nowhere near the ink. Before the open-view fit, reopening this image showed
  // a blank canvas until the user went looking for the drawing.
  await page.locator('#app > div[tabindex]').focus();
  for (let index = 0; index < 40; index += 1) {
    await page.keyboard.press('ArrowLeft');
  }
  await drawStroke(page);
  await expectSceneInk(page);

  await openGallery(page);
  await page
    .locator(`.gallery-card[data-document-id="${DEFAULT_ID}"] .gallery-preview-button`)
    .click();

  await expectSceneInk(page);
});

test('deleting an image needs an inline confirmation and a dialog', async ({ page }) => {
  await page.goto('/');
  await openGallery(page);

  const card = page.locator('.gallery-card').first();
  await expect(card).toBeVisible();

  await card.getByRole('button', { name: /^Delete / }).click();
  await expect(card.getByRole('button', { name: /^Confirm delete / })).toBeVisible();
  // The preview cannot open the image while a delete is armed.
  await expect(card.getByRole('button', { name: /^Open / })).toBeDisabled();
  await card.getByRole('button', { name: /^Cancel delete / }).click();
  await expect(card.getByRole('button', { name: /^Delete / })).toBeVisible();
  await expect(card.getByRole('button', { name: /^Open / })).toBeEnabled();
  expect(await documentExists(page, 'default.srfn')).toBe(true);

  // The inline confirmation opens the modal; nothing is deleted until the
  // modal itself is confirmed.
  const dialog = page.getByRole('dialog', { name: 'Delete this image?' });
  await card.getByRole('button', { name: /^Delete / }).click();
  await card.getByRole('button', { name: /^Confirm delete / }).click();
  await expect(dialog).toBeVisible();
  expect(await documentExists(page, 'default.srfn')).toBe(true);

  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^Open / })).toBeEnabled();
  expect(await documentExists(page, 'default.srfn')).toBe(true);

  await card.getByRole('button', { name: /^Delete / }).click();
  await card.getByRole('button', { name: /^Confirm delete / }).click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Delete image' }).click();

  await expect(page.locator('.gallery-card')).toHaveCount(0);
  await expect(page.getByText('No images yet. Create one to start drawing.')).toBeVisible();
  expect(await documentExists(page, 'default.srfn')).toBe(false);
});

test('escaping the delete dialog cancels the deletion', async ({ page }) => {
  await page.goto('/');
  await openGallery(page);

  const card = page.locator('.gallery-card').first();
  await card.getByRole('button', { name: /^Delete / }).click();
  await card.getByRole('button', { name: /^Confirm delete / }).click();

  const dialog = page.getByRole('dialog', { name: 'Delete this image?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Escape');

  await expect(dialog).toHaveCount(0);
  await expect(card.getByRole('button', { name: /^Open / })).toBeEnabled();
  expect(await documentExists(page, 'default.srfn')).toBe(true);
});

test('visiting the gallery directly does not create a document', async ({ page }) => {
  await page.goto('/?view=gallery');

  await expect(page.getByRole('heading', { level: 1, name: 'Images' })).toBeVisible();
  await expect(page.getByText('No images yet. Create one to start drawing.')).toBeVisible();
  expect(await documentExists(page, 'default.srfn')).toBe(false);
});
