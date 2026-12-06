/**
 * Tile addressing: world-aligned LOD pyramid keys, LOD selection, and visible-tile
 * enumeration (plan §5.2, M1-5).
 *
 * A tile `(i, j, lod)` covers `[i·S, (i+1)·S) × [j·S, (j+1)·S)` world units where
 * `S = TILE_SIZE_PX / 2^lod`. Tiles are world-aligned rather than screen-aligned
 * so panning never invalidates a tile — the same world region always maps to the
 * same cache entry. That is the whole reason the cache can stay warm during a pan.
 *
 * **The pyramid extends below lod 0.** The plan's formula (plan §5.2) clamped at
 * lod 0, which is only correct while `zoom × dpr ≥ 1`: below that, a lod-0 tile
 * covers more than 512 device pixels and the visible set grows as `1/zoom²`. At
 * the plan's 0.02× floor that is 12,870 tiles (~12.9 GB) against a 64 MB cache,
 * so tiles were evicted as fast as they were rasterized — the ink flickered and
 * the fill loop never idled. The clamp is therefore `MIN_LOD`, derived from the
 * zoom floor: `floor(log2(MIN_ZOOM)) = floor(log2(0.02)) = -6`. Every level keeps
 * a tile at or below one screenful (512 device pixels), so the visible set is
 * bounded by the viewport, not by zoom.
 *
 * **Above lod 9 the pyramid reaches lod 15.** ADR 0012 raises the zoom ceiling
 * from 256× to 16384×; at dpr 3 that is lod 15. The old pyramid topped out at
 * lod 9, which would have upscaled tiles 64× at the new ceiling.
 *
 * **A tile address is `{i, j, lod}`, not a packed number.** A single safe
 * integer could hold a lod and two 20-bit indices, which covered the old
 * ±1e6-world-at-lod-9 ceiling exactly. At lod 15 a tile spans 1/64 world unit,
 * so world 1e6 is tile 64,000,000 on that axis; two such indices plus the lod
 * need 61 bits and a number is exact only to 53. Packing would alias distinct
 * tiles onto one cache entry and paint the wrong content. `TileIndex`
 * (`tile-index.ts`) therefore keys by the three fields in nested maps, and the
 * index fields here stay unbounded (`Math.floor` of a finite quotient).
 */

import type { CameraState } from '../camera/transform.ts';
import { viewportWorldRect } from './viewport.ts';
import { isEmptyWorldRect, type WorldRect } from '../shared/geometry.ts';

/** Tile edge in device pixels (plan §5.2). */
export const TILE_SIZE_PX = 512;

/**
 * Highest LOD: 512/2^15 = 1/64 world units per tile at lod 15.
 *
 * ADR 0012: the zoom ceiling is 16384×, and `idealLod` folds `dpr` in, so a 3×
 * display reaches lod 15. A ceiling above `MAX_LOD` is visible as an upscale,
 * never as a missing tile.
 */
export const MAX_LOD = 15;

/**
 * Coarsest LOD, derived from the plan's zoom floor (A5).
 *
 * `zoom × dpr` can be as small as `0.02 × 1`, whose LOD is
 * `floor(log2(0.02)) = -6`. A tile at that level spans 32,768 world units and is
 * still 512 device pixels on screen, so one screenful is a handful of tiles.
 */
export const MIN_LOD = Math.floor(Math.log2(0.02));

export interface TileKey {
  readonly i: number;
  readonly j: number;
  /** Level of detail in `[MIN_LOD, MAX_LOD]`; negative levels are coarser. */
  readonly lod: number;
}

/**
 * World span of one tile at a LOD.
 *
 * @param lod - Level of detail.
 * @returns The edge length in world units.
 */
export function tileSpanWorld(lod: number): number {
  return TILE_SIZE_PX / 2 ** lod;
}

/**
 * Finds the tile containing a world point at a LOD.
 *
 * Uses `Math.floor`, not truncation: `-1` world units is in tile `-1`, and
 * truncation would incorrectly place it in tile `0` and mirror the content
 * across the origin.
 *
 * The index is *not* clamped. ADR 0012: at deep zoom a tile index is in the tens
 * of millions, and clamping it would map every out-of-range tile onto one at the
 * edge — the wrong content, painted silently. The only defined input space is
 * the finite world, and a non-finite coordinate is a caller bug.
 *
 * @param xWorld - World x.
 * @param yWorld - World y.
 * @param lod - Level of detail.
 * @returns The containing tile address.
 * @throws RangeError when a coordinate is not finite or an index is not a safe
 *   integer, which cannot address a tile exactly.
 */
export function tileKeyAt(xWorld: number, yWorld: number, lod: number): TileKey {
  if (!Number.isFinite(xWorld) || !Number.isFinite(yWorld)) {
    throw new RangeError(
      `tileKeyAt: world point must be finite, got (${String(xWorld)}, ${String(yWorld)})`,
    );
  }
  const span = tileSpanWorld(lod);
  const i = Math.floor(xWorld / span);
  const j = Math.floor(yWorld / span);
  if (!Number.isSafeInteger(i) || !Number.isSafeInteger(j)) {
    throw new RangeError(`tileKeyAt: index out of the exact-integer range at lod ${String(lod)}`);
  }
  return { i, j, lod };
}

/**
 * The world rectangle a tile covers.
 *
 * @param key - The tile address.
 * @returns Its world rect, min-inclusive and max-exclusive.
 */
export function tileWorldRect(key: TileKey): WorldRect {
  const span = tileSpanWorld(key.lod);
  return {
    minXWorld: key.i * span,
    minYWorld: key.j * span,
    maxXWorld: (key.i + 1) * span,
    maxYWorld: (key.j + 1) * span,
  };
}

/**
 * The coarser tile that fully contains `key`, or `undefined` at `MIN_LOD`.
 *
 * Used by the missing-tile fallback (plan §4.2 invariant 8): when the ideal LOD
 * is not resident, composite the nearest ancestor scaled up rather than showing
 * a blank frame.
 *
 * @param key - The tile address.
 * @returns The parent address, or `undefined` for a `MIN_LOD` tile.
 */
export function parentTile(key: TileKey): TileKey | undefined {
  if (key.lod <= MIN_LOD) {
    return undefined;
  }
  return { i: Math.floor(key.i / 2), j: Math.floor(key.j / 2), lod: key.lod - 1 };
}

/**
 * Every cached ancestor of a tile, finest first, ending at the coarsest root.
 *
 * An edit to a tile also makes every coarser tile that contains it stale: the
 * compositor falls back to an ancestor while the ideal tile is missing, so a
 * stale ancestor is visible content, not merely a wasted cache entry.
 *
 * @param key - The tile to walk from.
 * @returns `[key, parent, …, root]`, where the root is at `MIN_LOD`.
 */
export function ancestorsOf(key: TileKey): TileKey[] {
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
 * The tiles an edit's dirty bbox must invalidate at one LOD.
 *
 * Every tile whose world rect the bbox touches, including on a shared edge:
 * touching counts as intersecting (`shared/geometry.ts`) because a stroke that
 * ends exactly on a tile boundary must be redrawn into the neighbour too, or a
 * one-pixel seam appears along it.
 *
 * This names the tiles at **one** LOD. The caller decides which LODs matter
 * (plan §13, M2-8 note): only cached or visible ones are re-rasterized, and
 * stale cache entries are regenerated lazily.
 *
 * @param dirtyWorld - The edit's world-space dirty bbox.
 * @param lod - The LOD to invalidate at, `[MIN_LOD, MAX_LOD]`.
 * @returns The affected tiles; empty for an empty rect.
 * @throws RangeError when `lod` is not an integer in range, or the rect is
 *   non-finite and would enumerate an unbounded tile set.
 */
export function tilesInvalidatedBy(dirtyWorld: WorldRect, lod: number): TileKey[] {
  if (!Number.isInteger(lod) || lod < MIN_LOD || lod > MAX_LOD) {
    throw new RangeError(`tilesInvalidatedBy: lod out of range, got ${String(lod)}`);
  }
  if (isEmptyWorldRect(dirtyWorld)) {
    return [];
  }
  const finite =
    Number.isFinite(dirtyWorld.minXWorld) &&
    Number.isFinite(dirtyWorld.minYWorld) &&
    Number.isFinite(dirtyWorld.maxXWorld) &&
    Number.isFinite(dirtyWorld.maxYWorld);
  if (!finite) {
    throw new RangeError('tilesInvalidatedBy: dirty rect must be finite');
  }
  const span = tileSpanWorld(lod);
  // Touching tiles count, so the max edge floors to the tile that contains it
  // rather than the one before — a bbox ending exactly on x = 512 invalidates
  // tile i = 1 as well as i = 0.
  const minI = Math.floor(dirtyWorld.minXWorld / span);
  const minJ = Math.floor(dirtyWorld.minYWorld / span);
  const maxI = Math.floor(dirtyWorld.maxXWorld / span);
  const maxJ = Math.floor(dirtyWorld.maxYWorld / span);

  const tiles: TileKey[] = [];
  for (let j = minJ; j <= maxJ; j += 1) {
    for (let i = minI; i <= maxI; i += 1) {
      tiles.push({ i, j, lod });
    }
  }
  return tiles;
}

/**
 * Chooses the LOD at which one world unit maps to about one device pixel.
 *
 * `lod = clamp(floor(log2(zoom · dpr)), MIN_LOD, MAX_LOD)` (plan §5.2, extended
 * downward by ADR 0011 and upward by ADR 0012). `dpr` belongs here even though
 * it is absent from the projection: tiles are device-pixel bitmaps, so a retina
 * display needs one LOD step more at the same zoom.
 *
 * Below 1× zoom the expression is negative. Clamping it at 0 (the plan's
 * original form) would make a lod-0 tile cover more device pixels than its
 * bitmap holds, so the visible tile set grows with the square of the zoom-out
 * and overruns the cache; see the module header.
 *
 * A non-finite or non-positive scale returns 0, the level at which the old
 * clamp placed it and the one a 1:1 camera would choose.
 *
 * @param camera - The current camera.
 * @returns An integer LOD in `[MIN_LOD, MAX_LOD]`.
 */
export function idealLod(camera: CameraState): number {
  const scale = camera.zoom * camera.dpr;
  if (!Number.isFinite(scale) || scale <= 0) {
    return 0;
  }
  return Math.min(MAX_LOD, Math.max(MIN_LOD, Math.floor(Math.log2(scale))));
}

/**
 * Enumerates the tiles that must be resident to draw the current viewport.
 *
 * `overscan` rings are added on every side so a pan reveals already-rendered
 * content instead of blanks (plan §5.2); the default of one ring is what the
 * M1-7 seam and M1-10 pan tests assume.
 *
 * @param camera - The current camera, which determines the viewport and LOD.
 * @param overscan - Whole tile rings beyond the viewport. Defaults to 1.
 * @returns Every tile at the ideal LOD covering the padded viewport.
 * @throws RangeError when `overscan` is negative or not an integer.
 */
export function visibleTiles(camera: CameraState, overscan = 1): TileKey[] {
  if (!Number.isInteger(overscan) || overscan < 0) {
    throw new RangeError(`overscan must be a non-negative integer, got ${String(overscan)}`);
  }
  const lod = idealLod(camera);
  const span = tileSpanWorld(lod);
  const view = viewportWorldRect(camera);

  // Expand by whole tiles so the ring is a tile ring, not a pixel margin.
  const minI = Math.floor(view.minXWorld / span) - overscan;
  const minJ = Math.floor(view.minYWorld / span) - overscan;
  const maxI = Math.floor((view.maxXWorld - Number.EPSILON * view.maxXWorld) / span) + overscan;
  const maxJ = Math.floor((view.maxYWorld - Number.EPSILON * view.maxYWorld) / span) + overscan;

  const tiles: TileKey[] = [];
  for (let j = minJ; j <= maxJ; j += 1) {
    for (let i = minI; i <= maxI; i += 1) {
      tiles.push({ i, j, lod });
    }
  }
  return tiles;
}
