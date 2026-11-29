import { describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/transform.ts';
import {
  TILE_SIZE_PX,
  decodeTileKey,
  encodeTileKey,
  idealLod,
  tileKeyAt,
  tileWorldRect,
  visibleTiles,
} from './tile-key.ts';
import { viewportWorldRect } from './viewport.ts';

describe('encodeTileKey / decodeTileKey', () => {
  it('round-trips a representative key', () => {
    const key = encodeTileKey(12, -7, 3);
    expect(decodeTileKey(key)).toEqual({ i: 12, j: -7, lod: 3 });
  });

  it('round-trips the origin', () => {
    expect(decodeTileKey(encodeTileKey(0, 0, 0))).toEqual({ i: 0, j: 0, lod: 0 });
  });

  it('round-trips negative indices, which are valid west/north of the origin', () => {
    expect(decodeTileKey(encodeTileKey(-5, -9, 2))).toEqual({ i: -5, j: -9, lod: 2 });
  });

  it('round-trips extremes without losing precision', () => {
    const key = encodeTileKey(524287, -524288, 9);
    expect(decodeTileKey(key)).toEqual({ i: 524287, j: -524288, lod: 9 });
  });

  it('produces distinct keys for distinct tuples', () => {
    const keys = new Set([
      encodeTileKey(1, 0, 0),
      encodeTileKey(0, 1, 0),
      encodeTileKey(0, 0, 1),
      encodeTileKey(-1, 0, 0),
    ]);
    expect(keys.size).toBe(4);
  });

  it('keeps every key inside the safe-integer range so a Map key survives', () => {
    // 524288 is deliberately absent: it is out of the addressable range and
    // rejected above, since aliasing it would draw the wrong tile.
    for (const [i, j, lod] of [
      [524287, -524288, 9],
      [-524288, 524287, 9],
      [0, 0, 0],
      [524287, 524287, 9],
    ] as const) {
      const key = encodeTileKey(i, j, lod);
      expect(Number.isSafeInteger(key)).toBe(true);
    }
  });

  it('rejects an index outside the packed range instead of aliasing another tile', () => {
    expect(() => encodeTileKey(524288, 0, 0)).toThrow(/out of range/);
    expect(() => encodeTileKey(0, -524289, 0)).toThrow(/out of range/);
    expect(() => encodeTileKey(0, 0, 10)).toThrow(/out of range/);
    expect(() => encodeTileKey(0, 0, -1)).toThrow(/out of range/);
  });

  it('rejects a fractional index rather than truncating silently', () => {
    expect(() => encodeTileKey(1.5, 0, 0)).toThrow(/out of range/);
  });
});

describe('tileKeyAt', () => {
  it('maps a world point to the tile containing it', () => {
    // At lod 0 a tile covers 512 world units.
    expect(tileKeyAt(0, 0, 0)).toEqual({ i: 0, j: 0, lod: 0 });
    expect(tileKeyAt(511.9, 511.9, 0)).toEqual({ i: 0, j: 0, lod: 0 });
    expect(tileKeyAt(512, 512, 0)).toEqual({ i: 1, j: 1, lod: 0 });
  });

  it('uses floor, not truncation, west and north of the origin', () => {
    // -1 world unit is in tile -1, not tile 0.
    expect(tileKeyAt(-1, -1, 0)).toEqual({ i: -1, j: -1, lod: 0 });
    expect(tileKeyAt(-512, -512, 0)).toEqual({ i: -1, j: -1, lod: 0 });
    expect(tileKeyAt(-513, -513, 0)).toEqual({ i: -2, j: -2, lod: 0 });
  });

  it('halves the tile span per LOD step', () => {
    // lod 1 → 256 world units per tile.
    expect(tileKeyAt(256, 0, 1)).toEqual({ i: 1, j: 0, lod: 1 });
    expect(tileKeyAt(255.9, 0, 1)).toEqual({ i: 0, j: 0, lod: 1 });
  });
});

describe('tileWorldRect', () => {
  it('covers 512 world units at lod 0', () => {
    expect(tileWorldRect({ i: 0, j: 0, lod: 0 })).toEqual({
      minXWorld: 0,
      minYWorld: 0,
      maxXWorld: TILE_SIZE_PX,
      maxYWorld: TILE_SIZE_PX,
    });
  });

  it('aligns tiles edge to edge with no gap and no overlap', () => {
    const left = tileWorldRect({ i: 0, j: 0, lod: 0 });
    const right = tileWorldRect({ i: 1, j: 0, lod: 0 });
    expect(left.maxXWorld).toBe(right.minXWorld);
  });

  it('scales the span down with LOD', () => {
    const rect = tileWorldRect({ i: 0, j: 0, lod: 2 });
    expect(rect.maxXWorld - rect.minXWorld).toBe(128);
  });

  it('places a negative-index tile entirely in negative world space', () => {
    const rect = tileWorldRect({ i: -1, j: -1, lod: 0 });
    expect(rect.maxXWorld).toBe(0);
    expect(rect.maxYWorld).toBe(0);
  });

  it('lies exactly on top of the parent tile at the next LOD down', () => {
    const child = tileWorldRect({ i: 2, j: 3, lod: 2 });
    const parent = tileWorldRect({ i: 1, j: 1, lod: 1 });
    expect(child.minXWorld).toBeGreaterThanOrEqual(parent.minXWorld);
    expect(child.maxXWorld).toBeLessThanOrEqual(parent.maxXWorld);
    expect(child.minYWorld).toBeGreaterThanOrEqual(parent.minYWorld);
    expect(child.maxYWorld).toBeLessThanOrEqual(parent.maxYWorld);
  });
});

describe('idealLod', () => {
  const base: CameraState = {
    centerWorldX: 0,
    centerWorldY: 0,
    zoom: 1,
    viewportWidthPx: 1024,
    viewportHeightPx: 768,
    dpr: 1,
  };

  it('is 0 when one world unit maps to one device pixel', () => {
    expect(idealLod(base)).toBe(0);
  });

  it('steps up as zoom increases so a world unit stays ~1 device pixel', () => {
    expect(idealLod({ ...base, zoom: 2 })).toBe(1);
    expect(idealLod({ ...base, zoom: 4.9 })).toBe(2);
    expect(idealLod({ ...base, zoom: 8 })).toBe(3);
  });

  it('accounts for dpr, because tiles are device pixels', () => {
    expect(idealLod({ ...base, dpr: 2 })).toBe(1);
    expect(idealLod({ ...base, zoom: 4, dpr: 2 })).toBe(3);
  });

  it('clamps to lod 0 when zoomed far out', () => {
    expect(idealLod({ ...base, zoom: 0.02 })).toBe(0);
  });

  it('clamps to the plan maximum of lod 9', () => {
    expect(idealLod({ ...base, zoom: 256, dpr: 2 })).toBe(9);
  });

  it('never returns a negative or fractional lod', () => {
    for (const zoom of [0.02, 0.5, 1, 1.5, 3, 17, 256]) {
      const lod = idealLod({ ...base, zoom });
      expect(Number.isInteger(lod)).toBe(true);
      expect(lod).toBeGreaterThanOrEqual(0);
      expect(lod).toBeLessThanOrEqual(9);
    }
  });
});

describe('viewportWorldRect', () => {
  const camera: CameraState = {
    centerWorldX: 0,
    centerWorldY: 0,
    zoom: 1,
    viewportWidthPx: 1024,
    viewportHeightPx: 768,
    dpr: 1,
  };

  it('covers the viewport symmetric about the center', () => {
    expect(viewportWorldRect(camera)).toEqual({
      minXWorld: -512,
      minYWorld: -384,
      maxXWorld: 512,
      maxYWorld: 384,
    });
  });

  it('shrinks as zoom increases', () => {
    // 1024 CSS px at zoom 2 covers 512 world units.
    const zoomed = viewportWorldRect({ ...camera, zoom: 2 });
    expect(zoomed.maxXWorld - zoomed.minXWorld).toBe(512);
  });

  it('follows a panned center', () => {
    const panned = viewportWorldRect({ ...camera, centerWorldX: 1000 });
    expect(panned.minXWorld).toBe(488);
    expect(panned.maxXWorld).toBe(1512);
  });
});

describe('visibleTiles', () => {
  const camera: CameraState = {
    centerWorldX: 0,
    centerWorldY: 0,
    zoom: 1,
    viewportWidthPx: 1024,
    viewportHeightPx: 768,
    dpr: 1,
  };

  it('enumerates the tiles covering a viewport straddling four tiles', () => {
    const tiles = visibleTiles(camera, 0);
    // Viewport is x∈[-512,512], y∈[-384,384] at lod 0 → tiles i∈[-1,0], j∈[-1,0].
    expect(tiles).toHaveLength(4);
    const keys = new Set(tiles.map((t) => `${String(t.i)},${String(t.j)}`));
    expect(keys).toEqual(new Set(['-1,-1', '-1,0', '0,-1', '0,0']));
  });

  it('includes a full one-tile ring of overscan by default', () => {
    const tiles = visibleTiles(camera, 1);
    // 4 visible tiles, expanded by one tile on each side → 4x4 = 16.
    expect(tiles).toHaveLength(16);
  });

  it('honors an overscan of zero', () => {
    expect(visibleTiles(camera, 0)).toHaveLength(4);
  });

  it('returns every tile at the ideal LOD, not a mixed set', () => {
    const tiles = visibleTiles({ ...camera, zoom: 4 }, 0);
    for (const tile of tiles) {
      expect(tile.lod).toBe(idealLod({ ...camera, zoom: 4 }));
    }
  });

  it('returns a bounded count for a far-off-center viewport', () => {
    const tiles = visibleTiles({ ...camera, centerWorldX: 1e6, centerWorldY: 1e6 }, 1);
    expect(tiles.length).toBeGreaterThan(0);
    expect(tiles.length).toBeLessThan(400);
  });

  it('rejects a negative or fractional overscan', () => {
    expect(() => visibleTiles(camera, -1)).toThrow(/overscan/);
    expect(() => visibleTiles(camera, 1.5)).toThrow(/overscan/);
  });

  it('covers the entire viewport rect with the returned tiles', () => {
    const view = viewportWorldRect(camera);
    const tiles = visibleTiles(camera, 0);
    const bounds = tiles.reduce(
      (acc, tile) => {
        const rect = tileWorldRect(tile);
        return {
          minXWorld: Math.min(acc.minXWorld, rect.minXWorld),
          minYWorld: Math.min(acc.minYWorld, rect.minYWorld),
          maxXWorld: Math.max(acc.maxXWorld, rect.maxXWorld),
          maxYWorld: Math.max(acc.maxYWorld, rect.maxYWorld),
        };
      },
      { minXWorld: Infinity, minYWorld: Infinity, maxXWorld: -Infinity, maxYWorld: -Infinity },
    );
    expect(bounds.minXWorld).toBeLessThanOrEqual(view.minXWorld);
    expect(bounds.minYWorld).toBeLessThanOrEqual(view.minYWorld);
    expect(bounds.maxXWorld).toBeGreaterThanOrEqual(view.maxXWorld);
    expect(bounds.maxYWorld).toBeGreaterThanOrEqual(view.maxYWorld);
  });
});

describe('ancestor fallback', () => {
  it('names the parent tile of a key', async () => {
    const { parentTile } = await import('./tile-key.ts');
    expect(parentTile({ i: 4, j: 6, lod: 2 })).toEqual({ i: 2, j: 3, lod: 1 });
  });

  it('reports no parent for a lod-0 tile', async () => {
    const { parentTile } = await import('./tile-key.ts');
    expect(parentTile({ i: 4, j: 6, lod: 0 })).toBeUndefined();
  });
});
