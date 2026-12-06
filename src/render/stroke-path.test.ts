import fc from 'fast-check';
import { describe, expect, it } from 'vite-plus/test';
import type { PenStroke } from '../scene/index.ts';
import { buildPenStroke, layerId, objectId } from '../scene/index.ts';
import { tileWorldRect, type TileKey } from './tile-key.ts';
import { cullToTile, outlineInTileSpace, type OutlineStyle } from './stroke-path.ts';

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
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([0, 10]),
      ys: new Float32Array([0, 10]),
      pressure: null,
    },
    ...overrides,
  };
}

function ink(widthWorld: number): OutlineStyle {
  return { widthWorld, preset: 'ink' };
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
    // Plan §5.1 and ADR 0012: stored positions are offsets from the stroke's
    // origin, and the tile origin is subtracted from the recovered world point.
    // At lod 9 the tile span is one world unit, so this tile's origin is
    // (1e6, 1e6) and the stroke starts exactly there.
    const far = stroke({
      bbox: {
        minXWorld: 1_000_000,
        minYWorld: 1_000_000,
        maxXWorld: 1_000_001,
        maxYWorld: 1_000_001,
      },
      geometry: {
        origin: { xWorld: 1_000_000, yWorld: 1_000_000 },
        xs: new Float32Array([0, 1]),
        ys: new Float32Array([0, 1]),
        pressure: null,
      },
    });
    const tile: TileKey = { i: 1_000_000, j: 1_000_000, lod: 9 };
    const outline = outlineInTileSpace(far, ink(2), tile);
    // Every coordinate is now within two tile spans of the origin, i.e. tiny.
    // The stroke runs from the tile origin to one span away (the endpoint at
    // local x = 1) and the round cap bulges half a width further (another 1), so
    // the correct maximum is exactly 2. A much larger value here would mean the
    // world coordinate leaked into the path and lost float64 precision.
    for (const value of outline) {
      expect(Math.abs(value)).toBeLessThanOrEqual(2 + 1e-6);
    }
  });

  it('rasterizes a deep-zoom stroke built by the real pipeline without collapsing it', () => {
    // The end-to-end precision guard for ADR 0012: build a ten-device-pixel
    // stroke at the zoom ceiling far from the origin, then rasterize it into the
    // tile that contains it. The outline must span roughly the stroke's world
    // length plus its caps, not a sub-pixel smear.
    const zoom = 16_384;
    const worldPerPx = 1 / (zoom * 2);
    const base = { xWorld: 1_000_000, yWorld: 1_000_000 };
    const built = buildPenStroke(
      {
        id: objectId('deep'),
        layerId: layerId('base'),
        z: 0,
        styleId: 1,
        widthWorld: 2 / zoom,
        seed: 1,
        worldPerPx,
      },
      [
        { xWorld: base.xWorld, yWorld: base.yWorld },
        { xWorld: base.xWorld + 10 * worldPerPx, yWorld: base.yWorld },
      ],
    );
    const tile: TileKey = { i: 128_000_000, j: 128_000_000, lod: 16 };
    const outline = outlineInTileSpace(built, ink(2 / zoom), tile);
    expect(outline.length).toBeGreaterThan(6);
    const xs = outline.filter((_value, index) => index % 2 === 0);
    const span = Math.max(...xs) - Math.min(...xs);
    // Ten device px of centreline plus a half-width cap (2 px: a 2-CSS-px
    // setting at dpr 2) at each end is 14 px of ink; a collapsed stroke would
    // report one float32 quantum instead.
    expect(span).toBeGreaterThan(13 * worldPerPx);
    expect(span).toBeLessThan(15 * worldPerPx);
  });

  it('produces the same ink shape wherever the stroke sits, at the zoom ceiling', () => {
    // ADR 0012 regression, measured through the real pipeline. The outline
    // builder's direction noise floor is magnitude-relative; fed absolute world
    // coordinates near 1e6 at 16384x, every chord read as rounding noise and the
    // outline was locally rotated — a mean deviation of ~3 device px. Building
    // in stroke-local coordinates makes the shape translation-invariant.
    const zoom = 16_384;
    const worldPerPx = 1 / (zoom * 2);
    // lod 15 spans 0.015625 world units, so 1e6 is exactly tile 64,000,000.
    const tileSpan = 512 / 2 ** 15;
    expect(1_000_000 / tileSpan).toBe(64_000_000);
    const buildAt = (xWorld: number, yWorld: number): PenStroke =>
      buildPenStroke(
        {
          id: objectId(`at-${String(xWorld)}`),
          layerId: layerId('base'),
          z: 0,
          styleId: 1,
          widthWorld: 8 * worldPerPx,
          seed: 1,
          worldPerPx,
        },
        Array.from({ length: 41 }, (_value, step) => {
          const t = step / 40;
          return {
            xWorld: xWorld + t * 120 * worldPerPx,
            yWorld: yWorld + 60 * worldPerPx * Math.sin(t * Math.PI),
          };
        }),
      );
    const near = buildAt(0, 0);
    const far = buildAt(1_000_000, 1_000_000);
    // Rasterize each into the tile whose origin *is* the stroke's start, so both
    // outlines are expressed relative to their own first point.
    const nearOutline = outlineInTileSpace(near, ink(8 * worldPerPx), { i: 0, j: 0, lod: 15 });
    const farOutline = outlineInTileSpace(far, ink(8 * worldPerPx), {
      i: 64_000_000,
      j: 64_000_000,
      lod: 15,
    });
    expect(farOutline.length).toBe(nearOutline.length);
    let maxDeviationWorld = 0;
    for (let index = 0; index < nearOutline.length; index += 2) {
      maxDeviationWorld = Math.max(
        maxDeviationWorld,
        Math.hypot(
          (farOutline[index] ?? 0) - (nearOutline[index] ?? 0),
          (farOutline[index + 1] ?? 0) - (nearOutline[index + 1] ?? 0),
        ),
      );
    }
    // A tenth of a device pixel; the absolute-coordinate version deviated by
    // more than three full device pixels.
    expect(maxDeviationWorld / worldPerPx).toBeLessThan(0.1);
  });

  it('returns an even-length polygon closed on its first vertex', () => {
    const outline = outlineInTileSpace(stroke(), ink(4), tile0);
    expect(outline.length % 2).toBe(0);
    expect(outline[0]).toBeCloseTo(outline[outline.length - 2] ?? Number.NaN, 6);
    expect(outline[1]).toBeCloseTo(outline[outline.length - 1] ?? Number.NaN, 6);
  });

  it('widens the path by the style width in world units', () => {
    const line = stroke({
      bbox: { minXWorld: 0, minYWorld: -5, maxXWorld: 100, maxYWorld: 5 },
      geometry: {
        origin: { xWorld: 0, yWorld: 0 },
        xs: new Float32Array([0, 100]),
        ys: new Float32Array([0, 0]),
        pressure: null,
      },
    });
    const narrow = outlineInTileSpace(line, ink(2), tile0);
    const wide = outlineInTileSpace(line, ink(16), tile0);
    expect(wide.length).toBeGreaterThan(0);
    expect(extent(wide)).toBeGreaterThan(extent(narrow));
  });

  it('passes the pressure channel through so a tapered stroke stays tapered', () => {
    const tapered = stroke({
      geometry: {
        origin: { xWorld: 0, yWorld: 0 },
        xs: new Float32Array([0, 50, 100]),
        ys: new Float32Array([0, 0, 0]),
        pressure: new Float32Array([1, 0.5, 0.1]),
      },
    });
    const outline = outlineInTileSpace(tapered, ink(20), tile0);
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
    // Pressure 1 gives half-width 10; pressure 0.1 sits on the ink preset's
    // 0.35 floor, half-width 3.5. A uniform outline would measure the same at
    // both ends.
    expect(rimHalfWidth(0)).toBeGreaterThan(8);
    expect(rimHalfWidth(100)).toBeGreaterThan(3);
    expect(rimHalfWidth(100)).toBeLessThan(4);
  });

  it('returns an empty polygon for geometry with fewer than two points', () => {
    const dot = stroke({
      geometry: {
        origin: { xWorld: 0, yWorld: 0 },
        xs: new Float32Array([5]),
        ys: new Float32Array([5]),
        pressure: null,
      },
    });
    expect(outlineInTileSpace(dot, ink(4), tile0)).toEqual([]);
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
            stroke({ geometry: { origin: { xWorld: 0, yWorld: 0 }, xs, ys, pressure: null } }),
            ink(widthWorld),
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
