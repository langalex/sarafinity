/**
 * Camera *commands*: the state transitions a gesture or key press applies.
 *
 * `transform.ts` holds the projection; this module holds the transitions. They
 * are separate because the projection is called every frame and must stay
 * allocation-free, while these run once per gesture event (plan §4.2 invariant
 * 1: input updates camera state, rendering happens in the frame).
 *
 * Every function is pure and returns a new `CameraState`. Nothing here mutates
 * its input, so a gesture can be replayed or discarded cheaply.
 */

import { clampZoom, screenToWorld, type CameraState } from './transform.ts';
import { isEmptyWorldRect, type WorldRect } from '../shared/geometry.ts';

/**
 * Zooms about a screen-space anchor, keeping the world point under it fixed.
 *
 * This is the pinch-zoom and ctrl+wheel behavior: the thing under the fingers
 * must not slide away. Derivation: hold `screenToWorld(cursor)` constant while
 * changing zoom, then solve for the new center.
 *
 * @param camera - The camera before the gesture.
 * @param anchorXPx - Anchor x in CSS pixels relative to the viewport.
 * @param anchorYPx - Anchor y in CSS pixels relative to the viewport.
 * @param targetZoom - The requested absolute zoom (not a delta); clamped per A5 and ADR 0012.
 * @returns The zoomed camera with the anchor pinned.
 */
export function zoomToCursor(
  camera: CameraState,
  anchorXPx: number,
  anchorYPx: number,
  targetZoom: number,
): CameraState {
  const zoom = clampZoom(targetZoom);
  if (zoom === camera.zoom) {
    return camera;
  }
  const anchorWorld = screenToWorld(camera, anchorXPx, anchorYPx);
  // Keep the anchor at the same screen position with the new zoom.
  const halfWidth = camera.viewportWidthPx / 2;
  const halfHeight = camera.viewportHeightPx / 2;
  return {
    ...camera,
    zoom,
    centerWorldX: anchorWorld.xWorld - (anchorXPx - halfWidth) / zoom,
    centerWorldY: anchorWorld.yWorld - (anchorYPx - halfHeight) / zoom,
  };
}

/**
 * Pans the camera by a screen-space delta.
 *
 * The delta is divided by zoom so the content tracks the finger exactly at any
 * zoom level: a 10 px drag moves the document 10 px on screen, always.
 *
 * @param camera - The camera before the drag.
 * @param deltaXPx - Horizontal drag in CSS pixels (positive = right).
 * @param deltaYPx - Vertical drag in CSS pixels (positive = down).
 * @returns The panned camera.
 */
export function panByScreen(camera: CameraState, deltaXPx: number, deltaYPx: number): CameraState {
  return {
    ...camera,
    centerWorldX: camera.centerWorldX - deltaXPx / camera.zoom,
    centerWorldY: camera.centerWorldY - deltaYPx / camera.zoom,
  };
}

/**
 * Centers and zooms the camera so `content` fits the viewport.
 *
 * The zoom is the smaller of the two axis fits, so nothing is cropped, after
 * subtracting `paddingPx` from each axis. A degenerate rect centers on its point
 * and leaves zoom alone rather than dividing by zero.
 *
 * @param camera - The camera to fit; its viewport and dpr are preserved.
 * @param content - The world rect to fit (e.g. the visible-object bbox).
 * @param paddingPx - Per-axis padding in CSS pixels. Defaults to 24.
 * @returns A fitted camera, or the input camera when `content` is empty.
 */
export function fitToContent(camera: CameraState, content: WorldRect, paddingPx = 24): CameraState {
  if (isEmptyWorldRect(content)) {
    return camera;
  }
  const centerWorldX = (content.minXWorld + content.maxXWorld) / 2;
  const centerWorldY = (content.minYWorld + content.maxYWorld) / 2;
  const contentWidth = content.maxXWorld - content.minXWorld;
  const contentHeight = content.maxYWorld - content.minYWorld;

  if (contentWidth <= 0 || contentHeight <= 0) {
    // A point or a line: center on it, but there is no sensible fit scale.
    return { ...camera, centerWorldX, centerWorldY };
  }

  // Padding is in CSS pixels, a device-independent unit, so the viewport is
  // floored before subtracting it: fractional layout sizes must not leak into
  // the zoom as a sub-percent wobble.
  const availableWidthPx = Math.max(1, Math.floor(camera.viewportWidthPx) - paddingPx * 2);
  const availableHeightPx = Math.max(1, Math.floor(camera.viewportHeightPx) - paddingPx * 2);
  const zoom = clampZoom(
    Math.min(availableWidthPx / contentWidth, availableHeightPx / contentHeight),
  );
  return { ...camera, centerWorldX, centerWorldY, zoom };
}
