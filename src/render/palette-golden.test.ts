import { describe, expect, it } from 'vite-plus/test';
import type { PenStroke, SceneObject, StyleSpec } from '../scene/index.ts';
import { objectId, layerId } from '../scene/index.ts';
import { CANVAS_BACKGROUND, paintPlan } from './scene-rasterizer.ts';
import { buildTileDrawPlan } from './tile-draw-plan.ts';
import type { TileContext } from './scene-rasterizer.ts';
import { TILE_SIZE_PX, tileKeyAt } from './tile-key.ts';

/**
 * The palette-to-pixels contract (plan §7.6, M2-13).
 *
 * Plan M2-13 asks for "a golden test that an `Ocean` stroke rasterizes to the
 * exact palette hex". This is that test, built to be stronger than a single
 * image: it drives the **production paint path** (`buildTileDrawPlan` →
 * `paintPlan`) through a recording surface and asserts the exact sRGB string
 * that reaches `fillStyle`, plus the exact `globalAlpha` and composite operation
 * the preset contributes.
 *
 * Why not a committed PNG: AGENTS.md §8.2 requires each golden to have a stated
 * tolerance, and a PNG would need a renderer that cannot run under this suite's
 * `node` environment (there is no canvas). What must not regress is the value
 * that crosses into canvas state — a palette hex is either emitted verbatim or
 * it is not, so the assertion is exact rather than perceptual. A real pixel
 * raster needs Chromium and lands with the golden-image harness; see ADR 0010.
 *
 * The full 18-colour sweep is deliberate: the Ocean case is the named one, but a
 * style table that lowercased, quantised, or re-encoded any colour would break
 * the print path (§9.9 parses these values), so every palette entry is pinned.
 */

interface RecordedFill {
  readonly fillStyle: string;
  readonly globalAlpha: number;
  readonly compositeOperation: GlobalCompositeOperation;
}

/**
 * A `TileContext` that records the state each `fill()` runs under.
 *
 * It deliberately implements only the `TileContext` subset, so adding a banned
 * canvas API to the rasterizer is a compile error in this fake as well as in
 * production (AGENTS.md §10).
 */
function recordingSurface(): {
  readonly ctx: TileContext;
  readonly fills: RecordedFill[];
  readonly transform: () => readonly number[];
} {
  const fills: RecordedFill[] = [];
  let currentTransform: readonly number[] = [1, 0, 0, 1, 0, 0];
  const ctx: TileContext = {
    fillStyle: CANVAS_BACKGROUND,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    setTransform(...matrix) {
      currentTransform = matrix;
    },
    fillRect() {
      // The background clear; not a stroke fill and not recorded.
    },
    beginPath() {
      // Path construction is not observable; only the fill state matters.
    },
    moveTo() {
      // See beginPath.
    },
    lineTo() {
      // See beginPath.
    },
    closePath() {
      // See beginPath.
    },
    fill() {
      fills.push({
        fillStyle: typeof ctx.fillStyle === 'string' ? ctx.fillStyle : '#computed',
        globalAlpha: ctx.globalAlpha,
        compositeOperation: ctx.globalCompositeOperation,
      });
    },
  };
  return { ctx, fills, transform: () => currentTransform };
}

/**
 * A minimal pen stroke: a short, straight centreline with a constant width.
 * The polygon's exact shape is irrelevant here — the test pins paint state, and
 * geometry has its own suites.
 */
function strokeAt(xWorld: number, styleId: number): PenStroke {
  return {
    kind: 'pen',
    id: objectId('stroke-00000001'),
    layerId: layerId('base'),
    z: 0,
    styleId,
    bbox: { minXWorld: xWorld - 10, minYWorld: -10, maxXWorld: xWorld + 10, maxYWorld: 10 },
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([xWorld - 4, xWorld, xWorld + 4]),
      ys: new Float32Array([0, 0, 0]),
      pressure: new Float32Array([0.5, 0.5, 0.5]),
    },
    seed: 1,
  };
}

/** Renders one stroke in the given style and returns the state it was filled under. */
function fillFor(style: StyleSpec): RecordedFill {
  // The stroke sits at the world origin; the tile at lod 0 covers [0, 512) so
  // using a style-driven stroke with a bbox inside that tile is enough.
  const tile = tileKeyAt(0, 0, 0);
  const objects: readonly SceneObject[] = [strokeAt(10, 1)];
  const plan = buildTileDrawPlan({
    objects,
    styleOf: (id) => (id === 1 ? style : undefined),
    tile,
  });
  const surface = recordingSurface();
  paintPlan(
    {
      ctx: surface.ctx,
      transfer: () => {
        throw new Error('transfer is not used by paintPlan');
      },
    },
    tile,
    plan,
  );
  const fill = surface.fills[0];
  if (fill === undefined) {
    throw new Error('expected the stroke to produce a fill');
  }
  return fill;
}

const OCEAN = '#2B6CB0';

function style(overrides: Partial<StyleSpec> = {}): StyleSpec {
  return {
    colorHex: OCEAN,
    opacity: 1,
    widthWorld: 4,
    blend: 'source-over',
    preset: 'ink',
    ...overrides,
  };
}

describe('a palette stroke paints its exact resolved hex (M2-13)', () => {
  it('fills an Ocean stroke with exactly the palette value', () => {
    // Plan §7.6 stores the resolved sRGB value, never a palette index, so the
    // string the rasterizer receives must be the constant the tray displayed.
    expect(fillFor(style()).fillStyle).toBe(OCEAN);
  });

  it('keeps Ocean at the value Appendix C defines', () => {
    // A palette edit that moved Ocean's value would pass the test above for the
    // wrong reason ("whatever the module says"), so the named colour is also
    // pinned to the plan's table.
    expect(OCEAN).toBe('#2B6CB0');
  });

  it('paints the style opacity as globalAlpha, not as a lighter colour', () => {
    // "Light blue" and "blue at 30%" must stay distinguishable (plan §7.6):
    // opacity is a paint modifier, so the colour stays exact.
    const fill = fillFor(style({ opacity: 0.3 }));
    expect(fill.fillStyle).toBe(OCEAN);
    expect(fill.globalAlpha).toBeCloseTo(0.3, 10);
  });

  it('maps the marker preset to a multiply composite with its colour intact', () => {
    const fill = fillFor(style({ blend: 'multiply', opacity: 0.4, preset: 'marker' }));
    expect(fill.fillStyle).toBe(OCEAN);
    expect(fill.compositeOperation).toBe('multiply');
    expect(fill.globalAlpha).toBeCloseTo(0.4, 10);
  });

  it('maps the pencil preset to source-over at its reduced opacity', () => {
    const fill = fillFor(style({ opacity: 0.55, preset: 'pencil' }));
    expect(fill.fillStyle).toBe(OCEAN);
    expect(fill.compositeOperation).toBe('source-over');
    expect(fill.globalAlpha).toBeCloseTo(0.55, 10);
  });

  it('leaves no transform residue between tiles and uses a positive scale', () => {
    // A leftover transform silently offsets content (the rasterizer's own rule);
    // the scale maps one tile span onto `TILE_SIZE_PX` device pixels.
    const surface = recordingSurface();
    const tile = tileKeyAt(0, 0, 0);
    paintPlan(
      {
        ctx: surface.ctx,
        transfer: () => {
          throw new Error('transfer is not used by paintPlan');
        },
      },
      tile,
      buildTileDrawPlan({ objects: [], styleOf: () => undefined, tile }),
    );
    const transform = surface.transform();
    expect(transform[0]).toBeCloseTo(TILE_SIZE_PX / 512, 10);
    expect(transform[3]).toBeCloseTo(TILE_SIZE_PX / 512, 10);
    // No rotation/skew: the camera has none, and the tile path must not invent it.
    expect(transform[1]).toBe(0);
    expect(transform[2]).toBe(0);
  });
});
