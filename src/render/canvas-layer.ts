/**
 * Canvas sizing and the device-pixel transform (plan §5.1, M1-7).
 *
 * The one place that owns two things the rest of the renderer must not
 * reimplement:
 *
 * - **Backing-store size.** A canvas sized in CSS pixels on a retina display is
 *   blurry. `syncCanvasSize` sets `width/height` to CSS × dpr and the style size
 *   to CSS, so one CSS pixel is one *device* pixel in the drawing code.
 * - **Layout reads stay out of the frame loop.** `syncCanvasSize` reads
 *   `getBoundingClientRect`, so it is called on resize and at mount — never from
 *   the rAF callback (AGENTS.md §10, plan §4.2).
 */

export interface CanvasSize {
  readonly cssWidthPx: number;
  readonly cssHeightPx: number;
  readonly dpr: number;
}

/**
 * Resizes a canvas so its backing store matches CSS size × dpr.
 *
 * Cheap when nothing changed: assigning identical `width`/`height` is skipped,
 * because any assignment clears the canvas and loses the current frame.
 *
 * @param canvas - The canvas to size.
 * @param cssWidthPx - Width in CSS pixels (usually the container size).
 * @param cssHeightPx - Height in CSS pixels.
 * @param dpr - Device pixel ratio.
 * @returns The size that was applied.
 */
export function syncCanvasSize(
  canvas: HTMLCanvasElement,
  cssWidthPx: number,
  cssHeightPx: number,
  dpr: number,
): CanvasSize {
  const targetWidth = Math.max(1, Math.round(cssWidthPx * dpr));
  const targetHeight = Math.max(1, Math.round(cssHeightPx * dpr));
  if (canvas.width !== targetWidth) {
    canvas.width = targetWidth;
  }
  if (canvas.height !== targetHeight) {
    canvas.height = targetHeight;
  }
  canvas.style.width = `${String(cssWidthPx)}px`;
  canvas.style.height = `${String(cssHeightPx)}px`;
  return { cssWidthPx, cssHeightPx, dpr };
}

/**
 * Installs the device-pixel transform on a 2D context.
 *
 * After this, drawing code works in CSS pixels and the browser maps them to
 * device pixels — the same coordinate space as `worldToScreen`, which is why
 * `dpr` does not appear in the projection.
 *
 * @param ctx - The context to prepare.
 * @param dpr - Device pixel ratio.
 */
export function applyDevicePixelTransform(ctx: CanvasRenderingContext2D, dpr: number): void {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
