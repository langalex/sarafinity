/**
 * Variable-width stroke outlines (plan §7.1, M2-6).
 *
 * A pen stroke is drawn as **one closed polygon filled once**, not as a series
 * of line segments. That is what gives crisp, consistent edges at every LOD and
 * what lets the whole stroke be a single `fill()` in the tile rasterizer.
 *
 * The construction is the plan's: offset the centreline perpendicular on both
 * sides (`left = p + n·w/2`, `right = p − n·w/2`), walk the left side forward and
 * the right side backward, and close. Round caps are approximated with a small
 * fan, which keeps the segment count bounded per stroke (§7.1 "keep the segment
 * count LOD-aware").
 *
 * Four details that decide whether the result looks like ink or like a bug:
 *
 * - **Width comes from pressure per point**, not per stroke, so the outline has
 *   to be built against a variable half-width at each vertex. Using the mean
 *   width (what the M1 bench rasterizer does, deliberately, because it has no
 *   styles) turns a tapered stroke into a flat one.
 * - **Perpendiculars at a corner are averaged and renormalised.** Taking the
 *   perpendicular of each incoming segment independently leaves a notch on the
 *   outside of every turn; the averaged normal is the mitre, and renormalising
 *   it stops a sharp turn from ballooning the width.
 * - **A degenerate (zero-length) segment cannot produce a normal.** A stylus
 *   held still reports many identical samples; a 0/0 normal is `NaN`, and one
 *   `NaN` vertex makes the whole path invisible. Those segments reuse the last
 *   good normal.
 * - **Caps and end taper are separate modules.** {@link CapStyle} and
 *   {@link TaperOptions} come from `pen/taper.ts`; this file consumes them so its
 *   own arithmetic stays readable and inside the size limit.
 */

import {
  assertValidTaper,
  isCapStyle,
  taperFactorAt,
  type CapStyle,
  type TaperOptions,
} from './taper.ts';

export type { CapStyle, TaperOptions } from './taper.ts';

/**
 * Default minimum fraction of the base width a zero-pressure point keeps.
 *
 * The pen preset overrides this per style (M2-10): a pencil's floor is far lower
 * than ink's. This value is the fallback for a caller that has no preset — the
 * hit test and the bench, which measure against a nominal width.
 */
export const DEFAULT_PRESSURE_FLOOR = 0.15;
/** Arc segments in a round cap; 6 is smooth at typical stroke sizes. */
const CAP_SEGMENTS = 6;

/**
 * Width at a point, from base width and normalized pressure.
 *
 * Plan §7.1: `width = baseWidth × f(pressure)`. Pressure scales the width
 * linearly and is floored rather than reaching zero: a pen-up sample reports
 * pressure 0, and a zero-width vertex makes the outline degenerate, which reads
 * as a gap in the stroke.
 *
 * @param baseWidthWorld - The style's width.
 * @param pressure - Normalized pressure in `[0, 1]`, or `undefined` for input
 *   that carries none.
 * @param pressureFloor - Smallest width fraction a zero-pressure point keeps,
 *   from the pen preset (M2-10). Defaults to {@link DEFAULT_PRESSURE_FLOOR}.
 * @returns A positive width in world units.
 */
export function widthAt(
  baseWidthWorld: number,
  pressure: number | undefined,
  pressureFloor: number = DEFAULT_PRESSURE_FLOOR,
): number {
  if (pressure === undefined || !Number.isFinite(pressure)) {
    return baseWidthWorld;
  }
  const clamped = Math.min(1, Math.max(0, pressure));
  const floor = Math.min(
    1,
    Math.max(0, Number.isFinite(pressureFloor) ? pressureFloor : DEFAULT_PRESSURE_FLOOR),
  );
  return baseWidthWorld * Math.max(floor, clamped);
}

/** Inputs to {@link buildOutline}. */
export interface OutlineOptions {
  /** Flat `[x0, y0, …]` centreline, already smoothed and resampled. */
  readonly points: readonly number[];
  /** Uniform stroke width, used when `pressures` is absent. */
  readonly widthWorld: number;
  /** One normalized pressure per point; drives per-vertex width. */
  readonly pressures?: readonly number[];
  /** Preset pressure floor (M2-10); see {@link widthAt}. */
  readonly pressureFloor?: number;
  /** How the ends are closed; round by default (M2-6). */
  readonly cap?: CapStyle;
  /** Optional end taper, multiplying with pressure (M2-6). */
  readonly taper?: TaperOptions;
}

/** A 2D vector; module-local so no intermediate object escapes. */
interface Vec {
  x: number;
  y: number;
}

/** The last usable unit normal, threaded through degenerate segments. */
interface NormalState {
  last: Vec | undefined;
}

/**
 * Builds a closed outline polygon for a stroke.
 *
 * @param options - Centreline, width, and optional per-point pressure.
 * @returns A flat `[x0, y0, …]` polygon whose last vertex repeats the first, or
 *   an empty array when the path has no direction (fewer than two distinct
 *   points).
 * @throws RangeError when the point array is unpaired or the width is unusable.
 */
export function buildOutline(options: OutlineOptions): number[] {
  const { points, widthWorld, pressures, taper } = options;
  assertValidPointPairs(points.length);
  assertValidWidth(widthWorld);
  const cap = readCap(options.cap);
  if (taper !== undefined) {
    assertValidTaper(taper);
  }
  const pointCount = points.length / 2;
  if (pointCount < 2) {
    return [];
  }
  assertPressureCount(pressures, pointCount);
  const { left, right } = buildRims(options, pointCount);
  return assemblePolygon(left, right, cap);
}

/**
 * Offsets the centreline into the left and right rims the polygon is built from.
 *
 * Split from {@link buildOutline} to stay inside the AGENTS.md §6 complexity
 * limit: the per-vertex arithmetic is the one loop worth naming, and the polygon
 * assembly below reads better without it inline.
 */
function buildRims(options: OutlineOptions, pointCount: number): { left: Vec[]; right: Vec[] } {
  const { points, widthWorld, pressures, pressureFloor, taper } = options;
  const left: Vec[] = [];
  const right: Vec[] = [];
  const state: NormalState = { last: undefined };
  for (let index = 0; index < pointCount; index += 1) {
    const point = readPoint(points, index);
    const normal = normalAt(points, pointCount, index, state);
    // Pressure and the end taper multiply: a light-pressure stroke that also has
    // an explicit taper narrows by both, rather than one replacing the other.
    const taperFactor = taper === undefined ? 1 : taperFactorAt(index, pointCount, taper);
    const half = (widthAt(widthWorld, pressures?.[index], pressureFloor) * taperFactor) / 2;
    left.push({ x: point.x + normal.x * half, y: point.y + normal.y * half });
    right.push({ x: point.x - normal.x * half, y: point.y - normal.y * half });
  }
  return { left, right };
}

/**
 * Walks the left rim forward and the right rim backward into a closed polygon,
 * adding a round cap at each end when asked and repeating the first vertex.
 *
 * The walk order is the winding: forward-left then backward-right is
 * counter-clockwise, and the caps rely on that to bulge away from the stroke
 * (see {@link appendCap}).
 */
function assemblePolygon(left: readonly Vec[], right: readonly Vec[], cap: CapStyle): number[] {
  const polygon: number[] = [];
  appendForward(polygon, left);
  if (cap === 'round') {
    appendCap(polygon, left[left.length - 1], right[right.length - 1]);
  }
  appendBackward(polygon, right);
  if (cap === 'round') {
    appendCap(polygon, right[0], left[0]);
  }
  // Repeat the first vertex so the polygon is explicitly closed: `fill()` closes
  // implicitly, but a `stroke()` for debugging and the print path do not.
  const first = left[0];
  if (first !== undefined) {
    polygon.push(first.x, first.y);
  }
  return polygon;
}

/** Appends vertices in storage order. */
function appendForward(polygon: number[], vertices: readonly Vec[]): void {
  for (const vertex of vertices) {
    polygon.push(vertex.x, vertex.y);
  }
}

/** Appends vertices in reverse order, for the right rim's return leg. */
function appendBackward(polygon: number[], vertices: readonly Vec[]): void {
  for (let index = vertices.length - 1; index >= 0; index -= 1) {
    const vertex = vertices[index];
    if (vertex !== undefined) {
      polygon.push(vertex.x, vertex.y);
    }
  }
}

/** Throws when the flat centreline is not a whole number of x,y pairs. */
function assertValidPointPairs(length: number): void {
  if (length % 2 !== 0) {
    throw new RangeError(`outline: points must be x,y pairs, got length ${String(length)}`);
  }
}

/** Throws when the stroke width is not a usable positive number. */
function assertValidWidth(widthWorld: number): void {
  if (!Number.isFinite(widthWorld) || widthWorld <= 0) {
    throw new RangeError(`outline: widthWorld must be positive, got ${String(widthWorld)}`);
  }
}

/**
 * Validates the pressure channel's length.
 *
 * Split from {@link buildOutline} to keep its cyclomatic complexity inside the
 * AGENTS.md §6 limit; the rule is worth honouring even when the split is this
 * small, because "the validator is a function" is what lets it be tested alone.
 *
 * @param pressures - The channel, if present.
 * @param pointCount - Expected number of values.
 * @throws RangeError when the lengths disagree.
 */
function assertPressureCount(pressures: readonly number[] | undefined, pointCount: number): void {
  if (pressures !== undefined && pressures.length !== pointCount) {
    throw new RangeError(
      `outline: pressures must have one value per point, got ${String(pressures.length)} for ${String(pointCount)}`,
    );
  }
}

/** Reads and validates a cap style, defaulting to round. */
function readCap(cap: CapStyle | undefined): CapStyle {
  if (cap === undefined) {
    return 'round';
  }
  if (!isCapStyle(cap)) {
    throw new RangeError(`outline: unknown cap style ${String(cap)}`);
  }
  return cap;
}

/** Reads point `index` from a flat pair array. */
function readPoint(points: readonly number[], index: number): Vec {
  return { x: points[index * 2] ?? 0, y: points[index * 2 + 1] ?? 0 };
}

/**
 * The unit normal at a vertex, averaged across the adjacent segments.
 *
 * Averaging is the mitre: using only the incoming segment's perpendicular leaves
 * a notch on the outside of every turn. Degenerate neighbours are skipped (their
 * perpendicular is undefined) and a vertex surrounded by degenerate segments
 * reuses the last good normal, so a held-still stylus cannot produce `NaN`.
 */
function normalAt(
  points: readonly number[],
  pointCount: number,
  index: number,
  state: NormalState,
): Vec {
  const here = readPoint(points, index);
  let sumX = 0;
  let sumY = 0;
  if (index > 0) {
    const previous = readPoint(points, index - 1);
    const unit = unitPerpendicular(previous, here);
    if (unit !== undefined) {
      sumX += unit.x;
      sumY += unit.y;
      state.last = unit;
    }
  }
  if (index < pointCount - 1) {
    const next = readPoint(points, index + 1);
    const unit = unitPerpendicular(here, next);
    if (unit !== undefined) {
      sumX += unit.x;
      sumY += unit.y;
      state.last = unit;
    }
  }
  const length = Math.hypot(sumX, sumY);
  if (length < 1e-9) {
    // Opposite neighbours (a perfect fold-back) or an all-degenerate vertex.
    return state.last ?? { x: 0, y: -1 };
  }
  return { x: sumX / length, y: sumY / length };
}

/**
 * Unit perpendicular to the segment `from → to`, or `undefined` when the segment
 * has no direction.
 *
 * Rotating the direction by −90° gives the "left" normal for a path travelling
 * in increasing x, which is the convention the outline walk assumes.
 */
function unitPerpendicular(from: Vec, to: Vec): Vec | undefined {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.hypot(dx, dy);
  if (length < 1e-9) {
    return undefined;
  }
  return { x: dy / length, y: -dx / length };
}

/**
 * Appends a round cap approximating the semicircle from `from` to `to`.
 *
 * The cap is a fan around the midpoint of the two rim points, which is the last
 * centreline point. Six segments keep a triangular silhouette at high zoom from
 * appearing on a wide stroke without adding meaningfully to the vertex count.
 */
function appendCap(polygon: number[], from: Vec | undefined, to: Vec | undefined): void {
  if (from === undefined || to === undefined) {
    return;
  }
  const centerX = (from.x + to.x) / 2;
  const centerY = (from.y + to.y) / 2;
  const radius = Math.hypot(from.x - centerX, from.y - centerY);
  if (radius < 1e-9) {
    return;
  }
  const startAngle = Math.atan2(from.y - centerY, from.x - centerX);
  const endAngle = Math.atan2(to.y - centerY, to.x - centerX);
  // The rim points are a semicircle apart, so which way round the fan goes is a
  // 50/50 choice that floating point must not make. Going the "short way" is
  // ambiguous at exactly π and, in practice, picked the wrong half at the start
  // cap: the stroke's begin cap bulged *into* the stroke and its end cap bulged
  // out, an asymmetry invisible on a long stroke and obvious on a short one.
  //
  // A cap must bulge **away from the stroke**. Walking the left rim forward and
  // the right rim backward means the polygon's own winding decides it, and the
  // bulge is always the positive rotation from `from` to `to` in a
  // counter-clockwise outline — i.e. the fan follows `+sweep`, not `|sweep|`.
  const sweep = normaliseSweep(endAngle - startAngle);
  for (let step = 1; step < CAP_SEGMENTS; step += 1) {
    const angle = startAngle + (sweep * step) / CAP_SEGMENTS;
    polygon.push(centerX + Math.cos(angle) * radius, centerY + Math.sin(angle) * radius);
  }
}

/**
 * Normalises an angle delta to the half-turn that is not a fold-back.
 *
 * A cap spans exactly π of arc. Floating point can hand back `+π`, `−π`, or
 * `π ± ε` for the same geometric configuration, and the two signs are visibly
 * different caps. Mapping to `[-π, π)` and then *preferring the positive*
 * half-turn makes the choice deterministic: the fan always sweeps counter-clockwise
 * from the first rim point, which is the half that protrudes past the stroke's
 * end.
 *
 * @param delta - `endAngle − startAngle`, in radians.
 * @returns A sweep in `(0, π]` for a cap, or the nearest non-zero equivalent.
 */
function normaliseSweep(delta: number): number {
  let sweep = delta % (Math.PI * 2);
  if (sweep <= 0) {
    sweep += Math.PI * 2;
  }
  // A cap is at most a half turn; anything beyond means the rim points were
  // ordered the other way and the supplement is the cap.
  return sweep > Math.PI ? sweep - Math.PI * 2 : sweep;
}
