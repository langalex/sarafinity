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
 * Keys are packed into a single number for `Map` lookup without string hashing
 * (plan §5.2). The layout is lod in the high bits and i/j biased into two
 * 20-bit fields; the lod itself is biased by `-MIN_LOD` so a negative level still
 * packs into a non-negative key.
 */

import type { CameraState } from '../camera/transform.ts';
import { viewportWorldRect } from './viewport.ts';
import { isEmptyWorldRect, type WorldRect } from '../shared/geometry.ts';

/** Tile edge in device pixels (plan §5.2). */
export const TILE_SIZE_PX = 512;

/** Highest LOD, per plan §5.2: 512/2^9 = 1 world unit per tile at lod 9. */
export const MAX_LOD = 9;

/**
 * Coarsest LOD, derived from the plan's zoom floor (A5).
 *
 * `zoom × dpr` can be as small as `0.02 × 1`, whose LOD is
 * `floor(log2(0.02)) = -6`. A tile at that level spans 32,768 world units and is
 * still 512 device pixels on screen, so one screenful is a handful of tiles.
 */
export const MIN_LOD = Math.floor(Math.log2(0.02));

/** Half the addressable index range: `i` and `j` must land in `[-2^19, 2^19-1]`. */
const INDEX_LIMIT = 2 ** 19;

/** Bit widths of the packed key fields. */
const INDEX_BITS = 20;
const LOD_BITS = 4;

/** Bias that maps `[MIN_LOD, MAX_LOD]` onto `[0, 2^LOD_BITS - 1]`. */
const LOD_BIAS = -MIN_LOD;

export interface TileKey {
  readonly i: number;
  readonly j: number;
  /** Level of detail in `[MIN_LOD, MAX_LOD]`; negative levels are coarser. */
  readonly lod: number;
}

/**
 * Packs a tile address into a `Map` key.
 *
 * Throws rather than aliasing: two distinct tiles sharing a key would silently
 * draw the wrong content, which is far harder to debug than a refused input.
 * Callers near the world edge clamp with {@link clampTileIndex} first.
 *
 * The lod is biased by `-MIN_LOD` before packing, so the coarsest level keys as
 * `0` and every level yields a non-negative value. The bias is stored back in
 * the low {@link LOD_BITS} as the *biased* lod, so decoding can recover the
 * level and detect a corrupt key.
 *
 * @param i - Tile column index, `[-2^19, 2^19-1]`.
 * @param j - Tile row index, `[-2^19, 2^19-1]`.
 * @param lod - Level of detail, `[MIN_LOD, MAX_LOD]`.
 * @returns A non-negative safe integer, unique per tile.
 * @throws RangeError when any component is non-integer or out of range.
 */
export function encodeTileKey(i: number, j: number, lod: number): number {
  if (
    !Number.isInteger(i) ||
    !Number.isInteger(j) ||
    !Number.isInteger(lod) ||
    i < -INDEX_LIMIT ||
    i > INDEX_LIMIT - 1 ||
    j < -INDEX_LIMIT ||
    j > INDEX_LIMIT - 1 ||
    lod < MIN_LOD ||
    lod > MAX_LOD
  ) {
    throw new RangeError(
      `tile address out of range: i=${String(i)} j=${String(j)} lod=${String(lod)}`,
    );
  }
  const biasedI = i + INDEX_LIMIT;
  const biasedJ = j + INDEX_LIMIT;
  const biasedLod = lod + LOD_BIAS;
  return (
    ((biasedLod * 2 ** INDEX_BITS + biasedI) * 2 ** INDEX_BITS + biasedJ) * 2 ** LOD_BITS +
    biasedLod
  );
}

/**
 * Inverse of {@link encodeTileKey}.
 *
 * The lod is stored twice — in the high field and in the low {@link LOD_BITS} —
 * so that a key is non-negative for every valid address, and so a corrupt key is
 * detectable rather than silently decoding to a plausible tile. Both copies are
 * the *biased* lod; the returned address carries the real (possibly negative)
 * level.
 *
 * @param key - A key produced by {@link encodeTileKey}.
 * @returns The tile address.
 * @throws RangeError when the key is not a valid packed address.
 */
export function decodeTileKey(key: number): TileKey {
  if (!Number.isSafeInteger(key) || key < 0) {
    throw new RangeError(`not a packed tile key: ${String(key)}`);
  }
  const biasedLod = key % 2 ** LOD_BITS;
  const body = (key - biasedLod) / 2 ** LOD_BITS;
  const biasedJ = body % 2 ** INDEX_BITS;
  const packed = (body - biasedJ) / 2 ** INDEX_BITS;
  const lodFromHigh = Math.floor(packed / 2 ** INDEX_BITS);
  const biasedI = packed - lodFromHigh * 2 ** INDEX_BITS;
  const lod = biasedLod - LOD_BIAS;
  if (lodFromHigh !== biasedLod || lod < MIN_LOD || lod > MAX_LOD) {
    throw new RangeError(`packed tile key is inconsistent: ${String(key)}`);
  }
  return {
    i: biasedI - INDEX_LIMIT,
    j: biasedJ - INDEX_LIMIT,
    lod,
  };
}

/**
 * Clamps a tile index into the packed-key range.
 *
 * @param index - Any integer tile index.
 * @returns The index clamped to `[-2^19, 2^19-1]`.
 */
export function clampTileIndex(index: number): number {
  if (!Number.isFinite(index)) {
    return 0;
  }
  return Math.min(INDEX_LIMIT - 1, Math.max(-INDEX_LIMIT, Math.trunc(index)));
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
 * @param xWorld - World x.
 * @param yWorld - World y.
 * @param lod - Level of detail.
 * @returns The containing tile address, clamped to the addressable range.
 */
export function tileKeyAt(xWorld: number, yWorld: number, lod: number): TileKey {
  const span = tileSpanWorld(lod);
  return {
    i: clampTileIndex(Math.floor(xWorld / span)),
    j: clampTileIndex(Math.floor(yWorld / span)),
    lod,
  };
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
      tiles.push({ i: clampTileIndex(i), j: clampTileIndex(j), lod });
    }
  }
  return tiles;
}

/**
 * Chooses the LOD at which one world unit maps to about one device pixel.
 *
 * `lod = clamp(floor(log2(zoom · dpr)), MIN_LOD, MAX_LOD)` (plan §5.2, extended
 * downward by ADR 0011). `dpr` belongs here even though it is absent from the
 * projection: tiles are device-pixel bitmaps, so a retina display needs one LOD
 * step more at the same zoom.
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
      tiles.push({
        i: clampTileIndex(i),
        j: clampTileIndex(j),
        lod,
      });
    }
  }
  return tiles;
}
