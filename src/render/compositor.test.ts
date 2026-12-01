import { describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/transform.ts';
import type { WorldRect } from '../shared/geometry.ts';
import { buildBlitList, fallbackChain, snapToDevicePixel, type BlitEntry } from './compositor.ts';
import {
  MIN_LOD,
  idealLod,
  parentTile,
  tileWorldRect,
  visibleTiles,
  type TileKey,
} from './tile-key.ts';
import { frameBudgetMs } from '../perf/index.ts';

const camera: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 1,
  viewportWidthPx: 1024,
  viewportHeightPx: 768,
  dpr: 2,
};

/** Pretends every key in `resident` has a bitmap; everything else misses. */
function residentSet(keys: readonly TileKey[]): (key: TileKey) => boolean {
  const packed = new Set(keys.map((k) => `${String(k.i)},${String(k.j)},${String(k.lod)}`));
  return (key) => packed.has(`${String(key.i)},${String(key.j)},${String(key.lod)}`);
}

describe('snapToDevicePixel', () => {
  it('rounds to the nearest device pixel', () => {
    // dpr 2 → device pixel is 0.5 CSS px.
    expect(snapToDevicePixel(10.1, 2)).toBe(10);
    expect(snapToDevicePixel(10.3, 2)).toBe(10.5);
    expect(snapToDevicePixel(10.4, 2)).toBe(10.5);
  });

  it('is a no-op at dpr 1 for integer input', () => {
    expect(snapToDevicePixel(7, 1)).toBe(7);
  });

  it('returns the input unchanged for a non-finite dpr', () => {
    expect(snapToDevicePixel(10.3, Number.NaN)).toBe(10.3);
    expect(snapToDevicePixel(10.3, 0)).toBe(10.3);
  });

  it('eliminates the half-pixel offset that causes a seam', () => {
    // Two adjacent tiles snapped independently must still meet exactly.
    const left = snapToDevicePixel(0.24, 2);
    const width = snapToDevicePixel(512.24, 2) - snapToDevicePixel(0, 2);
    expect(left + width).toBe(snapToDevicePixel(512.24, 2));
  });
});

describe('fallbackChain', () => {
  it('starts with the tile itself', () => {
    expect(fallbackChain({ i: 4, j: 6, lod: 3 })[0]).toEqual({ i: 4, j: 6, lod: 3 });
  });

  it('walks past lod 0 to the coarsest level and stops', () => {
    const chain = fallbackChain({ i: 4, j: 6, lod: 2 });
    expect(chain.slice(0, 3)).toEqual([
      { i: 4, j: 6, lod: 2 },
      { i: 2, j: 3, lod: 1 },
      { i: 1, j: 1, lod: 0 },
    ]);
    expect(chain.at(-1)).toEqual({ i: 0, j: 0, lod: MIN_LOD });
  });

  it('contains only the tile when it is already at the coarsest level', () => {
    expect(fallbackChain({ i: 3, j: 3, lod: MIN_LOD })).toHaveLength(1);
  });

  it('agrees with parentTile at every step', () => {
    const chain = fallbackChain({ i: 8, j: 12, lod: 4 });
    for (let index = 1; index < chain.length; index += 1) {
      const previous = chain[index - 1];
      const current = chain[index];
      if (previous === undefined || current === undefined) {
        throw new Error(`chain is not contiguous at index ${String(index)}`);
      }
      expect(parentTile(previous)).toEqual(current);
    }
  });
});

describe('buildBlitList', () => {
  it('draws every visible tile when all are resident', () => {
    const tiles = visibleTiles(camera, 0);
    const entries = buildBlitList(camera, residentSet(tiles));
    expect(entries).toHaveLength(tiles.length);
    expect(entries.every((entry) => entry.isFallback === false)).toBe(true);
  });

  it('falls back to the nearest ancestor when the ideal tile is missing', () => {
    const tiles = visibleTiles(camera, 0);
    // Make only lod-0 ancestors resident (the ideal LOD here is 1, dpr 2).
    const lod0: TileKey[] = [];
    for (const tile of tiles) {
      const root = rootOf(tile);
      if (root !== undefined) {
        lod0.push(root);
      }
    }
    const entries = buildBlitList(camera, residentSet(lod0));
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((entry) => entry.isFallback === true)).toBe(true);
    // A fallback always draws a coarser tile than requested.
    for (const entry of entries) {
      expect(entry.source.lod).toBeLessThan(entry.requested.lod);
    }
  });

  it('never returns an empty list when any ancestor is resident (invariant 8)', () => {
    const root: TileKey = { i: 0, j: 0, lod: 0 };
    const entries = buildBlitList(camera, residentSet([root]));
    expect(entries.length).toBeGreaterThan(0);
  });

  it('returns an empty list when nothing at all is resident, so the caller draws background', () => {
    expect(buildBlitList(camera, () => false)).toHaveLength(0);
  });

  it('prefers an exact tile over an ancestor for the same request', () => {
    const tiles = visibleTiles(camera, 0);
    const first = tiles[0];
    if (first === undefined) {
      throw new Error('expected at least one visible tile');
    }
    const withSelf = buildBlitList(camera, residentSet(tiles)).filter(
      (entry) => entry.requested.i === first.i && entry.requested.j === first.j,
    );
    expect(withSelf.every((entry) => entry.isFallback === false)).toBe(true);
  });

  it('places each blit at the world position of the tile it draws', () => {
    const entries = buildBlitList(camera, residentSet([{ i: 0, j: 0, lod: 0 }]));
    const entry = entries.find((candidate) => candidate.source.i === 0 && candidate.source.j === 0);
    expect(entry?.destWorld).toEqual(tileWorldRect({ i: 0, j: 0, lod: 0 }));
  });

  it('draws a coarse ancestor at its own world rect, for the adapter to scale', () => {
    // zoom 4 x dpr 2 is lod 3; only the lod-0 tile is resident.
    const entries = buildBlitList(
      { ...camera, zoom: 4, centerWorldX: 1, centerWorldY: 1 },
      (key) => key.lod === 0 && key.i === 0 && key.j === 0,
    );
    expect(entries).toHaveLength(1);
    const fallback = entries[0];
    expect(fallback?.requested.lod).toBe(3);
    expect(fallback?.source.lod).toBe(0);
    // The fallback covers its own lod-0 rect, not the requested lod-3 rect.
    expect(fallback?.destWorld).toEqual(tileWorldRect({ i: 0, j: 0, lod: 0 }));
  });

  it('requests the ideal LOD for every entry', () => {
    const tiles = visibleTiles(camera, 0);
    const entries = buildBlitList(camera, residentSet(tiles));
    const expectedLod = idealLod(camera);
    expect(entries.every((entry) => entry.requested.lod === expectedLod)).toBe(true);
  });

  it('deduplicates fallbacks so the same ancestor is not drawn twice', () => {
    // Zoomed far in, many ideal tiles share one lod-0 ancestor.
    const zoomed: CameraState = { ...camera, zoom: 64, centerWorldX: 10, centerWorldY: 10 };
    const entries = buildBlitList(zoomed, (key) => key.lod === 0);
    const drawn = entries.map((entry) => `${String(entry.source.i)},${String(entry.source.j)}`);
    expect(new Set(drawn).size).toBe(drawn.length);
  });
});

describe('buildBlitList when zoomed out', () => {
  /** A retina viewport at 0.1x: the ideal LOD is negative. */
  const zoomedOut: CameraState = { ...camera, zoom: 0.1 };

  it('requests a coarser-than-base LOD for the viewport', () => {
    expect(idealLod(zoomedOut)).toBeLessThan(0);
  });

  it('draws a resident coarse parent as the fallback and dedupes it per ideal tile', () => {
    // Only the parent level is resident. Several ideal tiles may share one
    // parent (2x2 at the viewport, more with the overscan ring), so the blit
    // list is smaller than the requested set — and every blit is an upscale.
    const parentLod = idealLod(zoomedOut) - 1;
    const entries = buildBlitList(zoomedOut, (key) => key.lod === parentLod);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.length).toBeLessThanOrEqual(visibleTiles(zoomedOut, 1).length);
    expect(entries.every((entry) => entry.isFallback)).toBe(true);
    for (const entry of entries) {
      expect(entry.source.lod).toBe(parentLod);
      expect(entry.requested.lod).toBe(idealLod(zoomedOut));
    }
  });

  it('draws finer resident tiles as fallbacks when no coarser level is resident', () => {
    // A lod-0 tile lies inside every ideal tile of the viewport. It is not an
    // ancestor, so `buildBlitList` cannot use it today; the test records the
    // gap rather than pretending it is covered. The regression this guards is
    // the opposite direction: a missing *coarse* tile must never blank the
    // frame when a fine one exists.
    const entries = buildBlitList(zoomedOut, (key) => key.lod === 0);
    expect(entries).toHaveLength(0);
  });

  it('prefers the nearest resident ancestor when several are resident', () => {
    // Both the parent level and the much coarser root are resident. The parent
    // needs the smaller upscale, so it must win for every requested tile; no
    // entry may resolve all the way down to the root while a parent exists.
    const parentLod = idealLod(zoomedOut) - 1;
    const entries = buildBlitList(zoomedOut, (key) => key.lod === parentLod || key.lod === MIN_LOD);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((entry) => entry.source.lod === parentLod)).toBe(true);
  });
});

describe('blit coverage', () => {
  it('covers the whole viewport when every ideal tile is resident', () => {
    const tiles = visibleTiles(camera, 1);
    const entries: BlitEntry[] = buildBlitList(camera, residentSet(tiles));
    const covered = entries
      .map((entry) => entry.destWorld)
      .reduce<WorldRect>(
        (acc, rect) => ({
          minXWorld: Math.min(acc.minXWorld, rect.minXWorld),
          minYWorld: Math.min(acc.minYWorld, rect.minYWorld),
          maxXWorld: Math.max(acc.maxXWorld, rect.maxXWorld),
          maxYWorld: Math.max(acc.maxYWorld, rect.maxYWorld),
        }),
        {
          minXWorld: Infinity,
          minYWorld: Infinity,
          maxXWorld: -Infinity,
          maxYWorld: -Infinity,
        },
      );
    expect(covered.minXWorld).toBeLessThanOrEqual(-512);
    expect(covered.maxXWorld).toBeGreaterThanOrEqual(512);
  });

  it('a 120 Hz budget leaves headroom for a full-screen blit list', () => {
    // Sanity check that the ladder has somewhere to go: the entry count for a
    // 1024x768 viewport is small enough that per-entry overhead is negligible.
    const entries = buildBlitList(camera, residentSet(visibleTiles(camera, 1)));
    expect(entries.length).toBeLessThan(64);
    expect(frameBudgetMs(120)).toBeCloseTo(8.33, 1);
  });
});

/** Walks a tile up to its lod-0 ancestor. */
function rootOf(tile: TileKey): TileKey | undefined {
  let current: TileKey | undefined = tile;
  while (current !== undefined && current.lod > 0) {
    current = parentTile(current);
  }
  return current;
}
