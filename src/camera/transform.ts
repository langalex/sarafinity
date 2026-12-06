/**
 * Camera state and the world ↔ screen transforms.
 *
 * Plan §5.1: `screen = (world − camera.center) * zoom + viewportOrigin`. The
 * transform is translate + uniform scale only — there is no rotation term, by
 * product decision (A10), which keeps tile math, text layout, and print simple.
 */

/**
 * Zoom bounds from plan A5, ceiling raised by ADR 0012.
 *
 * The floor is unchanged. The ceiling moved from 256× to 16384× (2^14) together
 * with the LOD pyramid (`render/tile-key.ts`): a zoom the LOD pyramid cannot
 * reach is visible as an upscale, so the two constants move together.
 */
const MIN_ZOOM = 0.02;
const MAX_ZOOM = 16_384;

export interface CameraState {
  readonly centerWorldX: number;
  readonly centerWorldY: number;
  readonly zoom: number;
  readonly viewportWidthPx: number;
  readonly viewportHeightPx: number;
  readonly dpr: number;
}

export interface ScreenPoint {
  readonly xPx: number;
  readonly yPx: number;
}

export interface WorldPoint {
  readonly xWorld: number;
  readonly yWorld: number;
}

/**
 * Projects a world coordinate to CSS pixels.
 *
 * `dpr` deliberately does not appear here: this produces CSS-pixel output, and
 * device-pixel density is applied once at composite time by `setTransform`.
 *
 * @param camera - The current camera.
 * @param xWorld - World-space x.
 * @param yWorld - World-space y.
 * @returns The point in CSS pixels relative to the viewport origin.
 */
export function worldToScreen(camera: CameraState, xWorld: number, yWorld: number): ScreenPoint {
  const halfWidth = camera.viewportWidthPx / 2;
  const halfHeight = camera.viewportHeightPx / 2;
  return {
    xPx: (xWorld - camera.centerWorldX) * camera.zoom + halfWidth,
    yPx: (yWorld - camera.centerWorldY) * camera.zoom + halfHeight,
  };
}

/**
 * Inverse of {@link worldToScreen}.
 *
 * @param camera - The current camera.
 * @param xPx - CSS-pixel x relative to the viewport origin.
 * @param yPx - CSS-pixel y relative to the viewport origin.
 * @returns The corresponding world coordinate.
 */
export function screenToWorld(camera: CameraState, xPx: number, yPx: number): WorldPoint {
  const halfWidth = camera.viewportWidthPx / 2;
  const halfHeight = camera.viewportHeightPx / 2;
  return {
    xWorld: (xPx - halfWidth) / camera.zoom + camera.centerWorldX,
    yWorld: (yPx - halfHeight) / camera.zoom + camera.centerWorldY,
  };
}

/**
 * Clamps a zoom factor into the supported range.
 *
 * A non-finite input returns 1 rather than propagating `NaN`, which would
 * silently poison the camera matrix and blank the canvas.
 *
 * @param zoom - The requested zoom factor.
 * @returns The zoom clamped to `[0.02, 16384]`, or 1 when not finite.
 */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) {
    return 1;
  }
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}
