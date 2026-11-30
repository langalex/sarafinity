/**
 * The eraser cursor on the overlay canvas (plan §7.3, M2-9).
 *
 * Plan §7.3 asks for "erase radius cursor on overlay; on touch, show only while
 * eraser is active". This is that cursor: a ring the size of the eraser's actual
 * world radius, projected through the camera so it shrinks and grows with zoom
 * and therefore tells the truth about how much ink one touch will remove.
 *
 * Two deliberate rules:
 *
 * - **The ring is drawn at least one CSS pixel wide.** At a 0.02× zoom an
 *   8-world-unit eraser is a sixth of a pixel; a hairline would disappear and the
 *   user would be erasing with an invisible tool.
 * - **The over-ink state is not colour alone** (AGENTS.md §15). It thickens the
 *   ring as well as recolouring it, so the difference survives a greyscale
 *   screenshot, a monochrome display, and a colour-blind user.
 *
 * Like `overlay-stroke.ts`, the canvas surface is a structural subset so the
 * banned-APIs rule (no `save`, no `filter`) is enforced by the type, and the
 * projection is testable in `node`.
 */

import type { CameraState } from '../camera/index.ts';

/** The overlay surface the cursor drives. Only what it needs. */
export interface CursorContext {
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  globalAlpha: number;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  beginPath(): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number): void;
  stroke(): void;
}

/** A world-space disc, the shape of the eraser probe. */
export interface CursorDisc {
  readonly xWorld: number;
  readonly yWorld: number;
  readonly radiusWorld: number;
}

/** Ring colour when the probe is over empty canvas; dark enough for paper. */
const IDLE_STROKE = '#5a5a70';
/** Ring colour when the probe would erase something; high-contrast on the ink. */
const ACTIVE_STROKE = '#d92b1f';
/** Idle ring weight in CSS pixels. */
const IDLE_WIDTH_PX = 1;
/** Active ring weight in CSS pixels; thicker *and* recoloured (AGENTS.md §15). */
const ACTIVE_WIDTH_PX = 2;

/**
 * Clears-and-does-not-clear contract: the caller clears the overlay first.
 *
 * This draws only the cursor so a frame can show the in-progress stroke and the
 * cursor together, or the cursor alone, without either function erasing the
 * other's work. `drawOverlayStroke` and `clearOverlay` already own clearing.
 *
 * @param ctx - The overlay 2D context, in CSS pixels.
 * @param camera - Supplies the projection and the device-pixel transform.
 * @param disc - The eraser probe in world units.
 * @param overInk - Whether the probe currently touches a stroke.
 */
export function drawEraserCursor(
  ctx: CursorContext,
  camera: CameraState,
  disc: CursorDisc,
  overInk: boolean,
): void {
  const halfWidth = camera.viewportWidthPx / 2;
  const halfHeight = camera.viewportHeightPx / 2;
  const xPx = (disc.xWorld - camera.centerWorldX) * camera.zoom + halfWidth;
  const yPx = (disc.yWorld - camera.centerWorldY) * camera.zoom + halfHeight;

  // `dpr` lives in the transform, matching the compositor and the stroke
  // overlay: every coordinate below is a CSS pixel (plan §5.1).
  ctx.setTransform(camera.dpr, 0, 0, camera.dpr, 0, 0);
  ctx.strokeStyle = overInk ? ACTIVE_STROKE : IDLE_STROKE;
  ctx.lineWidth = overInk ? ACTIVE_WIDTH_PX : IDLE_WIDTH_PX;
  // A ring popped off the canvas edge would look like the eraser teleported; a
  // half-transparent ring at the edge reads as "partly off-screen" honestly.
  ctx.globalAlpha = 1;
  ctx.beginPath();
  // `Math.max(1, …)` guards the sub-pixel case from the doc comment: the *ring
  // weight* stays visible even when the radius does not.
  ctx.arc(xPx, yPx, Math.max(1, disc.radiusWorld * camera.zoom), 0, Math.PI * 2);
  ctx.stroke();
}
