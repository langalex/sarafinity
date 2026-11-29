/**
 * Uniform arc-length resampling (plan §7.1, M2-6).
 *
 * Input arrives on a smoothed curve whose vertex spacing follows the drawing
 * speed; the outline offsetter and width interpolation need uniform steps
 * instead. This turns a polyline into one sampled every `stepWorld` of arc
 * length, interpolating any per-point pressure by the same fraction as position
 * so a resampled vertex's width matches where it actually sits.
 *
 * Pure and deterministic. Positions are flat `[x0, y0, …]`; when pressure is
 * supplied the output is flat `[x, y, pressure]` triples.
 */

import { lerp, readPoint, type Point2 } from './spline.ts';

/** Inputs to {@link resampleUniform}. */
export interface ResampleOptions {
  /** Flat `[x0, y0, …]` positions, already smoothed. */
  readonly points: readonly number[];
  /** One value per point, or absent for input with no pressure channel. */
  readonly pressures?: readonly number[];
  /** Target spacing in world units. */
  readonly stepWorld: number;
}

/**
 * Resamples a polyline to a uniform arc-length step.
 *
 * Pressure (when present) is interpolated by the same fraction as position, so a
 * resampled point's width matches where it actually sits on the stroke. Omitting
 * that is what makes a pressure-sensitive stroke look stepped after resampling.
 *
 * The last input point is always emitted, even when it lands closer than
 * `stepWorld` to its predecessor: dropping it would shorten the stroke by up to
 * one step, which reads as a stroke that stops short of the pen lift.
 *
 * @param options - Positions, optional pressures, and the step.
 * @returns Flat positions, or flat `[x, y, pressure]` triples when pressures
 *   were supplied.
 * @throws RangeError when the input is malformed or `stepWorld` is unusable.
 */
export function resampleUniform(options: ResampleOptions): number[] {
  const { points, pressures, stepWorld } = options;
  const pointCount = validateResampleInput(points, pressures, stepWorld);
  if (pointCount === 0) {
    return [];
  }
  const first = readPoint(points, 0);
  const output: number[] = [];
  pushWithPressure(output, first.x, first.y, pressures?.[0]);
  if (pointCount === 1) {
    return output;
  }

  const walk: Walk = { from: first, distanceSinceEmit: 0, pressures, stepWorld, output };
  for (let index = 1; index < pointCount; index += 1) {
    walkSegment(walk, readPoint(points, index), index);
  }

  // The final sample is emitted unconditionally, so the stroke reaches the pen
  // lift even when the last step would have been a short one. `distanceSinceEmit`
  // is 0 only when the last emit landed exactly on the endpoint.
  const end = readPoint(points, pointCount - 1);
  if (walk.distanceSinceEmit > 0 || output.length <= 2) {
    pushWithPressure(output, end.x, end.y, pressures?.[pointCount - 1]);
  }
  return output;
}

/**
 * Validates resampling input and returns the point count.
 *
 * Extracted to keep {@link resampleUniform} inside the AGENTS.md §6 complexity
 * limit; the three checks are independent, so a separate function reads the same
 * and can be tested on its own terms.
 *
 * @param points - Flat candidate positions.
 * @param pressures - Optional pressure channel.
 * @param stepWorld - Target spacing.
 * @returns `points.length / 2`.
 * @throws RangeError when any input is unusable.
 */
function validateResampleInput(
  points: readonly number[],
  pressures: readonly number[] | undefined,
  stepWorld: number,
): number {
  if (points.length % 2 !== 0) {
    throw new RangeError(`points must be x,y pairs, got an odd length of ${String(points.length)}`);
  }
  if (!Number.isFinite(stepWorld) || stepWorld <= 0) {
    throw new RangeError(`stepWorld must be positive, got ${String(stepWorld)}`);
  }
  const pointCount = points.length / 2;
  if (pressures !== undefined && pressures.length !== pointCount) {
    throw new RangeError(
      `pressures must have one value per point: ${String(pressures.length)} for ${String(pointCount)} points`,
    );
  }
  return pointCount;
}

/** Mutable state carried along the source polyline while resampling. */
interface Walk {
  /** Last point emitted or visited. */
  from: Point2;
  /** Arc length owed before the next emit. */
  distanceSinceEmit: number;
  readonly pressures: readonly number[] | undefined;
  readonly stepWorld: number;
  readonly output: number[];
}

/**
 * Walks one source segment, emitting points every `stepWorld` of arc length.
 *
 * The pressure fraction is measured along the *whole* source segment, not along
 * whatever residual piece is left after the previous emit: recomputing it from
 * the moving cursor makes every pressure after the first emit wrong, which shows
 * up as a stroke whose width steps at every resampled vertex.
 */
function walkSegment(walk: Walk, to: Point2, index: number): void {
  const segmentLength = Math.hypot(to.x - walk.from.x, to.y - walk.from.y);
  let travelled = 0;
  while (
    walk.distanceSinceEmit + (segmentLength - travelled) >= walk.stepWorld &&
    travelled < segmentLength
  ) {
    travelled += walk.stepWorld - walk.distanceSinceEmit;
    const fraction = travelled / segmentLength;
    const point = lerp(fraction, walk.from, to);
    pushWithPressure(
      walk.output,
      point.x,
      point.y,
      interpolatePressure(walk.pressures, index, fraction),
    );
    walk.distanceSinceEmit = 0;
  }
  walk.distanceSinceEmit += segmentLength - travelled;
  walk.from = to;
}

/** Appends x, y, and pressure when the stroke carries one. */
function pushWithPressure(
  output: number[],
  x: number,
  y: number,
  pressure: number | undefined,
): void {
  output.push(x, y);
  if (pressure !== undefined) {
    output.push(pressure);
  }
}

/**
 * Interpolates pressure at a resampled point.
 *
 * `fraction` is measured along the source segment from its start.
 */
function interpolatePressure(
  pressures: readonly number[] | undefined,
  toIndex: number,
  fraction: number,
): number | undefined {
  if (pressures === undefined) {
    return undefined;
  }
  const from = pressures[toIndex - 1] ?? 0;
  const to = pressures[toIndex] ?? from;
  return from + (to - from) * fraction;
}
