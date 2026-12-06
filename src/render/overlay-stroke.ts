/**
 * The in-progress stroke on the overlay canvas (plan §4, §5.6; M2-5).
 *
 * The overlay exists so the stroke being drawn never touches tile work: it is
 * cleared and redrawn every frame from the tool's live samples, while committed
 * geometry stays in cached tiles (plan §4.2 invariant 3). That split is what
 * keeps input-to-ink inside two frames regardless of document size.
 *
 * This module is deliberately split into a pure projection and a canvas
 * adapter — the same shape as the compositor — so the interesting rule (which
 * transform applies, and that it is the CSS-pixel projection with no `dpr`
 * baked in) is testable in `node`.
 *
 * The preview is a **filled outline built by the same function the tile
 * rasterizer uses** (`buildOutline`), not a constant-width `stroke()`. A single
 * `lineWidth` has no pressure taper and no direction law, so a nib stroke
 * previewed as a full-width bar and then committed as a hairline on pen-up, and
 * a pressure stroke visibly changed width the moment the pen lifted. The ink you
 * see while drawing is now the ink you get; `outline-stroke.ts` owns the canvas
 * side so this file stays the projection rule.
 */

import type { CameraState } from '../camera/index.ts';
import type { StyleSpec } from '../scene/index.ts';
import { outlineForPreview } from './outline-stroke.ts';

/** The overlay surface `drawOverlayStroke` drives. */
export interface OverlayContext {
  fillStyle: string | CanvasGradient | CanvasPattern;
  globalAlpha: number;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  fill(fillRule?: CanvasFillRule): void;
}

/** What the overlay needs to draw the stroke in progress (AGENTS.md §6: ≤ 4 parameters). */
export interface OverlayStrokeOptions {
  /** The tool's live samples as flat world pairs. */
  readonly pointsWorld: readonly number[];
  /** The active style, for colour, width, and preset. */
  readonly style: StyleSpec;
  /** The tool's live pressure channel, one value per point. Omit for none. */
  readonly pressures?: readonly number[] | undefined;
}

/**
 * Clears the overlay and draws the stroke in progress.
 *
 * Called once per frame while a stroke is active, and once on commit/cancel to
 * clear it. Clears unconditionally first: a stale overlay left behind after a
 * commit reads as ink that cannot be erased.
 *
 * @param ctx - The overlay 2D context, sized for the viewport.
 * @param camera - The current camera, which supplies the CSS-pixel transform.
 * @param options - The live samples, the active style, and the pressure channel.
 */
export function drawOverlayStroke(
  ctx: OverlayContext,
  camera: CameraState,
  options: OverlayStrokeOptions,
): void {
  const { pointsWorld, style, pressures } = options;
  // The overlay is a fresh surface every frame: clear in CSS pixels after
  // installing the device-pixel transform, so the clear covers the whole canvas.
  ctx.setTransform(camera.dpr, 0, 0, camera.dpr, 0, 0);
  ctx.clearRect(0, 0, camera.viewportWidthPx, camera.viewportHeightPx);
  if (pointsWorld.length < 4) {
    // Nothing to draw yet: a single point is a tap, whose committed appearance
    // is undecided, so the preview shows nothing rather than a guess.
    return;
  }
  ctx.fillStyle = style.colorHex;
  ctx.globalAlpha = style.opacity;
  outlineForPreview(ctx, camera, { pointsWorld, style, pressures });
  ctx.globalAlpha = 1;
}

/**
 * Clears the overlay without drawing anything.
 *
 * Used on commit and cancel. Separate from {@link drawOverlayStroke} so the
 * clearing path does not have to construct a style it will not use.
 *
 * @param ctx - The overlay 2D context.
 * @param camera - The current camera; supplies the device-pixel transform.
 */
export function clearOverlay(ctx: OverlayContext, camera: CameraState): void {
  ctx.setTransform(camera.dpr, 0, 0, camera.dpr, 0, 0);
  ctx.clearRect(0, 0, camera.viewportWidthPx, camera.viewportHeightPx);
}
