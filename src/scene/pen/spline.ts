/**
 * Centripetal Catmull–Rom smoothing (plan §7.1, M2-6).
 *
 * Two exports, one kernel:
 *
 * - {@link catmullRomCentripetal} smooths a 2-D position path.
 * - {@link catmullRomChannels} smooths a position path **and** per-point scalars
 *   (pressure today) at the same parameter values, so a taper stays paired with
 *   the shape it belongs to.
 *
 * The centripetal parameterisation (α = 0.5) is what stops the curve forming
 * cusps between control points, which the uniform and chordal variants both do
 * on a fast direction change.
 *
 * Coordinates are flat `[x0, y0, …]` number arrays, matching the `Float32Array`
 * SoA the scene stores (plan §6.1): a `{x, y}` object per point would allocate
 * once per sample per stroke, which is the hot-loop allocation invariant 6
 * forbids.
 */

/** A 2D point used by the smoothing and resampling kernels. */
export interface Point2 {
  readonly x: number;
  readonly y: number;
}

/** Reads point `index` from a flat pair array. */
export function readPoint(points: readonly number[], index: number): Point2 {
  return { x: points[index * 2] ?? 0, y: points[index * 2 + 1] ?? 0 };
}

/** Linear interpolation between two points. */
export function lerp(fraction: number, from: Point2, to: Point2): Point2 {
  return {
    x: from.x + (to.x - from.x) * fraction,
    y: from.y + (to.y - from.y) * fraction,
  };
}

/** Centripetal Catmull–Rom parameter; the value that avoids cusps (§7.1). */
const CENTRIPETAL_ALPHA = 0.5;
/** Interpolated points per segment when the caller does not choose. */
const DEFAULT_SUBDIVISIONS = 8;
/** Smallest knot spacing, so a stylus held still cannot produce a 0/0 weight. */
const MIN_KNOT_DISTANCE = 1e-4;

/**
 * The next knot on the centripetal parameterisation.
 *
 * `t_{i+1} = t_i + |p_{i+1} − p_i|^α`. With α = 0.5 the knot spacing grows as
 * the square root of the chord, which is what stops the curve overshooting where
 * chord lengths differ sharply — the case that produces a hook on a fast corner.
 */
function knot(previous: number, from: Point2, to: Point2): number {
  const distance = Math.hypot(to.x - from.x, to.y - from.y);
  return previous + Math.max(distance, MIN_KNOT_DISTANCE) ** CENTRIPETAL_ALPHA;
}

/**
 * Evaluates one Catmull–Rom segment with the Barry–Goldman pyramidal form.
 *
 * The pyramid is three layers deep — four control points to three `B` points,
 * three to two `C` points, two to the result — and evaluating it with the wrong
 * layering is the classic way to get a curve that *approximates* the samples
 * instead of interpolating them. The tests pin the interpolation property at
 * every control point precisely because this mistake is invisible by eye at low
 * zoom.
 *
 * Written directly rather than as a polynomial expansion so it stays correct for
 * non-uniform knot spacing, which is the whole point of centripetal.
 */
function evaluateSegment(
  t: number,
  knots: readonly [number, number, number, number],
  control: readonly [Point2, Point2, Point2, Point2],
): Point2 {
  const [t0, t1, t2, t3] = knots;
  const [p0, p1, p2, p3] = control;
  // Layer B: each spans one knot interval.
  const b1 = lerp((t - t0) / (t1 - t0), p0, p1);
  const b2 = lerp((t - t1) / (t2 - t1), p1, p2);
  const b3 = lerp((t - t2) / (t3 - t2), p2, p3);
  // Layer C: spans two intervals.
  const c1 = lerp((t - t0) / (t2 - t0), b1, b2);
  const c2 = lerp((t - t1) / (t3 - t1), b2, b3);
  // Layer D: the result over the segment between `p1` and `p2`.
  return lerp((t - t1) / (t2 - t1), c1, c2);
}

/**
 * Centripetal Catmull–Rom through every input point.
 *
 * Endpoints are duplicated as phantom control points, which is the standard way
 * to make an open spline interpolate its ends: the curve starts *at* the first
 * sample rather than reaching toward it from outside the stroke.
 *
 * @param points - Flat `[x0, y0, …]` sample positions.
 * @param subdivisions - Interpolated points per input segment.
 * @returns A denser flat point array that passes through every input point.
 * @throws RangeError when `points` is not paired or `subdivisions` is not a
 *   positive integer.
 */
export function catmullRomCentripetal(
  points: readonly number[],
  subdivisions = DEFAULT_SUBDIVISIONS,
): number[] {
  assertPaired(points);
  if (!Number.isInteger(subdivisions) || subdivisions < 1) {
    throw new RangeError(`subdivisions must be a positive integer, got ${String(subdivisions)}`);
  }
  const pointCount = points.length / 2;
  if (pointCount < 2) {
    return [...points];
  }

  const output: number[] = [];
  for (let segment = 0; segment < pointCount - 1; segment += 1) {
    const p0 = readPoint(points, Math.max(0, segment - 1));
    const p1 = readPoint(points, segment);
    const p2 = readPoint(points, segment + 1);
    const p3 = readPoint(points, Math.min(pointCount - 1, segment + 2));
    const t = knotRange(p0, p1, p2, p3);
    for (let step = 0; step < subdivisions; step += 1) {
      const point = evaluateSegment(knotAt(t, step, subdivisions), t, [p0, p1, p2, p3]);
      output.push(point.x, point.y);
    }
  }
  const last = readPoint(points, pointCount - 1);
  output.push(last.x, last.y);
  return output;
}

/**
 * Validates a flat point array.
 *
 * @param points - Candidate `[x0, y0, …]`.
 * @throws RangeError when the length is odd (a dangling coordinate).
 */
function assertPaired(points: readonly number[]): void {
  if (points.length % 2 !== 0) {
    throw new RangeError(`points must be x,y pairs, got an odd length of ${String(points.length)}`);
  }
}

/** The four knots of one segment, indexed as the Barry–Goldman pyramid wants. */
type Knots = readonly [number, number, number, number];

/**
 * Builds the knot quadruple for one segment.
 *
 * Knots are measured from `p0`, so the *evaluated* span is `[t1, t2]` — the
 * segment between `p1` and `p2`. Evaluating `[t0, t1]` (an early version of this
 * module) draws the curve that ends at `p1` and so misses the last sample.
 *
 * A fourth knot is always produced so the `b3`/`c2` pyramid layer exists; it
 * extends the parameterisation one step past `p2`.
 */
function knotRange(p0: Point2, p1: Point2, p2: Point2, p3: Point2): Knots {
  const t0 = knot(0, p0, p1);
  const t1 = knot(t0, p1, p2);
  const t2 = knot(t1, p2, p3);
  const t3 = knot(t2, p2, p3);
  return [t0, t1, t2, t3];
}

/** The parameter for subdivision `step` of `subdivisions` within a segment. */
function knotAt(knots: Knots, step: number, subdivisions: number): number {
  const t1 = knots[1];
  const t2 = knots[2];
  return t1 + ((t2 - t1) * step) / subdivisions;
}

/**
 * Smooths several channels that share a parameterisation.
 *
 * This exists because position and **any per-point scalar** (pressure today) must
 * be evaluated at the *same* parameter values. Smoothing them independently
 * produces different vertex counts — the scalar Catmull–Rom does not know the
 * position's knot spacing — and re-pairing by index silently shifts a taper
 * relative to the stroke it belongs to. Knots come from the first two channels
 * (x and y); every further channel is evaluated as a 1-D Catmull–Rom against
 * those knots.
 *
 * @param channels - Flat per-channel arrays, all the same length. Channels 0 and
 *   1 are x and y; channels 2+ are scalars interpolated against the same knots.
 * @param subdivisions - Interpolated points per input segment.
 * @returns One flat array per channel, all with the same output length.
 * @throws RangeError when channels are not all the same length.
 */
export function catmullRomChannels(
  channels: readonly (readonly number[])[],
  subdivisions = DEFAULT_SUBDIVISIONS,
): number[][] {
  const first = channels[0];
  if (first === undefined || channels.length < 2) {
    throw new RangeError('catmullRomChannels needs x and y channels');
  }
  for (const channel of channels) {
    if (channel.length !== first.length) {
      throw new RangeError('catmullRomChannels needs channels of equal length');
    }
  }
  if (!Number.isInteger(subdivisions) || subdivisions < 1) {
    throw new RangeError(`subdivisions must be a positive integer, got ${String(subdivisions)}`);
  }
  const pointCount = first.length;
  const output: number[][] = channels.map(() => []);
  if (pointCount < 2) {
    return channels.map((channel) => [...channel]);
  }
  for (let segment = 0; segment < pointCount - 1; segment += 1) {
    const p0 = readPoint(interleavePair(channels, 0, 1), Math.max(0, segment - 1));
    const p1 = readPoint(interleavePair(channels, 0, 1), segment);
    const p2 = readPoint(interleavePair(channels, 0, 1), segment + 1);
    const p3 = readPoint(interleavePair(channels, 0, 1), Math.min(pointCount - 1, segment + 2));
    const knots = knotRange(p0, p1, p2, p3);
    for (let step = 0; step < subdivisions; step += 1) {
      const t = knotAt(knots, step, subdivisions);
      channels.forEach((channel, channelIndex) => {
        const target = output[channelIndex];
        if (target === undefined) {
          return;
        }
        target.push(evaluateScalar(t, knots, channel, segment));
      });
    }
  }
  channels.forEach((channel, channelIndex) => {
    output[channelIndex]?.push(channel[pointCount - 1] ?? 0);
  });
  return output;
}

/** Pairs two channels into a flat point array so `readPoint` can be reused. */
function interleavePair(
  channels: readonly (readonly number[])[],
  xIndex: number,
  yIndex: number,
): number[] {
  const xs = channels[xIndex];
  const ys = channels[yIndex];
  const output: number[] = [];
  const count = Math.max(xs?.length ?? 0, ys?.length ?? 0);
  for (let index = 0; index < count; index += 1) {
    output.push(xs?.[index] ?? 0, ys?.[index] ?? 0);
  }
  return output;
}

/**
 * Evaluates one scalar channel at `t` with the Berry–Goldman pyramid in 1-D.
 *
 * The same four-point, three-layer structure as {@link evaluateSegment}, applied
 * to a single value. Sharing the knots with the position channels is what keeps
 * the taper aligned with the stroke's shape.
 */
function evaluateScalar(
  t: number,
  knots: Knots,
  channel: readonly number[],
  segment: number,
): number {
  const [t0, t1, t2, t3] = knots;
  const s0 = channel[Math.max(0, segment - 1)] ?? 0;
  const s1 = channel[segment] ?? 0;
  const s2 = channel[segment + 1] ?? s1;
  // The right phantom point mirrors the left one: reuse `s2` when the segment is
  // the last, rather than indexing past the channel.
  const s3 = channel[Math.min(channel.length - 1, segment + 2)] ?? s2;
  const b1 = mixing((t - t0) / (t1 - t0), s0, s1);
  const b2 = mixing((t - t1) / (t2 - t1), s1, s2);
  const b3 = mixing((t - t2) / (t3 - t2), s2, s3);
  const c1 = mixing((t - t0) / (t2 - t0), b1, b2);
  const c2 = mixing((t - t1) / (t3 - t1), b2, b3);
  return mixing((t - t1) / (t2 - t1), c1, c2);
}

/** Linear blend between two scalars. */
function mixing(fraction: number, from: number, to: number): number {
  return from + (to - from) * fraction;
}
