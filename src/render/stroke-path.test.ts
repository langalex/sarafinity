import fc from 'fast-check';
import { describe, expect, it } from 'vite-plus/test';
import type { PenStroke } from '../scene/index.ts';
import { layerId, objectId } from '../scene/index.ts';
import { tileWorldRect, type TileKey } from './tile-key.ts';
import { cullToTile, outlineInTileSpace } from './stroke-path.ts';

function stroke(overrides: Partial<PenStroke> = {}): PenStroke {
  return {
    kind: 'pen',
    id: objectId('s1'),
    layerId: layerId('base'),
    z: 0,
    bbox: { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 },
    styleId: 1,
    seed: 1,
    geometry: {
      xs: new Float32Array([0, 10]),
      ys: new Float32Array([0, 10]),
      pressure: null,
    },
    ...overrides,
  };
}

/** Tile (0,0,lod 0) covers world [0,512)². */
const tile0: TileKey = { i: 0, j: 0, lod: 0 };

describe('cullToTile', () => {
  it('keeps a stroke whose bbox lies inside the tile', () => {
    expect(cullToTile(stroke(), tile0)).toBe(true);
  });

  it('drops a stroke whose bbox is wholly outside the tile', () => {
    const far = stroke({
      bbox: { minXWorld: 2000, minYWorld: 2000, maxXWorld: 2010, maxYWorld: 2010 },
    });
    expect(cullToTile(far, tile0)).toBe(false);
  });

  it('keeps a stroke touching the tile edge, so no seam is left behind', () => {
    // A bbox ending exactly on x = 512 must still be drawn into tile (1,0).
    const touching = stroke({
      bbox: { minXWorld: 500, minYWorld: 100, maxXWorld: 512, maxYWorld: 200 },
    });
    expect(cullToTile(touching, { i: 1, j: 0, lod: 0 })).toBe(true);
  });

  it('keeps a stroke that merely crosses a tile corner', () => {
    const crossing = stroke({
      bbox: { minXWorld: 500, minYWorld: 500, maxXWorld: 520, maxYWorld: 520 },
    });
    expect(cullToTile(crossing, { i: 1, j: 1, lod: 0 })).toBe(true);
  });

  it('uses the tile span of the tile LOD, not its index alone', () => {
    // At lod 2, tile (2,2) covers [256,384)². A bbox at [300,310] is inside it.
    const near = stroke({
      bbox: { minXWorld: 300, minYWorld: 300, maxXWorld: 310, maxYWorld: 310 },
    });
    expect(cullToTile(near, { i: 2, j: 2, lod: 2 })).toBe(true);
    expect(cullToTile(near, { i: 2, j: 2, lod: 0 })).toBe(false);
  });
});

describe('outlineInTileSpace', () => {
  it('subtracts the tile origin so a far stroke keeps its local precision', () => {
    // Plan §5.1: rasterize in tile-local coordinates. At lod 9 the tile span is
    // one world unit, so this tile's origin is (1e6, 1e6).
    const far = stroke({
      bbox: {
        minXWorld: 1_000_000,
        minYWorld: 1_000_000,
        maxXWorld: 1_000_001,
        maxYWorld: 1_000_001,
      },
      geometry: {
        xs: new Float32Array([1_000_000, 1_000_001]),
        ys: new Float32Array([1_000_000, 1_000_001]),
        pressure: null,
      },
    });
    const tile: TileKey = { i: 1_000_000, j: 1_000_000, lod: 9 };
    const outline = outlineInTileSpace(far, 2, tile);
    // Every coordinate is now within two tile spans of the origin, i.e. tiny.
    // The stroke runs from the tile origin to one span away (the endpoint at
    // local x = 1) and the round cap bulges half a width further (another 1), so
    // the correct maximum is exactly 2. A much larger value here would mean the
    // world coordinate leaked into the path and lost float64 precision.
    for (const value of outline) {
      expect(Math.abs(value)).toBeLessThanOrEqual(2 + 1e-6);
    }
  });

  it('returns an even-length polygon closed on its first vertex', () => {
    const outline = outlineInTileSpace(stroke(), 4, tile0);
    expect(outline.length % 2).toBe(0);
    expect(outline[0]).toBeCloseTo(outline[outline.length - 2] ?? Number.NaN, 6);
    expect(outline[1]).toBeCloseTo(outline[outline.length - 1] ?? Number.NaN, 6);
  });

  it('widens the path by the style width in world units', () => {
    const line = stroke({
      bbox: { minXWorld: 0, minYWorld: -5, maxXWorld: 100, maxYWorld: 5 },
      geometry: { xs: new Float32Array([0, 100]), ys: new Float32Array([0, 0]), pressure: null },
    });
    const narrow = outlineInTileSpace(line, 2, tile0);
    const wide = outlineInTileSpace(line, 16, tile0);
    expect(wide.length).toBeGreaterThan(0);
    expect(extent(wide)).toBeGreaterThan(extent(narrow));
  });

  it('passes the pressure channel through so a tapered stroke stays tapered', () => {
    const tapered = stroke({
      geometry: {
        xs: new Float32Array([0, 50, 100]),
        ys: new Float32Array([0, 0, 0]),
        pressure: new Float32Array([1, 0.5, 0.1]),
      },
    });
    const outline = outlineInTileSpace(tapered, 20, tile0);
    // Measure the rim away from the round caps, which sweep every y through
    // zero and would mask the taper.
    const rimHalfWidth = (xPx: number): number => {
      let widest = 0;
      for (let index = 0; index < outline.length; index += 2) {
        const x = outline[index] ?? 0;
        const y = outline[index + 1] ?? 0;
        if (Math.abs(x - xPx) < 2) {
          widest = Math.max(widest, Math.abs(y));
        }
      }
      return widest;
    };
    // Pressure 1 gives half-width 10; pressure 0.1 sits on the outline's 0.15
    // floor, half-width 1.5. A uniform outline would measure the same at both.
    expect(rimHalfWidth(0)).toBeGreaterThan(8);
    expect(rimHalfWidth(100)).toBeGreaterThan(1);
    expect(rimHalfWidth(100)).toBeLessThan(3);
  });

  it('returns an empty polygon for geometry with fewer than two points', () => {
    const dot = stroke({
      geometry: { xs: new Float32Array([5]), ys: new Float32Array([5]), pressure: null },
    });
    expect(outlineInTileSpace(dot, 4, tile0)).toEqual([]);
  });

  it('never produces a non-finite coordinate for any finite geometry', () => {
    // Counted, not merely checked: an outline that came back empty would make
    // `every` vacuously true, and empty is exactly what a bug in the offsetter
    // would produce.
    let nonEmpty = 0;
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: -500, max: 500, noNaN: true }), { minLength: 4, maxLength: 20 }),
        fc.double({ min: 0.5, max: 40, noNaN: true }),
        (raw, widthWorld) => {
          const pairs = raw.length % 2 === 0 ? raw : raw.slice(0, -1);
          const xs = new Float32Array(pairs.filter((_v, i) => i % 2 === 0));
          const ys = new Float32Array(pairs.filter((_v, i) => i % 2 === 1));
          const outline = outlineInTileSpace(
            stroke({ geometry: { xs, ys, pressure: null } }),
            widthWorld,
            tile0,
          );
          if (outline.length > 0) {
            nonEmpty += 1;
          }
          return outline.every((value) => Number.isFinite(value));
        },
      ),
      { numRuns: 100 },
    );
    expect(nonEmpty).toBe(100);
  });
});

/** Largest extent on either axis, for comparing outline sizes. */
function extent(polygon: readonly number[]): number {
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < polygon.length; index += 2) {
    const x = polygon[index] ?? 0;
    const y = polygon[index + 1] ?? 0;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return Math.max(maxX - minX, maxY - minY);
}

describe('tile geometry helper', () => {
  it('agrees with tileWorldRect on the origin', () => {
    const rect = tileWorldRect({ i: 3, j: -2, lod: 1 });
    expect(rect.minXWorld).toBe(3 * 256);
    expect(rect.minYWorld).toBe(-2 * 256);
  });
});
