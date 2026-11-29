/**
 * Synthetic document generator (plan §10.2, M1-9).
 *
 * Benchmarks need a document without a file format. This produces deterministic
 * stroke geometry spread over a world area so the bench exercises the *real*
 * shape of the work: many objects, most of them outside any given tile.
 *
 * That last point is the reason this module exists separately from the M0-2
 * spike. The spike confined every stroke to a single 512-unit square, so it
 * measured one pathological tile rather than a document. Anything comparing
 * against those numbers must be explicit about which shape it is measuring.
 */

import { seededRandom } from '../shared/prng.ts';
import type { WorldRect } from '../shared/geometry.ts';

export interface SyntheticStroke {
  readonly id: string;
  readonly xs: Float32Array;
  readonly ys: Float32Array;
  /** Stroke width per point, in world units; always positive. */
  readonly widthsWorld: Float32Array;
  readonly bbox: WorldRect;
}

export interface SyntheticDocument {
  readonly strokes: readonly SyntheticStroke[];
  /** Union of every stroke bbox; a zero rect for an empty document. */
  readonly bounds: WorldRect;
  /** The seed used, so a bench run is reproducible from a log line. */
  readonly seed: number;
}

export interface SyntheticOptions {
  readonly strokeCount: number;
  readonly seed: number;
  /** Side length of the square the document occupies, in world units. */
  readonly areaWorld?: number;
  /** Points per stroke; 2 is a straight line. */
  readonly pointsPerStroke?: number;
}

const DEFAULT_AREA_WORLD = 20_000;
const DEFAULT_POINTS = 16;
const MIN_WIDTH_WORLD = 0.5;
const MAX_WIDTH_WORLD = 6;
/** Step length between generated points, in world units. */
const STEP_WORLD = 24;

/**
 * Generates a deterministic synthetic document.
 *
 * @param options - Count, seed, and optionally area and point count.
 * @returns The strokes plus their combined bounds.
 * @throws RangeError when a count, area, or point count is unusable.
 */
export function generateSyntheticDocument(options: SyntheticOptions): SyntheticDocument {
  const { strokeCount, seed } = options;
  const areaWorld = options.areaWorld ?? DEFAULT_AREA_WORLD;
  const pointsPerStroke = options.pointsPerStroke ?? DEFAULT_POINTS;

  if (!Number.isInteger(strokeCount) || strokeCount < 0) {
    throw new RangeError(`strokeCount must be a non-negative integer, got ${String(strokeCount)}`);
  }
  if (!Number.isFinite(areaWorld) || areaWorld <= 0) {
    throw new RangeError(`areaWorld must be positive, got ${String(areaWorld)}`);
  }
  if (!Number.isInteger(pointsPerStroke) || pointsPerStroke < 2) {
    throw new RangeError(`pointsPerStroke must be an integer >= 2, got ${String(pointsPerStroke)}`);
  }
  if (strokeCount === 0) {
    return {
      strokes: [],
      bounds: { minXWorld: 0, minYWorld: 0, maxXWorld: 0, maxYWorld: 0 },
      seed,
    };
  }

  const rng = seededRandom(seed);
  const strokes: SyntheticStroke[] = [];
  let minXWorld = Infinity;
  let minYWorld = Infinity;
  let maxXWorld = -Infinity;
  let maxYWorld = -Infinity;

  for (let index = 0; index < strokeCount; index += 1) {
    const stroke = buildStroke(rng, index, areaWorld, pointsPerStroke);
    strokes.push(stroke);
    minXWorld = Math.min(minXWorld, stroke.bbox.minXWorld);
    minYWorld = Math.min(minYWorld, stroke.bbox.minYWorld);
    maxXWorld = Math.max(maxXWorld, stroke.bbox.maxXWorld);
    maxYWorld = Math.max(maxYWorld, stroke.bbox.maxYWorld);
  }

  return {
    strokes,
    bounds: { minXWorld, minYWorld, maxXWorld, maxYWorld },
    seed,
  };
}

/** Builds one random-walk stroke, clipped into the document area. */
function buildStroke(
  rng: ReturnType<typeof seededRandom>,
  index: number,
  areaWorld: number,
  pointsPerStroke: number,
): SyntheticStroke {
  const half = areaWorld / 2;
  const walk = randomWalk(rng, half, pointsPerStroke);

  // The bbox must cover the widest half-width stroke, not just the centreline,
  // or a tile intersecting only the ink outside the centreline would be culled.
  const widest = MAX_WIDTH_WORLD / 2;
  return {
    id: `synthetic-${String(index)}`,
    xs: walk.xs,
    ys: walk.ys,
    widthsWorld: walk.widthsWorld,
    bbox: {
      minXWorld: walk.minX - widest,
      minYWorld: walk.minY - widest,
      maxXWorld: walk.maxX + widest,
      maxYWorld: walk.maxY + widest,
    },
  };
}

interface Walk {
  readonly xs: Float32Array;
  readonly ys: Float32Array;
  readonly widthsWorld: Float32Array;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

/** Generates the centreline and widths for one stroke. */
function randomWalk(
  rng: ReturnType<typeof seededRandom>,
  half: number,
  pointsPerStroke: number,
): Walk {
  const xs = new Float32Array(pointsPerStroke);
  const ys = new Float32Array(pointsPerStroke);
  const widthsWorld = new Float32Array(pointsPerStroke);

  let x = rng.range(-half, half);
  let y = rng.range(-half, half);
  let heading = rng.range(0, Math.PI * 2);
  let minX = x;
  let minY = y;
  let maxX = x;
  let maxY = y;

  for (let point = 0; point < pointsPerStroke; point += 1) {
    heading += rng.range(-0.5, 0.5);
    x += Math.cos(heading) * STEP_WORLD;
    y += Math.sin(heading) * STEP_WORLD;
    // Reflect off the area edge so strokes stay inside their tile budget instead
    // of piling up on the boundary.
    if (x < -half || x > half) {
      heading = Math.PI - heading;
      x = Math.max(-half, Math.min(half, x));
    }
    if (y < -half || y > half) {
      heading = -heading;
      y = Math.max(-half, Math.min(half, y));
    }
    xs[point] = x;
    ys[point] = y;
    widthsWorld[point] = rng.range(MIN_WIDTH_WORLD, MAX_WIDTH_WORLD);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }

  return { xs, ys, widthsWorld, minX, minY, maxX, maxY };
}
