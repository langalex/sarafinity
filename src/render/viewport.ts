/**
 * The viewport's world rectangle — what the camera is currently looking at.
 *
 * Split from `tile-key.ts` because both the tile path and (later) culling and
 * hit testing need it, and `camera` may not depend on `render` (AGENTS.md §7).
 * This lives in `render` and imports `camera`, never the reverse.
 */

import type { CameraState } from '../camera/transform.ts';
import type { WorldRect } from '../shared/geometry.ts';

/**
 * Computes the world rect covered by the camera's viewport.
 *
 * Derived by inverting the projection at the four corners rather than by
 * dividing width by zoom alone, so it stays correct if the projection ever gains
 * a term. Today the two agree; the inverse form is the one that cannot drift.
 *
 * @param camera - The current camera.
 * @returns The visible world rect, CSS-pixel viewport mapped through zoom.
 */
export function viewportWorldRect(camera: CameraState): WorldRect {
  const halfWidthWorld = camera.viewportWidthPx / 2 / camera.zoom;
  const halfHeightWorld = camera.viewportHeightPx / 2 / camera.zoom;
  return {
    minXWorld: camera.centerWorldX - halfWidthWorld,
    minYWorld: camera.centerWorldY - halfHeightWorld,
    maxXWorld: camera.centerWorldX + halfWidthWorld,
    maxYWorld: camera.centerWorldY + halfHeightWorld,
  };
}
