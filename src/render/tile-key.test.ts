import { describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/transform.ts';
import {
  MAX_LOD,
  MIN_LOD,
  TILE_SIZE_PX,
  ancestorsOf,
  idealLod,
  parentTile,
  tileKeyAt,
  tileSpanWorld,
  tileWorldRect,
  visibleTiles,
} from './tile-key.ts';
import { viewportWorldRect } from './viewport.ts';

describe('the LOD pyramid range', () => {
  it('reaches deep enough for the 16384x zoom ceiling at a retina density', () => {
    // ADR 0012: the ceiling is 16384x. At dpr 3 that is log2(49152), whose
    // floor is 15, so the pyramid must cover lod 15.
    expect(MAX_LOD).toBe(15);
  });

  it('still reaches the 0.02x zoom floor', () => {
    // Unchanged from the M1 pyramid: the coarsest level is derived from the
    // zoom floor, and the zoom range's lower bound did not move.
    expect(MIN_LOD).toBe(Math.floor(Math.log2(0.02)));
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

  it('keeps an index exact past the old 20-bit packing limit', () => {
    // ADR 0012: a packed 53-bit key held two 20-bit indices and a 4-bit lod.
    // Deep zoom needs indices in the tens of millions; they must not be clamped
    // to a stranger's tile (which would paint the wrong content silently).
    const tile = tileKeyAt(1_000_000, -1_000_000, 16);
    expect(tile).toEqual({ i: 128_000_000, j: -128_000_000, lod: 16 });
  });

  it('returns an integral address for a fractional world coordinate at deep zoom', () => {
    const tile = tileKeyAt(0.000_123, 0.000_456, 16);
    expect(Number.isInteger(tile.i)).toBe(true);
    expect(Number.isInteger(tile.j)).toBe(true);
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

  it('steps below lod 0 as zoom falls, so a tile stays 512 device pixels', () => {
    // One world unit maps to less than one device pixel below 1x: the screen
    // area covered by a lod-0 tile then exceeds its 512-pixel bitmap. A
    // coarser level keeps one tile per screenful at every zoom.
    expect(idealLod({ ...base, zoom: 0.5 })).toBe(-1);
    expect(idealLod({ ...base, zoom: 0.25 })).toBe(-2);
    expect(idealLod({ ...base, zoom: 0.1 })).toBe(-4);
  });

  it('reaches MIN_LOD at the plan zoom floor, where the clamp finally applies', () => {
    // 0.02 x dpr 1 is log2(0.02) ≈ -5.64, whose floor is -6 — exactly MIN_LOD.
    expect(MIN_LOD).toBe(-6);
    expect(idealLod({ ...base, zoom: 0.02 })).toBe(MIN_LOD);
    expect(idealLod({ ...base, zoom: 0.02, dpr: 2 })).toBe(-5);
  });

  it('clamps to the pyramid maximum at the zoom ceiling', () => {
    // 16384 x 2 is exactly 2^15, so a retina display at the ceiling lands on
    // MAX_LOD; nothing at or below the ceiling needs a coarser clamp.
    expect(idealLod({ ...base, zoom: 16_384, dpr: 2 })).toBe(MAX_LOD);
    expect(idealLod({ ...base, zoom: 16_384, dpr: 3 })).toBe(MAX_LOD);
    expect(idealLod({ ...base, zoom: 100_000, dpr: 4 })).toBe(MAX_LOD);
  });

  it('never returns a negative-or-fractional lod outside the supported range', () => {
    for (const zoom of [0.02, 0.5, 1, 1.5, 3, 17, 256, 4096, 16_384]) {
      const lod = idealLod({ ...base, zoom });
      expect(Number.isInteger(lod), `lod must be integral at zoom ${String(zoom)}`).toBe(true);
      expect(lod, `lod must not go below MIN_LOD at zoom ${String(zoom)}`).toBeGreaterThanOrEqual(
        MIN_LOD,
      );
      expect(lod, `lod must not exceed MAX_LOD at zoom ${String(zoom)}`).toBeLessThanOrEqual(
        MAX_LOD,
      );
    }
  });
});

describe('coarse-tile addressing', () => {
  it('gives a coarser tile a larger world span', () => {
    expect(tileSpanWorld(-1)).toBe(1024);
    expect(tileSpanWorld(MIN_LOD)).toBe(TILE_SIZE_PX * 2 ** -MIN_LOD);
  });

  it('covers a world rect at a negative LOD', () => {
    const rect = tileWorldRect({ i: -1, j: 0, lod: -1 });
    expect(rect).toEqual({
      minXWorld: -1024,
      minYWorld: 0,
      maxXWorld: 0,
      maxYWorld: 1024,
    });
  });

  it('walks from a coarse tile up to the coarsest root', () => {
    const chain = ancestorsOf({ i: 3, j: 1, lod: -2 });
    // Each step halves the index; floor(-3/2) is -2, so the walk stays on the
    // negative side and lands at the coarse root of the quadrant.
    expect(chain).toEqual([
      { i: 3, j: 1, lod: -2 },
      { i: 1, j: 0, lod: -3 },
      { i: 0, j: 0, lod: -4 },
      { i: 0, j: 0, lod: -5 },
      { i: 0, j: 0, lod: MIN_LOD },
    ]);
  });

  it('reports no parent for a tile already at the coarsest LOD', () => {
    expect(parentTile({ i: 2, j: -3, lod: MIN_LOD })).toBeUndefined();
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

  it('enumerates distinct far-corner tiles at the zoom ceiling instead of one clamped tile', () => {
    // ADR 0012 regression: the old 20-bit packed index clamped every tile near
    // world (1e6, 1e6) to the same address, so the viewport painted one tile.
    const ceiling: CameraState = {
      ...camera,
      centerWorldX: 1_000_000,
      centerWorldY: 1_000_000,
      zoom: 16_384,
      dpr: 2,
    };
    const tiles = visibleTiles(ceiling, 0);
    const addresses = new Set(tiles.map((tile) => `${tile.i},${tile.j}`));
    expect(tiles.length).toBeGreaterThan(0);
    expect(addresses.size).toBe(tiles.length);
  });

  it('keeps the visible set bounded at the zoom ceiling, so the cache can hold it', () => {
    const budgetTiles = 64;
    const ceiling: CameraState = {
      ...camera,
      zoom: 16_384,
      viewportWidthPx: 1366,
      viewportHeightPx: 1024,
      dpr: 2,
    };
    expect(visibleTiles(ceiling, 1).length).toBeLessThan(budgetTiles);
  });

  it('rejects a negative or fractional overscan', () => {
    expect(() => visibleTiles(camera, -1)).toThrow(/overscan/);
    expect(() => visibleTiles(camera, 1.5)).toThrow(/overscan/);
  });

  it('keeps the visible set bounded at every zoom, so the cache can hold it', () => {
    // The regression this guards: with the pyramid clamped at lod 0, the
    // visible set at 0.02x was 12,870 tiles (~12.9 GB of 1 MB bitmaps) against
    // a 64 MB cache. Tiles were evicted as fast as they rasterized, so ink
    // flickered and the fill loop never idled. One tile per screenful bounds
    // the set by viewport size, not by zoom.
    const budgetTiles = 64; // 64 MB cache / 1 MB per 512² RGBA tile
    const viewports: readonly (readonly [number, number, number])[] = [
      [1440, 900, 1], // desktop
      [1024, 768, 2], // the unit-test baseline at retina density
      [1366, 1024, 2], // R1, 11" iPad Pro
      [1180, 820, 2], // R2, iPad Air
    ];
    for (const [widthPx, heightPx, dpr] of viewports) {
      // A geometric sweep catches an off-by-one at a LOD boundary that round
      // zoom values would step over.
      for (let step = 0; step <= 60; step += 1) {
        const zoom = 0.02 * (16_384 / 0.02) ** (step / 60);
        const camera = {
          centerWorldX: 0,
          centerWorldY: 0,
          zoom,
          viewportWidthPx: widthPx,
          viewportHeightPx: heightPx,
          dpr,
        };
        const count = visibleTiles(camera, 1).length;
        expect(
          count,
          `visible tiles at zoom ${zoom.toFixed(4)} on ${String(widthPx)}x${String(heightPx)}@${String(dpr)}`,
        ).toBeLessThan(budgetTiles);
      }
    }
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

  it('still has a parent at lod 0, because the pyramid extends below it', async () => {
    const { parentTile } = await import('./tile-key.ts');
    expect(parentTile({ i: 4, j: 6, lod: 0 })).toEqual({ i: 2, j: 3, lod: -1 });
  });

  it('reports no parent for a tile at the coarsest LOD', async () => {
    const { parentTile } = await import('./tile-key.ts');
    expect(parentTile({ i: 4, j: 6, lod: MIN_LOD })).toBeUndefined();
  });
});
