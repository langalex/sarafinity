/**
 * The eraser's screen-space size converted to a world-space probe radius
 * (plan §7.5; M2-14, ADR 0008).
 *
 * The settings bar offers a "size" for whichever tool is active, and the eraser
 * is a tool: its slider must change the eraser's reach, or it is a control that
 * moves and does nothing. For the pen, ADR 0008 fixed the rule — the setting is
 * an **on-screen** thickness, converted to world units at the live zoom so the
 * mark under the finger is the same physical size at any zoom. The eraser uses
 * the same rule, with its setting read as a **diameter**: a size control on an
 * eraser means "a circle this wide", not "a radius this wide".
 *
 * Kept out of `drawing.ts` because that composition file is at its size limit
 * and this is a self-contained conversion with its own fallback rules. It is
 * still app-layer code: `tool-settings` must not import the camera (ADR 0008),
 * and `tools` must not import `tool-settings` (AGENTS.md §7), so the conversion
 * lives at the seam that has both, like the pen's style resolver.
 */

import type { CameraState } from '../camera/index.ts';

/**
 * The on-screen diameter used when the setting or the zoom is unusable.
 *
 * A `NaN` zoom reaches this only from a test camera before a resize, and a
 * non-finite width only from a corrupt stored blob mid-migration; either would
 * otherwise turn the probe's query rect into `NaN` and erase nothing at all.
 * Twenty-four pixels is about a fingertip at tablet dpi.
 */
export const FALLBACK_ERASER_DIAMETER_PX = 24;

/**
 * Builds the eraser's live world radius.
 *
 * Read per probe, not captured: the setting can change between gestures and the
 * camera can zoom mid-gesture, and a stale radius would put the ring and the
 * erase out of step.
 *
 * Takes a width reader rather than the settings store so it depends on one
 * number, not on the whole store's surface: the caller decides which tool's
 * setting feeds it, and a test can pass a plain function.
 *
 * @param widthPx - Reads the eraser's on-screen diameter in CSS pixels.
 * @param camera - Reads the live camera; only `zoom` is used.
 * @returns A function returning the current radius in world units, always positive.
 */
export function createEraserRadiusWorld(
  widthPx: () => number,
  camera: () => CameraState,
): () => number {
  return (): number => {
    const zoom = camera().zoom;
    const diameterPx = widthPx();
    const usableZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
    const usableDiameter =
      Number.isFinite(diameterPx) && diameterPx > 0 ? diameterPx : FALLBACK_ERASER_DIAMETER_PX;
    return usableDiameter / 2 / usableZoom;
  };
}
