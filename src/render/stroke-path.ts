/**
 * Scene geometry → a tile-local fillable polygon (plan §5.1, §5.4; M2-8).
 *
 * The rasterizer's job per object is: cull, then transform, then hand the canvas
 * one path. This module owns the first two, which are pure, and leaves the third
 * to `scene-rasterizer.ts`. Splitting them is what lets the culling rule and the
 * tile-local precision rule be tested in `node` with no DOM.
 *
 * Two rules from the plan are load-bearing here:
 *
 * - **Cull before drawing** (invariant 7). A tile at lod 0 covers 512 world
 *   units; a document spans ±1e6. Without the bbox test every tile would trace
 *   every stroke in the document.
 * - **Rasterize in tile-local coordinates** (plan §5.1). Geometry is stored as
 *   `Float32Array`, whose quantum at (1e6, 1e6) is about 0.06 world units. At
 *   256× that is 16 device pixels of quantisation if the world coordinate
 *   reaches the path. Subtracting the tile origin first keeps the numbers small
 *   enough that float64 path arithmetic stays sub-pixel accurate.
 *
 * The outline itself is rebuilt rather than cached. Plan §7.1 asks for a cache
 * keyed by `(objectId, styleRevision)`; that is a measured optimization with a
 * real memory cost, and there is no measurement yet to justify it. Rebuilding
 * per tile is O(points) and is what the 4 ms raster budget is checked against.
 *
 * **Stored positions are offsets from the stroke's own origin** (ADR 0012). The
 * outline is built from those offsets directly — *not* from absolute world
 * coordinates — because the outlineer's direction noise floor is
 * magnitude-relative: at world 1e6 it treats every chord of a deep-zoom stroke
 * as rounding noise and flattens the shape (measured at ~4 device px). The
 * result is then translated by `origin − tileOrigin`, computed in float64, to
 * land in tile-local units.
 */

import { buildOutline, penPreset } from '../scene/index.ts';
import type { PenStroke, StyleSpec } from '../scene/index.ts';
import type { TileKey } from './tile-key.ts';
import { tileWorldRect } from './tile-key.ts';
import { worldRectIntersects } from '../shared/index.ts';

/** The style fields an outline depends on; a `StyleSpec` satisfies it. */
export type OutlineStyle = Pick<StyleSpec, 'widthWorld' | 'preset'>;

/**
 * Reports whether a stroke could paint any pixel in a tile.
 *
 * The test is on the stroke's bbox, which is outline-derived (see
 * `pen/stroke.ts`), so it covers the ink and not merely the centreline.
 * Touching counts as intersecting, matching `worldRectIntersects`: a stroke
 * ending exactly on a tile edge must be drawn into the neighbouring tile, or a
 * seam appears along the edge.
 *
 * @param stroke - The stroke to test.
 * @param tile - The tile being rasterized.
 * @returns True when the stroke may affect the tile.
 */
export function cullToTile(stroke: PenStroke, tile: TileKey): boolean {
  return worldRectIntersects(stroke.bbox, tileWorldRect(tile));
}

/**
 * Builds a stroke's outline polygon in tile-local world units.
 *
 * The result is a flat `[x0, y0, …]` closed polygon suitable for `moveTo`/`lineTo`
 * followed by a single nonzero-winding `fill()` — the plan's answer to
 * self-intersection (§7.1).
 *
 * The pressure floor comes from the style's preset (M2-10), so the outline
 * rebuilt here is the same one `buildPenStroke` measured the bbox from. Using a
 * different floor would paint ink outside the bbox the spatial index holds, which
 * shows up as a clipped edge at tile boundaries.
 *
 * @param stroke - The stroke to trace.
 * @param style - The style supplying width and preset.
 * @param tile - The tile being rasterized; its origin is subtracted.
 * @returns The polygon in tile-local units, or an empty array when the geometry
 *   has no direction.
 * @throws RangeError when the width is not positive or the geometry is malformed.
 */
export function outlineInTileSpace(
  stroke: PenStroke,
  style: OutlineStyle,
  tile: TileKey,
): number[] {
  const origin = tileWorldRect(tile);
  return outlineInSpace(stroke, style, origin.minXWorld, origin.minYWorld);
}

/**
 * Builds a stroke's outline polygon relative to an arbitrary world origin.
 *
 * This is the shared geometry step for every surface that paints strokes: a
 * tile passes its origin, a gallery thumbnail passes the fitted view's origin.
 * Keeping the outline construction here rather than in each painter is what
 * makes a preview use the same tapered, pressure-aware shape as the canvas.
 *
 * @param stroke - The stroke to trace.
 * @param style - The style supplying width and preset.
 * @param originXWorld - World x that becomes local `0`.
 * @param originYWorld - World y that becomes local `0`.
 * @returns The polygon in origin-local world units, or an empty array.
 * @throws RangeError when the width is not positive or the geometry is malformed.
 */
export function outlineInSpace(
  stroke: PenStroke,
  style: OutlineStyle,
  originXWorld: number,
  originYWorld: number,
): number[] {
  const { xs, ys, pressure, origin: strokeOrigin } = stroke.geometry;
  const points: number[] = [];
  for (let index = 0; index < xs.length; index += 1) {
    points.push(xs[index] ?? 0, ys[index] ?? 0);
  }
  const spec = penPreset(style.preset);
  const outline = buildOutline({
    points,
    widthWorld: style.widthWorld,
    pressureFloor: spec.pressureFloor,
    // The nib is geometry, not paint: every surface that paints a stroke must
    // rebuild the same direction-varying outline the commit-time bbox was
    // measured from, or a calligraphic stroke comes back as a round-nib band
    // (ADR 0019).
    ...(spec.nib === undefined ? {} : { nib: spec.nib }),
    ...(pressure === null ? {} : { pressures: Array.from(pressure) }),
  });
  if (outline.length === 0) {
    return outline;
  }
  // One f64 translation from stroke-local to the caller's local space.
  const shiftX = strokeOrigin.xWorld - originXWorld;
  const shiftY = strokeOrigin.yWorld - originYWorld;
  const local: number[] = [];
  for (let index = 0; index < outline.length; index += 2) {
    local.push((outline[index] ?? 0) + shiftX, (outline[index + 1] ?? 0) + shiftY);
  }
  return local;
}

/**
 * Assembles the outline arguments from a stroke and its style's preset.
 *
 * Exported because it is the one rule that decides **what coordinate frame the
 * outline is built in**: `stroke.geometry`'s stored offsets, which are relative
 * to the stroke's own origin (ADR 0012). Anything that wants the stroke's shape
 * — the tile rasterizer, and the live overlay preview — must call `buildOutline`
 * with exactly these arguments and then translate the result. Passing absolute
 * world coordinates instead is not a style choice: the direction noise floor is
 * magnitude-relative, so at world 1e6 every chord of a deep-zoom stroke is
 * treated as rounding noise and the stroke flattens.
 *
 * This is also the rebuild side of the contract in `pen/stroke.ts`: the
 * commit-time bbox was measured from an outline built with the **same preset
 * fields**, so a tile that dropped any of them (the pressure floor, or the nib's
 * direction law) would paint outside the bbox the spatial index holds — a clipped
 * edge at a tile seam — and a calligraphic stroke would come back as a round-nib
 * band (M2-10).
 *
 * @param stroke - The stroke to outline.
 * @param widthWorld - The style's base width.
 * @param preset - The style's preset, if it has one.
 * @param pressures - Overrides the stroke's stored pressure channel. Used by the
 *   overlay, whose in-progress stroke is not a {@link PenStroke}.
 * @returns Arguments for `buildOutline`.
 */
export function outlineOptionsFor(
  stroke: PenStroke,
  widthWorld: number,
  preset: PenPresetId | undefined,
  pressures?: readonly number[],
): OutlineOptions {
  const { xs, ys, pressure } = stroke.geometry;
  const points: number[] = [];
  for (let index = 0; index < xs.length; index += 1) {
    points.push(xs[index] ?? 0, ys[index] ?? 0);
  }
  const spec = preset === undefined ? undefined : penPreset(preset);
  const channel = pressures ?? (pressure === null ? undefined : Array.from(pressure));
  return {
    points,
    widthWorld,
    ...(spec === undefined ? {} : { pressureFloor: spec.pressureFloor }),
    // The nib is geometry, not paint: a tile must rebuild the same
    // direction-varying outline the commit-time bbox was measured from.
    ...(spec === undefined || spec.nib === undefined ? {} : { nib: spec.nib }),
    ...(channel === undefined ? {} : { pressures: channel }),
  };
}
