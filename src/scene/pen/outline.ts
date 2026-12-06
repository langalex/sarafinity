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

/**
 * Arc segments in a round cap.
 *
 * A fan of straight segments inscribes a polygon inside the true cap circle; the
 * depth of each flat spot is `r · (1 − cos(π / (2·segments)))`. The old constant
 * of six put that at 3.4% of the radius — roughly one device pixel on a 32 px
 * half-width and more as the width setting grows, so a wide stroke's ends read as
 * blunt, faceted tips. Thirty-two segments bring the flat spot to 0.12% of the
 * radius: under a tenth of a device pixel at the 64 px maximum width on a 2×
 * display, and still sub-pixel at 600 dpi print.
 *
 * The count is deliberately fixed rather than derived from a zoom or LOD. The
 * stored outline is resolution-independent — every tile at every LOD rebuilds the
 * same polygon — and a count that varied would make the cap's extent differ
 * between the commit-time bbox and the raster-time fill.
 */
const CAP_SEGMENTS = 32;
/** A segment shorter than this is never a usable direction (see `directionNoiseFloor`). */
const MIN_DIRECTION_LENGTH = 1e-9;
/**
 * Shortest chord, as a fraction of its coordinates' magnitude, that can carry a
 * trusted direction.
 *
 * Float32's quantum is `2^-23` of the magnitude, so this is four to eight quanta:
 * a chord below it is rounding noise rather than travel, and its perpendicular is
 * arbitrarily rotated. See {@link directionNoiseFloor}.
 */
const FLOAT32_DIRECTION_NOISE = 2 ** -21;
/**
 * Longest number of neighbours {@link legPerpendicular} searches for a usable
 * chord.
 *
 * The pipeline resamples at one device pixel, so the next point almost always
 * clears the noise floor and the first step succeeds. Four is enough for a
 * quantised tail while keeping the per-vertex cost bounded on pathological input.
 */
const MAX_LEG_LOOKAHEAD = 4;
/**
 * Half-width, in resampled vertices, of the window the nib's direction is
 * averaged over (see {@link nibFactorAt}).
 *
 * The nib's width is a property of the *drawing direction*, and the centreline is
 * resampled at about one vertex per device pixel. Measured chord by chord, a
 * sub-pixel wobble in the input makes consecutive chords point along the nib's
 * thin axis and across it in turn, so a straight calligraphic stroke paints as
 * wide facets separated by hairline notches — which reads as a jittery, "janky"
 * line even though every individual vertex is correct. Averaging the direction
 * over a few pixels recovers the direction the hand was drawing in. Eight
 * vertices either side covers about sixteen device pixels: short enough that a
 * real turn re-orients the nib within a fraction of a CSS inch, long enough to
 * swallow pointer jitter.
 */
const NIB_SMOOTH_STEPS = 8;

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

/**
 * A calligraphic nib: a flat face whose stroke width depends on direction.
 *
 * The nib is a unit direction (`nibCos`, `nibSin`) along the broad face. A stroke
 * travelling **along** that line is thin — the nib slides edge-on — and a stroke
 * across it is full width. This is the width law the plan gives a pen as
 * `width = baseWidth × f(pressure) × taper`, with one more factor, `f(angle)`.
 *
 * Stored as a direction rather than an angle so {@link widthFactorAt} is two
 * multiplies and no trigonometry per vertex. The scene stores the resulting
 * outline, so the nib's appearance never depends on which way the document was
 * travelled afterwards — only on the direction each segment was drawn.
 */
export interface NibSpec {
  /** Cosine of the nib face's direction, in the scene's coordinate frame. */
  readonly nibCos: number;
  /** Sine of the nib face's direction. */
  readonly nibSin: number;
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
  /** Optional calligraphic nib; when present the width varies with direction. */
  readonly nib?: NibSpec;
  /**
   * Smallest multiple of the base width a nib stroke keeps when it travels
   * exactly along the nib's thin axis — a hairline rather than a gap.
   */
  readonly nibFloor?: number;
}

/**
 * The default floor for a nib stroke (see {@link OutlineOptions.nibFloor}).
 *
 * A flat face has zero width when seen edge-on; a committed stroke with a
 * zero-width vertex would let the outline pinch shut and read as a gap. Ten
 * percent is one device pixel of a 10 px stroke, so an "edge-on" calligraphic line
 * still shows as a fine line and never disappears.
 */
export const DEFAULT_NIB_FLOOR = 0.1;

/**
 * Width multiplier for a stroke segment travelling in `(dirX, dirY)`.
 *
 * The stroke's width is the projection of its **normal** onto the nib face:
 * for the left-normal `n = (dy, −dx) / |d|`, that is
 * `|−dirX·nibSin + dirY·nibCos| / |d|`. Projecting the normal (not the direction)
 * is what makes the sign vanish and the width symmetric: a line drawn up/right and
 * one drawn down-left are equally thin.
 *
 * That projection **is** the fraction of base width already: for a unit face it
 * is `0` along the thin axis and `1` across it, and every direction in between
 * falls naturally between those two — no scaling and no cap. Capping it at the
 * setting (`min(1, 2·projection)`) made a vertical stroke and an up/left stroke
 * both saturate, erasing the medium line the tool is specified by.
 *
 * The result is floored at {@link DEFAULT_NIB_FLOOR}, so a stroke exactly along
 * the thin axis is a hairline rather than a gap.
 *
 * @param dirX - X component of the segment's direction; need not be unit length.
 * @param dirY - Y component of the segment's direction.
 * @param nib - The nib face, supplied by the pen preset.
 * @returns A multiplier in `[DEFAULT_NIB_FLOOR, 1]`, where `1` is the full base
 *   width (across the face) and the floor is a hairline along the thin axis.
 */
export function widthFactorAt(dirX: number, dirY: number, nib: NibSpec): number {
  const length = Math.hypot(dirX, dirY);
  if (!Number.isFinite(length) || length < MIN_DIRECTION_LENGTH) {
    return 1;
  }
  const projection = Math.abs((dirY * nib.nibCos - dirX * nib.nibSin) / length);
  return Math.min(1, Math.max(DEFAULT_NIB_FLOOR, projection));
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
  const { points } = options;
  const left: Vec[] = [];
  const right: Vec[] = [];
  const state: NormalState = { last: undefined };
  for (let index = 0; index < pointCount; index += 1) {
    const point = readPoint(points, index);
    const normal = normalAt(points, pointCount, index, state);
    const half = widthAtVertex({ options, index, pointCount }) / 2;
    left.push({ x: point.x + normal.x * half, y: point.y + normal.y * half });
    right.push({ x: point.x - normal.x * half, y: point.y - normal.y * half });
  }
  return { left, right };
}

/** Which vertex of which stroke {@link widthAtVertex} is measuring. */
interface VertexRef {
  readonly options: OutlineOptions;
  readonly index: number;
  readonly pointCount: number;
}

/**
 * The stroke's full width at one vertex, from the three width laws that apply.
 *
 * Pressure, the end taper, and the nib **multiply**: a light-pressure stroke that
 * also has an explicit taper narrows by both, and a nib narrows it again by its
 * direction, rather than any one replacing the others. Kept out of {@link buildRims}
 * so that loop stays inside the AGENTS.md §6 complexity budget.
 *
 * @param ref - The stroke and the vertex to measure.
 * @returns A positive width in world units.
 */
function widthAtVertex(ref: VertexRef): number {
  const { options, index, pointCount } = ref;
  const { points, widthWorld, pressures, pressureFloor, taper, nib } = options;
  const taperFactor = taper === undefined ? 1 : taperFactorAt(index, pointCount, taper);
  const nibFactor = nib === undefined ? 1 : nibFactorAt(points, pointCount, index, nib);
  return widthAt(widthWorld, pressures?.[index], pressureFloor) * taperFactor * nibFactor;
}

/**
 * The nib multiplier at one vertex, from the curve's direction there.
 *
 * The direction is the **sum of the unit chords over a window either side** of
 * the vertex ({@link NIB_SMOOTH_STEPS}), not the outgoing chord alone. Projecting
 * one resampled chord (about one device pixel long) means a sub-pixel wobble
 * swings the factor between the hairline floor and full width from vertex to
 * vertex, which paints a faceted, notched line. The window's sum is the average
 * heading over a few pixels, so the width follows the direction the stroke is
 * being drawn in. Chords are summed as unit vectors so a genuine turn still
 * re-orients the nib over the window rather than only shortening it.
 *
 * The window is clamped at the ends rather than shrinking to one chord: the cap's
 * orientation comes from the end normal, and a lone final chord — often the
 * quantised pen lift — must not decide the width of the whole tip.
 *
 * A degenerate window (every chord below the noise floor) stays at full width
 * rather than collapsing by a ratio read from rounding noise.
 *
 * @param points - The flat centreline.
 * @param pointCount - Number of vertices.
 * @param index - The vertex.
 * @param nib - The nib face.
 * @returns A width multiplier from {@link widthFactorAt}.
 */
function nibFactorAt(
  points: readonly number[],
  pointCount: number,
  index: number,
  nib: NibSpec,
): number {
  let sumX = 0;
  let sumY = 0;
  const first = Math.max(0, index - NIB_SMOOTH_STEPS);
  const last = Math.min(index + NIB_SMOOTH_STEPS, pointCount - 1);
  for (let vertex = first; vertex < last; vertex += 1) {
    const fromX = points[vertex * 2] ?? 0;
    const fromY = points[vertex * 2 + 1] ?? 0;
    const toX = points[(vertex + 1) * 2] ?? 0;
    const toY = points[(vertex + 1) * 2 + 1] ?? 0;
    const dx = toX - fromX;
    const dy = toY - fromY;
    const length = Math.hypot(dx, dy);
    if (length >= directionNoiseFloor(fromX, fromY, toX, toY)) {
      sumX += dx / length;
      sumY += dy / length;
    }
  }
  if (Math.hypot(sumX, sumY) < MIN_DIRECTION_LENGTH) {
    return 1;
  }
  return widthFactorAt(sumX, sumY, nib);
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
 * The unit normal at a vertex, averaged across the adjacent legs.
 *
 * Averaging is the mitre: using only the incoming segment's perpendicular leaves
 * a notch on the outside of every turn. Degenerate neighbours are skipped (their
 * perpendicular is undefined) and a vertex surrounded by degenerate segments
 * reuses the last good normal, so a held-still stylus cannot produce `NaN`.
 *
 * A leg too short to express its direction is skipped in favour of a longer one
 * (see {@link legPerpendicular}). That matters most at the ends, where the cap's
 * whole orientation comes from one normal: a quantisation-dominated final chord
 * would otherwise rotate the cap off the stroke's axis.
 */
function normalAt(
  points: readonly number[],
  pointCount: number,
  index: number,
  state: NormalState,
): Vec {
  let sumX = 0;
  let sumY = 0;
  if (index > 0) {
    const unit = legPerpendicular(points, pointCount, index, -1);
    if (unit !== undefined) {
      sumX += unit.x;
      sumY += unit.y;
      state.last = unit;
    }
  }
  if (index < pointCount - 1) {
    const unit = legPerpendicular(points, pointCount, index, 1);
    if (unit !== undefined) {
      sumX += unit.x;
      sumY += unit.y;
      state.last = unit;
    }
  }
  const length = Math.hypot(sumX, sumY);
  if (length < MIN_DIRECTION_LENGTH) {
    // Opposite neighbours (a perfect fold-back), a quantised path with no
    // trustworthy leg, or an all-degenerate vertex. `longestLeg` is the best
    // available estimate when the quantiser has eaten every chord.
    const best = longestLeg(points, pointCount, index);
    return best ?? state.last ?? { x: 0, y: -1 };
  }
  return { x: sumX / length, y: sumY / length };
}

/**
 * The perpendicular for the leg leaving `index` toward `step` (`±1`), reaching
 * past neighbours whose chord is too short to carry a direction.
 *
 * Stored geometry is `Float32Array`, so a chord spanning only a few quanta of its
 * coordinate magnitude has an essentially arbitrary direction. At ±1e5 the
 * quantum is ~0.008 world units, and the resampler emits one point per device
 * pixel: a pen lift that barely moves leaves a final chord of one quantum in one
 * axis, whose perpendicular is 90° off the stroke. The cap built from it bulges
 * sideways instead of forward, which reads as a cut-off or rotated end —
 * proportional to the stroke width and invisible on a hairline.
 *
 * The nearest leg that clears {@link directionNoiseFloor} is used instead, because
 * a rejected leg's perpendicular is arbitrarily rotated and must not be averaged
 * in — summing a 90°-wrong normal into the mitre tilts the rim and the cap by
 * half that error.
 *
 * The lookahead is bounded so a pathological entirely-quantised path costs a
 * constant factor per vertex rather than turning the build into a quadratic.
 */
function legPerpendicular(
  points: readonly number[],
  pointCount: number,
  index: number,
  step: 1 | -1,
): Vec | undefined {
  for (let lookahead = 1; lookahead <= MAX_LEG_LOOKAHEAD; lookahead += 1) {
    const neighbour = index + step * lookahead;
    if (neighbour < 0 || neighbour >= pointCount) {
      return undefined;
    }
    // Travel order, not read order: `chordPerpendicular` always walks from the
    // lower index to the higher, which is the direction the stroke was drawn.
    const unit =
      step === 1
        ? chordPerpendicular(points, index, neighbour)
        : chordPerpendicular(points, neighbour, index);
    if (unit !== undefined) {
      return unit;
    }
  }
  return undefined;
}

/**
 * The longest usable leg at a vertex, from either side, for the case where no
 * leg clears the noise floor.
 *
 * That regime is real: at 1e6 world units with a 64× zoom the resampler's step is
 * below a float32 quantum and every chord quantises. Returning `undefined` there
 * would leave every normal at a constant, which flattens the stroke into one
 * straight band; the longest chord's direction is noise, but the *drift* across
 * several points still points along the path, so a wider baseline is the best
 * estimate available.
 */
function longestLeg(points: readonly number[], pointCount: number, index: number): Vec | undefined {
  let best: Vec | undefined;
  let bestLength = 0;
  for (const step of [-1, 1] as const) {
    const neighbour = index + step * MAX_LEG_LOOKAHEAD;
    if (neighbour < 0 || neighbour >= pointCount) {
      continue;
    }
    const unit =
      step === 1
        ? chordPerpendicular(points, index, neighbour)
        : chordPerpendicular(points, neighbour, index);
    if (unit === undefined) {
      continue;
    }
    const length = Math.hypot(
      (points[index * 2] ?? 0) - (points[neighbour * 2] ?? 0),
      (points[index * 2 + 1] ?? 0) - (points[neighbour * 2 + 1] ?? 0),
    );
    if (length > bestLength) {
      best = unit;
      bestLength = length;
    }
  }
  return best;
}

/**
 * The left-hand perpendicular of the chord from point `fromIndex` to `toIndex`,
 * or `undefined` when the chord is too short to carry a direction.
 *
 * Rotating the direction by −90° gives the "left" normal for a path travelling
 * in increasing x, which is the convention the outline walk assumes. Callers pass
 * the indices in travel order, so the returned normal is always on the left of
 * the stroke.
 */
function chordPerpendicular(
  points: readonly number[],
  fromIndex: number,
  toIndex: number,
): Vec | undefined {
  const fromX = points[fromIndex * 2] ?? 0;
  const fromY = points[fromIndex * 2 + 1] ?? 0;
  const toX = points[toIndex * 2] ?? 0;
  const toY = points[toIndex * 2 + 1] ?? 0;
  // `sqrt` rather than `hypot`: this runs twice per vertex inside the tile raster
  // budget, and every chord here is far from overflow, the only case `hypot` buys.
  const dx = toX - fromX;
  const dy = toY - fromY;
  const length = Math.sqrt(dx * dx + dy * dy);
  if (length < directionNoiseFloor(fromX, fromY, toX, toY)) {
    return undefined;
  }
  return { x: dy / length, y: -dx / length };
}

/**
 * Shortest chord whose direction is meaningful at these coordinates.
 *
 * Stored geometry is `Float32Array`, whose quantum at magnitude `m` is roughly
 * `m · 2^-23`. A chord of `n` quanta has a direction error near `1/n` radians, so
 * four quanta caps that around 14°. The bound used here is `m · 2^-21`, the upper
 * end of the four-quantum range: it can reject a chord of up to eight quanta,
 * which is still far below one device pixel wherever the source data has real
 * resolution. Relative arithmetic keeps this to one multiply; a `log2`/`pow`
 * pair per leg was measurably slower than the rest of the vertex loop.
 */
function directionNoiseFloor(fromX: number, fromY: number, toX: number, toY: number): number {
  const magnitude = Math.max(Math.abs(fromX), Math.abs(fromY), Math.abs(toX), Math.abs(toY));
  if (magnitude < MIN_DIRECTION_LENGTH) {
    return MIN_DIRECTION_LENGTH;
  }
  return magnitude * FLOAT32_DIRECTION_NOISE;
}

/**
 * Appends a round cap approximating the semicircle from `from` to `to`.
 *
 * `from` and `to` are the two rim points at one end, and they are always
 * antipodal about the centreline endpoint: both rims are offset by the same
 * half-width along the same normal, so `from − centre = −(to − centre)`. The cap
 * is therefore exactly a half-turn, and which half is not a choice to infer:
 * walking the left rim forward and the right rim backward makes the polygon
 * counter-clockwise, so its boundary must also turn counter-clockwise across the
 * cap. That arc leaves the rim along `rotate(normal, +90°)`, which is the
 * **forward** tangent at the end cap and the **backward** tangent at the start
 * cap — i.e. it always bulges away from the stroke.
 *
 * Sweeping a constant `+π` is what makes that deterministic. Deriving the
 * direction from `endAngle − startAngle` looks equivalent, but the two angles
 * are a half-turn apart and floating point puts their difference on either side
 * of `±π`; reading its sign picked the inward half for roughly one stroke
 * direction in seven. At a large diameter that reads as the end of the stroke
 * having been flipped or rotated, and it is invisible at small ones.
 *
 * The fan's segment count is {@link CAP_SEGMENTS}: enough that the flat spots
 * between vertices stay below a tenth of a device pixel at the widest stroke the
 * settings allow, so the tip looks round rather than faceted at every size.
 */
function appendCap(polygon: number[], from: Vec | undefined, to: Vec | undefined): void {
  if (from === undefined || to === undefined) {
    return;
  }
  const centerX = (from.x + to.x) / 2;
  const centerY = (from.y + to.y) / 2;
  const radius = Math.hypot(from.x - centerX, from.y - centerY);
  if (radius < MIN_DIRECTION_LENGTH) {
    return;
  }
  const startAngle = Math.atan2(from.y - centerY, from.x - centerX);
  for (let step = 1; step < CAP_SEGMENTS; step += 1) {
    const angle = startAngle + (Math.PI * step) / CAP_SEGMENTS;
    polygon.push(centerX + Math.cos(angle) * radius, centerY + Math.sin(angle) * radius);
  }
}
