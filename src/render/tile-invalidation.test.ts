import { describe, expect, it } from 'vite-plus/test';
import type { WorldRect } from '../shared/index.ts';
import {
  MIN_LOD,
  ancestorsOf,
  tilesInvalidatedBy,
  tileSpanWorld,
  type TileKey,
} from './tile-key.ts';

function rect(
  minXWorld: number,
  minYWorld: number,
  maxXWorld: number,
  maxYWorld: number,
): WorldRect {
  return { minXWorld, minYWorld, maxXWorld, maxYWorld };
}

/** A tile address, spelled out so a test reads as geometry rather than packing. */
function tile(i: number, j: number, lod: number): TileKey {
  return { i, j, lod };
}

/** True when `covered` appears in `tiles`, by value. */
function includes(tiles: readonly TileKey[], covered: TileKey): boolean {
  return tiles.some((t) => t.i === covered.i && t.j === covered.j && t.lod === covered.lod);
}

describe('tilesInvalidatedBy', () => {
  it('names the single tile an edit wholly inside one tile touches', () => {
    // Tile (0,0,lod 0) covers [0,512)². An edit at [10,20) is inside it.
    const tiles = tilesInvalidatedBy(rect(10, 20, 30, 40), 0);
    expect(tiles).toHaveLength(1);
    expect(tiles[0]).toEqual({ i: 0, j: 0, lod: 0 });
  });

  it('names every tile an edit straddling a boundary appears in', () => {
    // Crossing x = 512 touches the tile on each side.
    const tiles = tilesInvalidatedBy(rect(500, 10, 520, 20), 0);
    expect(tiles).toHaveLength(2);
    expect(includes(tiles, tile(0, 0, 0))).toBe(true);
    expect(includes(tiles, tile(1, 0, 0))).toBe(true);
  });

  it('treats an edit ending exactly on a boundary as belonging to the next tile too', () => {
    // Touching rects intersect (shared/geometry.ts): a stroke ending on x = 512
    // must be redrawn into tile i = 1 or a one-pixel seam appears.
    const tiles = tilesInvalidatedBy(rect(400, 100, 512, 200), 0);
    expect(includes(tiles, tile(0, 0, 0))).toBe(true);
    expect(includes(tiles, tile(1, 0, 0))).toBe(true);
  });

  it('uses the tile span of the requested LOD, not of lod 0', () => {
    // At lod 2 the span is 512 / 4 = 128 world units, so [0,128) is one tile.
    expect(tileSpanWorld(2)).toBe(128);
    const tiles = tilesInvalidatedBy(rect(10, 10, 20, 20), 2);
    expect(tiles).toHaveLength(1);
    expect(tiles[0]?.lod).toBe(2);
  });

  it('names a tile on the negative side of the origin for negative coordinates', () => {
    const tiles = tilesInvalidatedBy(rect(-20, -20, -10, -10), 0);
    expect(tiles[0]).toEqual({ i: -1, j: -1, lod: 0 });
  });

  it('returns nothing for the empty rect, so a no-op edit invalidates no tile', () => {
    const empty = rect(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, -1, -1);
    expect(tilesInvalidatedBy(empty, 0)).toEqual([]);
  });

  it('accepts a coarser-than-base LOD, which zoom-out edits use', () => {
    // At lod -1 the span is 1024 world units, so a small edit is one tile.
    const tiles = tilesInvalidatedBy(rect(10, 10, 20, 20), -1);
    expect(tiles).toHaveLength(1);
    expect(tiles[0]).toEqual({ i: 0, j: 0, lod: -1 });
  });

  it('rejects an unusable LOD instead of producing aliased keys', () => {
    expect(() => tilesInvalidatedBy(rect(0, 0, 1, 1), MIN_LOD - 1)).toThrow(RangeError);
    expect(() => tilesInvalidatedBy(rect(0, 0, 1, 1), 1.5)).toThrow(RangeError);
  });

  it('rejects a non-finite edit rect rather than indexing an unbounded tile set', () => {
    expect(() => tilesInvalidatedBy(rect(Number.NaN, 0, 1, 1), 0)).toThrow(RangeError);
  });
});

describe('ancestorsOf', () => {
  it('walks from the tile past lod 0 to the coarsest root, coarsest last', () => {
    // Every cached ancestor of an edited tile shows stale content, so all of
    // them must be reconsidered, not just the ideal-LOD tile. The chain now
    // continues below lod 0, because coarse tiles can be resident too.
    const chain = ancestorsOf(tile(4, 6, 2));
    expect(chain.slice(0, 3)).toEqual([tile(4, 6, 2), tile(2, 3, 1), tile(1, 1, 0)]);
    expect(chain.at(-1)).toEqual(tile(0, 0, MIN_LOD));
    expect(chain).toHaveLength(2 - MIN_LOD + 1);
  });

  it('returns the tile and every coarser level when starting at lod 0', () => {
    const chain = ancestorsOf(tile(3, 5, 0));
    expect(chain[0]).toEqual(tile(3, 5, 0));
    expect(chain.at(-1)).toEqual(tile(0, 0, MIN_LOD));
  });

  it('never mixes negative descendants into the chain', () => {
    // Math.floor, not truncation: tile -1 halves to -1, not 0.
    const chain = ancestorsOf(tile(-1, -1, 1));
    expect(chain.slice(0, 2)).toEqual([tile(-1, -1, 1), tile(-1, -1, 0)]);
    // Floor(-1/2) = -1, so every coarser level stays in the -1,-1 quadrant.
    expect(chain.every((entry) => entry.i <= 0 && entry.j <= 0)).toBe(true);
  });

  it('returns just the tile at the coarsest LOD', () => {
    expect(ancestorsOf(tile(0, 0, MIN_LOD))).toEqual([tile(0, 0, MIN_LOD)]);
  });
});
