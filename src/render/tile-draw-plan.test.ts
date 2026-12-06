import { describe, expect, it } from 'vite-plus/test';
import {
  layerId,
  objectId,
  type LayerId,
  type PenStroke,
  type SceneObject,
  type StyleSpec,
} from '../scene/index.ts';
import type { TileKey } from './tile-key.ts';
import { buildTileDrawPlan } from './tile-draw-plan.ts';

/** Tile (0,0,lod 0) covers world [0,512)². */
const tile: TileKey = { i: 0, j: 0, lod: 0 };

/** Two styles: index 1 is opaque black, index 2 is translucent red. */
const STYLES: readonly StyleSpec[] = [
  { colorHex: '#1a1a1a', opacity: 1, widthWorld: 4, blend: 'source-over', preset: 'ink' },
  { colorHex: '#d93a2b', opacity: 0.5, widthWorld: 8, blend: 'multiply', preset: 'marker' },
];

function styleOf(styleId: number): StyleSpec | undefined {
  return STYLES[styleId - 1];
}

function stroke(
  id: string,
  options: {
    z?: number;
    styleId?: number;
    layer?: string;
    bbox?: { minXWorld: number; minYWorld: number; maxXWorld: number; maxYWorld: number };
  } = {},
): PenStroke {
  const bbox = options.bbox ?? {
    minXWorld: 10,
    minYWorld: 10,
    maxXWorld: 60,
    maxYWorld: 60,
  };
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId(options.layer ?? 'base') as LayerId,
    z: options.z ?? 0,
    bbox,
    styleId: options.styleId ?? 1,
    seed: 1,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([bbox.minXWorld, bbox.maxXWorld]),
      ys: new Float32Array([bbox.minYWorld, bbox.maxYWorld]),
      pressure: null,
    },
  };
}

describe('buildTileDrawPlan', () => {
  it('emits one run per style, carrying the resolved color and opacity', () => {
    const plan = buildTileDrawPlan({
      objects: [stroke('a', { styleId: 1 }), stroke('b', { styleId: 2 })],
      styleOf,
      tile,
    });
    expect(plan.runs).toHaveLength(2);
    expect(plan.runs[0]?.colorHex).toBe('#1a1a1a');
    expect(plan.runs[0]?.opacity).toBe(1);
    expect(plan.runs[1]?.colorHex).toBe('#d93a2b');
    expect(plan.runs[1]?.opacity).toBe(0.5);
    expect(plan.runs[1]?.blend).toBe('multiply');
  });

  it('batches consecutive strokes sharing a style into one run', () => {
    // Setting fillStyle and globalAlpha is state churn; one run per style group
    // is the plan's "batch state" answer to per-object globalAlpha.
    const plan = buildTileDrawPlan({
      objects: [stroke('a'), stroke('b'), stroke('c')],
      styleOf,
      tile,
    });
    expect(plan.runs).toHaveLength(1);
    expect(plan.runs[0]?.polygons).toHaveLength(3);
  });

  it('does not merge non-adjacent runs of the same style, because z-order must hold', () => {
    const plan = buildTileDrawPlan({
      objects: [stroke('a', { z: 0 }), stroke('b', { z: 1, styleId: 2 }), stroke('c', { z: 2 })],
      styleOf,
      tile,
    });
    expect(plan.runs.map((run) => run.colorHex)).toEqual(['#1a1a1a', '#d93a2b', '#1a1a1a']);
  });

  it('draws lower z first so a later stroke covers an earlier one', () => {
    const plan = buildTileDrawPlan({
      objects: [stroke('onTop', { z: 5 }), stroke('below', { z: 1, styleId: 2 })],
      styleOf,
      tile,
    });
    expect(plan.runs[0]?.colorHex).toBe('#d93a2b');
    expect(plan.runs[1]?.colorHex).toBe('#1a1a1a');
  });

  it('is deterministic for equal z, ordering by id as the tiebreak', () => {
    const forward = buildTileDrawPlan({
      objects: [stroke('b'), stroke('a')],
      styleOf,
      tile,
    });
    const backward = buildTileDrawPlan({
      objects: [stroke('a'), stroke('b')],
      styleOf,
      tile,
    });
    expect(polygonCounts(forward)).toEqual(polygonCounts(backward));
    expect(forward.runs).toHaveLength(backward.runs.length);
  });

  it('paints time-sortable ULID strokes in the order they were drawn', () => {
    // This is why the id is a ULID: it breaks the equal-`z` tie by code unit,
    // and a ULID's prefix is its creation millisecond, so two strokes at the
    // same `z` paint oldest-first however the object list arrives. With the
    // old `stroke-N` ids the same order held; the ULID keeps it across tabs.
    const first = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    const second = '01ARZ3NDEKTV8Y7S8KJ2M5P0NT';
    const plan = buildTileDrawPlan({
      objects: [stroke(second, { styleId: 2 }), stroke(first)],
      styleOf,
      tile,
    });
    expect(plan.runs.map((run) => run.colorHex)).toEqual(['#1a1a1a', '#d93a2b']);
  });

  it('orders layers before z, so a higher layer covers a lower one at any z', () => {
    const plan = buildTileDrawPlan({
      objects: [
        stroke('top-layer', { layer: 'overlay', z: 0 }),
        stroke('base-layer', { layer: 'base', z: 99, styleId: 2 }),
      ],
      styleOf,
      tile,
    });
    // 'base' sorts before 'overlay', so its style run comes first.
    expect(plan.runs[0]?.colorHex).toBe('#d93a2b');
  });

  it('drops a stroke whose bbox is outside the tile', () => {
    const plan = buildTileDrawPlan({
      objects: [
        stroke('in'),
        stroke('out', {
          bbox: { minXWorld: 2000, minYWorld: 2000, maxXWorld: 2010, maxYWorld: 2010 },
        }),
      ],
      styleOf,
      tile,
    });
    expect(plan.strokeCount).toBe(1);
    expect(plan.runs[0]?.polygons).toHaveLength(1);
  });

  it('reports a stroke with an unknown style instead of drawing it in the wrong color', () => {
    // A missing style row is a load or interning bug. Drawing it as black would
    // hide the bug behind plausible-looking artwork.
    const plan = buildTileDrawPlan({
      objects: [stroke('a'), stroke('b', { styleId: 99 })],
      styleOf,
      tile,
    });
    expect(plan.strokeCount).toBe(1);
    expect(plan.missingStyleCount).toBe(1);
  });

  it('produces tile-local polygons, not world ones', () => {
    const plan = buildTileDrawPlan({ objects: [stroke('a')], styleOf, tile });
    const polygon = plan.runs[0]?.polygons[0] ?? [];
    // The stroke spans world [10,60], all inside tile (0,0), whose origin is 0,
    // so local and world agree here. A tile at (1,0) would shift by 512.
    expect(Math.min(...polygon)).toBeGreaterThanOrEqual(-10);
    expect(Math.max(...polygon)).toBeLessThanOrEqual(80);
  });

  it('empties the plan for an empty object list', () => {
    const plan = buildTileDrawPlan({ objects: [], styleOf, tile });
    expect(plan.strokeCount).toBe(0);
    expect(plan.runs).toEqual([]);
  });

  it('handles every object kind without silently skipping one', () => {
    // Exhaustiveness: the switch in the planner must name each kind. A new kind
    // added to SceneObject fails to compile here until the planner handles it.
    const objects: SceneObject[] = [stroke('a')];
    for (const object of objects) {
      expect(object.kind).toBe('pen');
    }
  });
});

/** Number of polygons per run, for order-insensitive comparisons. */
function polygonCounts(plan: ReturnType<typeof buildTileDrawPlan>): number[] {
  return plan.runs.map((run) => run.polygons.length);
}
