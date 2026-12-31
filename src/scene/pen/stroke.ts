/**
 * Raw samples → a committable pen stroke (plan §7.1, M2-6).
 *
 * This is the one entry point a tool calls on pointer-up. It applies the whole
 * pipeline in order, and the order matters:
 *
 * 1. **Thin** samples closer than a threshold. A stylus held still reports many
 *    identical points; carrying them forward makes the resampler emit thousands
 *    of coincident vertices and the outline builder divide by near-zero chords.
 * 2. **Resample** the raw polyline *before* smoothing. Smoothing first would
 *    interpolate between samples 30 world units apart on a fast drag, producing
 *    a curve whose vertex density follows the input speed rather than the
 *    stroke's shape.
 * 3. **Smooth** the uniformly spaced polyline with centripetal Catmull–Rom.
 * 4. **Fit the bbox to the outline, not the centreline.** The bbox drives the
 *    spatial index and tile invalidation; a centreline bbox culls the ink just
 *    outside it and clips the stroke's edges.
 *
 * Positions and pressures are thinned, resampled, and smoothed as one channel
 * set, so a pressure value and its point share a vertex index at every stage.
 * Doing them separately is how a tapered stroke ends up with its taper offset
 * from its shape.
 *
 * **Spacing is screen-space.** The thinning threshold and the resample step are
 * both scaled by `worldPerPx` (`1 / (zoom × dpr)` at commit), so the stored
 * centreline keeps about one vertex per rendered device pixel at any zoom. A
 * fixed world-unit step stored a stroke drawn at 16× with vertices 16 screen
 * pixels apart, which outlines as straight segments rather than the curve the
 * user drew. Omitting `worldPerPx` means the 1:1 baseline.
 *
 * **Positions are stored relative to a per-stroke origin (ADR 0012).** The
 * whole pipeline runs in absolute world coordinates — spline knots and the
 * outline are computed there — and only the final centrelines are rebased onto
 * `geometry.origin`, the centre of the stroke's bbox, in float64. That is what
 * keeps a ten-pixel stroke at 16384× zoom and world (1e6, 1e6) from quantising
 * to a single float32 value.
 */

import { worldRectFromCorners, type WorldRect } from '../../shared/geometry.ts';
import { penPreset, type PenPresetId } from '../presets.ts';
import type {
  LayerId,
  ObjectId,
  PenStroke,
  StrokeGeometry,
  StrokeOrigin,
  StyleId,
} from '../types.ts';
import { buildOutline } from './outline.ts';
import { resampleUniform } from './resample.ts';
import { catmullRomChannels } from './spline.ts';

/** One input sample. `pressure` is present only for pressure-capable pointers. */
export interface RawSample {
  readonly xWorld: number;
  readonly yWorld: number;
  /** Normalized `[0, 1]`; absent means "this device has no pressure". */
  readonly pressure?: number;
}

/** Identity and style for the stroke being built. */
export interface BuildStrokeOptions {
  readonly id: ObjectId;
  readonly layerId: LayerId;
  readonly z: number;
  readonly styleId: StyleId;
  readonly widthWorld: number;
  readonly seed: number;
  /**
   * World units covered by one rendered pixel at commit, `1 / (zoom × dpr)`.
   *
   * The centreline is resampled at this spacing, so a stroke stores roughly one
   * vertex per device pixel of the tile it will rasterize into. Omitting it
   * assumes one world unit per pixel, which is the 100% CSS-pixel baseline
   * (ADR 0008) and keeps a caller without a camera — a test, the bench — on the
   * previous fixed-step behaviour.
   */
  readonly worldPerPx?: number;
  /**
   * The pen preset that decides the pressure floor (M2-10).
   *
   * Optional for the same reason `pressures` is: a caller with no preset (a test
   * building a nominal stroke) gets the default floor rather than being forced to
   * name a preset it does not model. The tool always supplies it.
   */
  readonly preset?: PenPresetId;
}

/** Samples closer than this many device pixels are dropped as noise (plan §7.1). */
const MIN_SAMPLE_SPACING_PX = 0.25;
/** Target spacing of the resampled centreline, in device pixels. */
const RESAMPLE_STEP_PX = 1;
/**
 * The 1:1 baseline for a caller with no camera: one world unit per pixel.
 *
 * Exported so a caller that must apply a screen-space threshold *before* the
 * stroke exists — the pen tool's tap test — uses the same baseline the stroke
 * pipeline would.
 */
export const DEFAULT_WORLD_PER_PX = 1;
/**
 * Plan §6.6: a stroke may carry at most 10k points.
 *
 * Exported because the stored geometry is only as useful as the file format's
 * ability to hold it: `persist/format/object-codec.ts` refuses a stroke above the
 * same limit, and a stroke this builder emits above it draws on screen and then
 * cannot be journaled. That mismatch lost ink once; the cap is enforced here so
 * the two cannot disagree (`buildPenStroke` caps the resampled path).
 */
export const MAX_STROKE_VERTICES = 10_000;

/** A thinned polyline: positions and the pressure channel share indices. */
interface Polyline {
  readonly xs: number[];
  readonly ys: number[];
  /** One value per point, or `undefined` when the stroke has no pressure. */
  readonly pressures: number[] | undefined;
}

/**
 * Builds a pen stroke from raw samples.
 *
 * @param options - Identity, style, and width.
 * @param samples - Pointer samples in world units, in input order.
 * @returns A committable {@link PenStroke}.
 * @throws RangeError when fewer than two usable samples are supplied, when a
 *   coordinate is non-finite, or when the width is unusable.
 */
export function buildPenStroke(
  options: BuildStrokeOptions,
  samples: readonly RawSample[],
): PenStroke {
  const { widthWorld } = options;
  if (!Number.isFinite(widthWorld) || widthWorld <= 0) {
    throw new RangeError(`pen stroke width must be positive, got ${String(widthWorld)}`);
  }
  const worldPerPx = readWorldPerPx(options.worldPerPx);
  const thinned = thinSamples(samples, worldPerPx);
  // Thinning can collapse a tap to a single point; a stroke needs two.
  if (thinned.xs.length < 2) {
    throw new RangeError('pen stroke needs at least two distinct samples');
  }

  const geometry = buildGeometry(thinned, worldPerPx);
  // Build the outline in **stroke-local** coordinates (ADR 0012). The outlineer
  // treats a chord shorter than a magnitude-relative float32 noise floor as
  // directionless; fed absolute world coordinates at 1e6 that floor is ~0.5
  // world units, so every chord of a deep-zoom stroke reads as noise and the
  // stroke flattens. Local coordinates put the floor at the stroke's own scale.
  const outline = buildOutline({
    points: toLocalPoints(geometry),
    widthWorld,
    // Presets differ in how lightly they let the stroke taper (M2-10) and in
    // whether their width depends on direction (the nib). The bbox must come from
    // the same outline the rasterizer will rebuild, so both are applied here
    // identically. Spread, not explicit `undefined`, because
    // `exactOptionalPropertyTypes` makes an explicit undefined a type error.
    ...(options.preset === undefined
      ? {}
      : { pressureFloor: penPreset(options.preset).pressureFloor }),
    ...(options.preset === undefined || penPreset(options.preset).nib === undefined
      ? {}
      : { nib: penPreset(options.preset).nib }),
    ...(geometry.pressure === null ? {} : { pressures: Array.from(geometry.pressure) }),
  });
  return {
    kind: 'pen',
    id: options.id,
    layerId: options.layerId,
    z: options.z,
    bbox: boundsOf(shiftOutline(outline, geometry.origin), geometry),
    styleId: options.styleId,
    seed: options.seed,
    geometry,
  };
}

/**
 * Smooths, resamples, caps, and rebases the thinned path into stored geometry.
 *
 * Split from {@link buildPenStroke} for the AGENTS.md §6 function-size limit, and
 * because this is the pipeline the plan §7.1 describes as one sequence: the order
 * matters, and nothing here needs the stroke's identity or style.
 *
 * @param thinned - The de-noised samples, positions and pressure sharing indices.
 * @param worldPerPx - The commit-time screen scale, already validated.
 * @returns SoA geometry rebased onto the stroke's own origin.
 */
function buildGeometry(thinned: Polyline, worldPerPx: number): StrokeGeometry {
  const channelCount = thinned.pressures === undefined ? 2 : 3;
  // Smooth *then* resample (plan §7.1 orders them this way for a reason).
  // Resampling first turns the corner into a single vertex among collinear
  // neighbours, and a spline through collinear points is a straight line — the
  // stroke keeps its exact right angle and smoothing silently does nothing.
  const channels = splitChannels(
    interleave(thinned.xs, thinned.ys, thinned.pressures),
    channelCount,
  );
  const smoothed = mergeChannels(catmullRomChannels(channels, SMOOTH_SUBDIVISIONS));
  const resampled = resampleUniform({
    points: positionsOf(smoothed, channelCount),
    ...(thinned.pressures === undefined ? {} : { pressures: pressuresOf(smoothed, 3) }),
    stepWorld: resampleStep(thinned, worldPerPx),
  });
  return toGeometry(capVertices(resampled, channelCount), thinned.pressures !== undefined);
}

/**
 * Reads the commit-time world-per-pixel scale, defaulting to the 1:1 baseline.
 *
 * The default keeps a caller with no camera on the old fixed-step behaviour; the
 * tool always supplies a live value, because a fixed world-space threshold
 * measures the wrong thing when the document under the pen is magnified.
 *
 * @param worldPerPx - The supplied scale, if any.
 * @returns A finite positive scale.
 * @throws RangeError when a supplied scale is unusable. Silently substituting a
 *   default would store a stroke at the wrong resolution, which is a rendering
 *   defect that looks like a bug in the outlineer.
 */
function readWorldPerPx(worldPerPx: number | undefined): number {
  if (worldPerPx === undefined) {
    return DEFAULT_WORLD_PER_PX;
  }
  if (!Number.isFinite(worldPerPx) || worldPerPx <= 0) {
    throw new RangeError(
      `pen stroke worldPerPx must be positive and finite, got ${String(worldPerPx)}`,
    );
  }
  return worldPerPx;
}

/**
 * Drops samples closer than {@link MIN_SAMPLE_SPACING_PX} pixels to the previous,
 * always keeping the first and the last.
 *
 * The threshold is in pixels, not world units: at 16× zoom a 0.25-world-unit
 * threshold is 4 screen px, and thinning at that spacing discards the samples a
 * deliberately drawn tight curve consists of. Scaling the threshold by
 * `worldPerPx` keeps it a constant fraction of a rendered pixel at every zoom.
 *
 * The last sample is the pen lift; dropping it shortens the stroke. A
 * non-finite coordinate is rejected rather than skipped, because a `NaN` would
 * propagate into the bbox, then into the spatial index, where it breaks pruning
 * for every later query.
 */
function thinSamples(samples: readonly RawSample[], worldPerPx: number): Polyline {
  const xs: number[] = [];
  const ys: number[] = [];
  const pressures: number[] = [];
  let hasPressure = false;
  const minSpacingWorld = MIN_SAMPLE_SPACING_PX * worldPerPx;

  for (const sample of samples) {
    if (!Number.isFinite(sample.xWorld) || !Number.isFinite(sample.yWorld)) {
      throw new RangeError('pen stroke sample has a non-finite coordinate');
    }
    const previousX = xs[xs.length - 1];
    const previousY = ys[ys.length - 1];
    if (
      previousX !== undefined &&
      previousY !== undefined &&
      Math.hypot(sample.xWorld - previousX, sample.yWorld - previousY) < minSpacingWorld &&
      // Never drop the final sample: the pen lift must survive.
      sample !== samples[samples.length - 1]
    ) {
      continue;
    }
    xs.push(sample.xWorld);
    ys.push(sample.yWorld);
    if (sample.pressure !== undefined) {
      hasPressure = true;
      pressures.push(sample.pressure);
    } else {
      pressures.push(0);
    }
  }

  return { xs, ys, pressures: hasPressure ? pressures : undefined };
}

/**
 * The resampling step: one vertex per rendered pixel at commit zoom, widened so
 * a very long stroke stays under the vertex cap.
 *
 * Scaling by `worldPerPx` is what makes a zoomed-in stroke store as many vertices
 * as it occupies pixels. The old fixed 1-world-unit step put vertices 16 screen
 * px apart at 16×, and the outlineer then drew a visible chain of straight
 * segments where the user had drawn a curve.
 *
 * Widening the step decimates the stroke uniformly; truncating it instead would
 * lose the end of the stroke, which is visible on screen.
 */
function resampleStep(polyline: Polyline, worldPerPx: number): number {
  let length = 0;
  for (let index = 1; index < polyline.xs.length; index += 1) {
    length += Math.hypot(
      (polyline.xs[index] ?? 0) - (polyline.xs[index - 1] ?? 0),
      (polyline.ys[index] ?? 0) - (polyline.ys[index - 1] ?? 0),
    );
  }
  return Math.max(RESAMPLE_STEP_PX * worldPerPx, length / MAX_STROKE_VERTICES);
}

/** Subdivision factor of the smoothing spline; 4 is smooth at a 1-unit resample. */
const SMOOTH_SUBDIVISIONS = 4;

/** Splits an interleaved array into `channelCount` parallel channels. */
function splitChannels(source: readonly number[], channelCount: number): number[][] {
  const channels: number[][] = Array.from({ length: channelCount }, () => []);
  for (let index = 0; index < source.length; index += 1) {
    channels[index % channelCount]?.push(source[index] ?? 0);
  }
  return channels;
}

/** Merges parallel channels back into one interleaved array. */
function mergeChannels(channels: readonly (readonly number[])[]): number[] {
  const output: number[] = [];
  const count = channels[0]?.length ?? 0;
  for (let index = 0; index < count; index += 1) {
    for (const channel of channels) {
      output.push(channel[index] ?? 0);
    }
  }
  return output;
}

/** Interleaves x, y, and (optionally) pressure into one channel array. */
function interleave(
  xs: readonly number[],
  ys: readonly number[],
  pressures: readonly number[] | undefined,
): number[] {
  const output: number[] = [];
  for (let index = 0; index < xs.length; index += 1) {
    output.push(xs[index] ?? 0, ys[index] ?? 0);
    if (pressures !== undefined) {
      output.push(pressures[index] ?? 0);
    }
  }
  return output;
}

/** Extracts the interleaved positions from a channel array. */
function positionsOf(source: readonly number[], channelCount: number): number[] {
  const output: number[] = [];
  for (let index = 0; index < source.length; index += channelCount) {
    output.push(source[index] ?? 0, source[index + 1] ?? 0);
  }
  return output;
}

/** Extracts the pressure channel from an interleaved array. */
function pressuresOf(source: readonly number[], channelCount: number): number[] {
  const output: number[] = [];
  for (let index = 2; index < source.length; index += channelCount) {
    output.push(source[index] ?? 0);
  }
  return output;
}

/**
 * Trims a resampled path to {@link MAX_STROKE_VERTICES} points.
 *
 * The resample step already widens for a long gesture, but it is computed from
 * the *thinned* polyline's length and applied to the *smoothed* one, whose
 * spline is slightly longer, and the first and last samples are emitted on top
 * of the budget. The result was 10 001 points for a long stroke — one over the
 * cap the file format accepts, so the stroke drew and could not be saved.
 *
 * Decimation, not truncation: the last point is the pen lift, and dropping it
 * shortens the stroke the user watched themselves draw (the same reason
 * `resampleStep` widens the step instead of cutting the tail). Every `stride`-th
 * point is kept plus the final one, so a capped stroke is the same shape at a
 * coarser vertex spacing.
 *
 * @param points - Interleaved points at `channelCount` values each.
 * @param channelCount - 2 for positions only, 3 with a pressure channel.
 * @returns The same array when it is already under the cap, else a decimated one.
 */
function capVertices(points: readonly number[], channelCount: number): readonly number[] {
  const count = Math.floor(points.length / channelCount);
  if (count <= MAX_STROKE_VERTICES) {
    return points;
  }
  const step = (count - 1) / (MAX_STROKE_VERTICES - 1);
  const capped: number[] = [];
  for (let index = 0; index < MAX_STROKE_VERTICES; index += 1) {
    // `step` is above 1 here, so consecutive rounded indices strictly increase:
    // no point is emitted twice and no vertex is skipped out of order.
    const source = Math.round(index * step) * channelCount;
    capped.push(...points.slice(source, source + channelCount));
  }
  return capped;
}

/**
 * Converts the interleaved resampled array into SoA geometry, rebased onto an
 * origin and float32-rounded.
 *
 * The origin is the exact midpoint of the centreline's bounding box (ADR 0012),
 * stored in float64. Offsets are then the stroke's own extent — a screenful at
 * the zoom it was drawn — so their float32 quantum stays far below a device
 * pixel no matter where the ink sits in the document.
 */
function toGeometry(smoothed: readonly number[], hasPressure: boolean): StrokeGeometry {
  const channelCount = hasPressure ? 3 : 2;
  const count = Math.floor(smoothed.length / channelCount);
  const origin = originOf(smoothed, channelCount, count);
  const xs = new Float32Array(count);
  const ys = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    xs[index] = (smoothed[index * channelCount] ?? 0) - origin.xWorld;
    ys[index] = (smoothed[index * channelCount + 1] ?? 0) - origin.yWorld;
  }
  if (!hasPressure) {
    return { origin, xs, ys, pressure: null };
  }
  const pressure = new Float32Array(count);
  for (let index = 0; index < count; index += 1) {
    pressure[index] = smoothed[index * channelCount + 2] ?? 0;
  }
  return { origin, xs, ys, pressure };
}

/** The exact centre of the centreline bounds, in world units. */
function originOf(
  interleaved: readonly number[],
  channelCount: number,
  count: number,
): StrokeOrigin {
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < count; index += 1) {
    const x = interleaved[index * channelCount] ?? 0;
    const y = interleaved[index * channelCount + 1] ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { xWorld: (minX + maxX) / 2, yWorld: (minY + maxY) / 2 };
}

/** The stored offsets as a flat position array, in stroke-local units. */
function toLocalPoints(geometry: StrokeGeometry): number[] {
  const points: number[] = [];
  for (let index = 0; index < geometry.xs.length; index += 1) {
    points.push(geometry.xs[index] ?? 0, geometry.ys[index] ?? 0);
  }
  return points;
}

/** Reconstructs flat **world** positions from stored geometry by adding the origin. */
function toFlatPoints(geometry: StrokeGeometry): number[] {
  return shiftOutline(toLocalPoints(geometry), geometry.origin);
}

/** Translates a flat local polygon into world units. */
function shiftOutline(points: readonly number[], origin: StrokeOrigin): number[] {
  const shifted: number[] = [];
  for (let index = 0; index < points.length; index += 2) {
    shifted.push((points[index] ?? 0) + origin.xWorld, (points[index + 1] ?? 0) + origin.yWorld);
  }
  return shifted;
}

/**
 * Bounds of the drawn stroke, from its outline.
 *
 * The outline is derived from the float32-rounded, origin-rebased geometry, so
 * the stored bbox and the stored points cannot disagree by a rounding error —
 * which would let an indexed object fall a float32-ulp outside the rect it was
 * indexed with.
 */
function boundsOf(outline: readonly number[], geometry: StrokeGeometry): WorldRect {
  if (outline.length < 2) {
    return boundsOfPoints(geometry);
  }
  return worldRectFromCorners(
    extreme(outline, 0, Math.min),
    extreme(outline, 1, Math.min),
    extreme(outline, 0, Math.max),
    extreme(outline, 1, Math.max),
  );
}

/** Falls back to the centreline bounds when no outline could be built. */
function boundsOfPoints(geometry: StrokeGeometry): WorldRect {
  const points = toFlatPoints(geometry);
  return worldRectFromCorners(
    extreme(points, 0, Math.min),
    extreme(points, 1, Math.min),
    extreme(points, 0, Math.max),
    extreme(points, 1, Math.max),
  );
}

/** Min or max of every even (`stride` 0) or odd (`stride` 1) value. */
function extreme(values: readonly number[], stride: 0 | 1, reduce: typeof Math.min): number {
  let result = reduce === Math.min ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY;
  for (let index = stride; index < values.length; index += 2) {
    result = reduce(result, values[index] ?? result);
  }
  return Number.isFinite(result) ? result : 0;
}
