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
 * The stroke is drawn as a **crisp vector line**, not as the committed
 * outline: the outline's smoothing and pressure taper are the committed
 * stroke's appearance, and previewing something slightly different than what
 * will be committed is more jarring than previewing something simpler. The
 * preview is a faithful path with the style's width and colour.
 */

import type { CameraState } from '../camera/index.ts';
import type { StyleSpec } from '../scene/index.ts';

/** The overlay surface `drawOverlayStroke` drives. */
export interface OverlayContext {
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  globalAlpha: number;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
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
 * @param pointsWorld - The tool's live samples as flat world pairs.
 * @param style - The active tool's style, for colour and width.
 */
export function drawOverlayStroke(
  ctx: OverlayContext,
  camera: CameraState,
  pointsWorld: readonly number[],
  style: StyleSpec,
): void {
  // The overlay is a fresh surface every frame: clear in CSS pixels after
  // installing the device-pixel transform, so the clear covers the whole canvas.
  ctx.setTransform(camera.dpr, 0, 0, camera.dpr, 0, 0);
  ctx.clearRect(0, 0, camera.viewportWidthPx, camera.viewportHeightPx);
  if (pointsWorld.length < 4) {
    // Nothing to draw yet: a single point is a tap, whose committed appearance
    // is undecided, so the preview shows nothing rather than a guess.
    return;
  }
  ctx.strokeStyle = style.colorHex;
  ctx.globalAlpha = style.opacity;
  // Width in CSS pixels: the world width scaled by zoom. `dpr` is already in
  // the transform, so this stays a CSS-pixel value like the path.
  ctx.lineWidth = Math.max(1, style.widthWorld * camera.zoom);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  // Project straight into `moveTo`/`lineTo` rather than building an intermediate
  // array. This runs every frame of a stroke, and the plan's invariant 6 forbids
  // an allocation per frame in a hot loop; the projection is four arithmetic
  // operations, cheaper to inline than to materialise.
  const halfWidth = camera.viewportWidthPx / 2;
  const halfHeight = camera.viewportHeightPx / 2;
  ctx.beginPath();
  ctx.moveTo(
    ((pointsWorld[0] ?? 0) - camera.centerWorldX) * camera.zoom + halfWidth,
    ((pointsWorld[1] ?? 0) - camera.centerWorldY) * camera.zoom + halfHeight,
  );
  for (let index = 2; index < pointsWorld.length; index += 2) {
    ctx.lineTo(
      ((pointsWorld[index] ?? 0) - camera.centerWorldX) * camera.zoom + halfWidth,
      ((pointsWorld[index + 1] ?? 0) - camera.centerWorldY) * camera.zoom + halfHeight,
    );
  }
  ctx.stroke();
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
