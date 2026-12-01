/**
 * Compositing: deciding what to draw and where (plan §5.2, M1-7).
 *
 * This module is deliberately pure. It produces a **blit list** — plain data
 * describing which cached bitmap goes where — and leaves the actual `drawImage`
 * calls to the canvas adapter. That split is what makes the interesting rules
 * testable without a DOM:
 *
 * - **Integer-snapped blits.** Tiles are placed on whole device pixels. Placing
 *   them on fractional pixels makes the browser resample each tile edge
 *   independently and leaves a visible 1 px seam between neighbours.
 * - **Ancestor fallback.** A missing ideal-LOD tile draws its nearest resident
 *   ancestor scaled up instead of a blank (plan §4.2 invariant 8).
 * - **No duplicate draws.** Several ideal tiles can share one coarse ancestor;
 *   drawing it once per child would multiply the blit cost for no visual change.
 */

import type { CameraState } from '../camera/transform.ts';
import type { WorldRect } from '../shared/geometry.ts';
import { parentTile, tileWorldRect, visibleTiles, type TileKey } from './tile-key.ts';

export interface BlitEntry {
  /** The tile whose bitmap is drawn. May be coarser than `requested`. */
  readonly source: TileKey;
  /** The ideal-LOD tile this entry stands in for. */
  readonly requested: TileKey;
  /** World rect the bitmap occupies — the source tile's own rect. */
  readonly destWorld: WorldRect;
  /** True when `source` is an ancestor of `requested`. */
  readonly isFallback: boolean;
}

/** Predicate answering "is this tile resident in the cache?". */
export type TileProbe = (key: TileKey) => boolean;

/**
 * Rounds a CSS-pixel coordinate to the nearest whole device pixel.
 *
 * Rendered in CSS units, then snapped so the resulting device-pixel position is
 * an integer. A non-finite or non-positive `dpr` returns the input unchanged
 * rather than producing `NaN`, which would silently drop the blit.
 *
 * @param cssPx - Coordinate in CSS pixels.
 * @param dpr - Device pixel ratio.
 * @returns The coordinate snapped to a device-pixel boundary.
 */
export function snapToDevicePixel(cssPx: number, dpr: number): number {
  if (!Number.isFinite(dpr) || dpr <= 0 || !Number.isFinite(cssPx)) {
    return cssPx;
  }
  return Math.round(cssPx * dpr) / dpr;
}

/**
 * Builds the fallback candidates for a tile, finest first.
 *
 * The last element is always the coarsest ancestor, so any resident tile at all
 * yields a drawable fallback. Every level is coarser than the requested one, so
 * the compositor only ever *upscales*, which is what the assembler's own
 * ancestor chain promises.
 *
 * @param key - The tile to satisfy.
 * @returns `[key, parent, grandparent, …, root]`, the root at `MIN_LOD`.
 */
export function fallbackChain(key: TileKey): TileKey[] {
  const chain: TileKey[] = [key];
  let current = key;
  for (;;) {
    const parent = parentTile(current);
    if (parent === undefined) {
      return chain;
    }
    chain.push(parent);
    current = parent;
  }
}

/**
 * Resolves one requested tile to a drawable source, or `undefined`.
 *
 * @param key - The ideal-LOD tile.
 * @param isResident - Cache probe.
 * @returns The nearest resident tile in the fallback chain.
 */
function resolveSource(key: TileKey, isResident: TileProbe): TileKey | undefined {
  for (const candidate of fallbackChain(key)) {
    if (isResident(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

/**
 * Builds the ordered list of blits for the current camera.
 *
 * Order is row-major over the visible tile grid, which is stable frame to frame:
 * a stable order means the same overdraw everywhere and no z-fighting between
 * overlapping fallbacks.
 *
 * @param camera - The current camera.
 * @param isResident - Cache probe; typically `(key) => cache.get(key) !== undefined`.
 * @param overscan - Overscan rings; defaults to the tile module's default of 1.
 * @returns Blits to draw, possibly empty when nothing is resident.
 */
export function buildBlitList(
  camera: CameraState,
  isResident: TileProbe,
  overscan = 1,
): BlitEntry[] {
  const entries: BlitEntry[] = [];
  const drawnSources = new Set<string>();

  for (const requested of visibleTiles(camera, overscan)) {
    const source = resolveSource(requested, isResident);
    if (source === undefined) {
      continue;
    }
    const isFallback =
      source.i !== requested.i || source.j !== requested.j || source.lod !== requested.lod;
    if (isFallback) {
      // A coarse ancestor may stand in for many ideal tiles; draw it once.
      const sourceId = `${String(source.i)},${String(source.j)},${String(source.lod)}`;
      if (drawnSources.has(sourceId)) {
        continue;
      }
      drawnSources.add(sourceId);
    }
    entries.push({
      source,
      requested,
      destWorld: tileWorldRect(source),
      isFallback,
    });
  }
  return entries;
}

/**
 * Projects a world rect to a CSS-pixel rectangle for blitting.
 *
 * Kept alongside the blit list so the adapter has no geometry of its own and the
 * snapping rule lives in one place.
 *
 * @param camera - The current camera.
 * @param worldRect - The rect to project.
 * @param dpr - Device pixel ratio used for snapping.
 * @returns Position and size in CSS pixels, snapped to device pixels.
 */
export function projectBlitRect(
  camera: CameraState,
  worldRect: WorldRect,
  dpr: number,
): {
  readonly xPx: number;
  readonly yPx: number;
  readonly widthPx: number;
  readonly heightPx: number;
} {
  const halfWidth = camera.viewportWidthPx / 2;
  const halfHeight = camera.viewportHeightPx / 2;
  const left = snapToDevicePixel(
    (worldRect.minXWorld - camera.centerWorldX) * camera.zoom + halfWidth,
    dpr,
  );
  const top = snapToDevicePixel(
    (worldRect.minYWorld - camera.centerWorldY) * camera.zoom + halfHeight,
    dpr,
  );
  const right = snapToDevicePixel(
    (worldRect.maxXWorld - camera.centerWorldX) * camera.zoom + halfWidth,
    dpr,
  );
  const bottom = snapToDevicePixel(
    (worldRect.maxYWorld - camera.centerWorldY) * camera.zoom + halfHeight,
    dpr,
  );
  return {
    xPx: left,
    yPx: top,
    // Derive size from snapped edges so neighbouring tiles share an exact edge.
    widthPx: right - left,
    heightPx: bottom - top,
  };
}
