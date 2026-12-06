/**
 * Precise hit testing against scene geometry (plan §7.3, M2-2, M2-9).
 *
 * The spatial index answers "which objects are *near* this point" with bbox
 * intersection, which is a cheap first pass and nothing more: a diagonal stroke's
 * bbox contains a large empty triangle, so a bbox hit would erase ink the user
 * never touched. This module is the second pass — an exact distance test against
 * the stroke's centreline and its width at each point.
 *
 * The whole-stroke eraser (plan §7.3) is the only caller today. It needs one
 * property above all: *what the user sees under the eraser is what gets erased*.
 * That is why the test measures against the same width function the outline is
 * built from ({@link widthAt}) rather than a nominal style width — a tapered
 * stroke is narrow at its tip, and erasing there must need a closer touch than
 * erasing at its fat middle.
 *
 * Segmentation is done in world units on the stored `Float32Array` geometry, not
 * on the outline: the outline is what is painted, but the centreline plus the
 * width function is the cheaper equivalent for a distance test, and it is the
 * same data the outline derives from. The geometry's positions are offsets from
 * a per-stroke origin (ADR 0012), so the origin is added back once per stroke
 * before any world-space distance is measured.
 */

import { expandWorldRect, type WorldRect } from '../shared/geometry.ts';
import { widthAt } from './pen/outline.ts';
import type { PenStroke, SceneObject } from './types.ts';

/** A circular eraser probe in world units. */
export interface EraseProbe {
  readonly xWorld: number;
  readonly yWorld: number;
  /** Eraser radius in world units. Must be positive and finite. */
  readonly radiusWorld: number;
}

/**
 * Reports whether an eraser probe touches a stroke's ink.
 *
 * The test is `distance(probe centre, nearest centreline point) <= eraserRadius +
 * halfWidth`, which is the exact condition for a disc to touch a disc-swept path.
 * Touching counts as a hit, for the same reason touching rects intersect
 * (`shared/geometry.ts`): an eraser dragged along the visible edge of a stroke
 * removes it, because the user saw contact.
 *
 * @param stroke - The stroke to test.
 * @param baseWidthWorld - The style's base width, before the pressure taper.
 * @param probe - The eraser position and radius.
 * @returns True when the probe reaches the ink.
 * @throws RangeError when the probe carries a non-finite value or a negative
 *   radius. A silently missed hit reads as a broken eraser, which is far harder
 *   to diagnose than a refused input.
 */
export function hitTestStroke(
  stroke: PenStroke,
  baseWidthWorld: number,
  probe: EraseProbe,
): boolean {
  assertValidProbe(probe);
  const { xs, ys } = stroke.geometry;
  const pointCount = Math.min(xs.length, ys.length);
  if (pointCount === 0) {
    return false;
  }
  if (pointCount === 1) {
    // A degenerate stroke is a single ink disc at its only point.
    return hitTestSegment(stroke, baseWidthWorld, probe, { fromIndex: 0, toIndex: 0 });
  }
  for (let index = 1; index < pointCount; index += 1) {
    if (hitTestSegment(stroke, baseWidthWorld, probe, { fromIndex: index - 1, toIndex: index })) {
      return true;
    }
  }
  // The final point is covered by the last segment's endpoint projection, so no
  // separate test is needed. Pressure is read from that same index inside
  // `hitTestSegment`, keeping the width in step with the segment it belongs to.
  return false;
}

/**
 * The world rect an index query must cover before {@link hitTestStroke} runs.
 *
 * A bbox query is only a candidate filter, so it has to be a superset of every
 * stroke the precise test could accept. The ink can extend at most the *widest*
 * possible half-width from the centreline bbox (pressure only narrows), so the
 * rect is the probe disc expanded by that half-width. Querying tighter than this
 * drops candidates the exact test would have accepted, which shows up as an
 * eraser that intermittently misses.
 *
 * @param probe - The eraser position and radius.
 * @param maxHalfWidthWorld - The largest half-width any style in the document can
 *   produce, usually half the widest style's width.
 * @returns A rect guaranteed to contain every hit.
 * @throws RangeError when the probe is invalid or the half-width is negative.
 */
export function probeQueryRect(probe: EraseProbe, maxHalfWidthWorld: number): WorldRect {
  assertValidProbe(probe);
  if (!Number.isFinite(maxHalfWidthWorld) || maxHalfWidthWorld < 0) {
    throw new RangeError(
      `hit test: maxHalfWidthWorld must be non-negative, got ${String(maxHalfWidthWorld)}`,
    );
  }
  const reach = probe.radiusWorld + maxHalfWidthWorld;
  return expandWorldRect(
    {
      minXWorld: probe.xWorld,
      minYWorld: probe.yWorld,
      maxXWorld: probe.xWorld,
      maxYWorld: probe.yWorld,
    },
    reach,
  );
}

/**
 * Filters candidate objects from a spatial-index query with {@link hitTestStroke}.
 *
 * Convenience for the eraser path so the "bbox pass, then exact pass" shape is
 * named in one place and cannot be reimplemented with the passes swapped.
 *
 * @param candidates - Objects from a bbox query, typically `probeQueryRect`.
 * @param widthOf - Resolves an object's base width, usually through its style.
 * @param probe - The eraser position and radius.
 * @returns The strokes the probe actually touches, in candidate order.
 * @throws RangeError when the probe is invalid.
 */
export function hitTestCandidates(
  candidates: readonly SceneObject[],
  widthOf: (object: SceneObject) => number,
  probe: EraseProbe,
): PenStroke[] {
  assertValidProbe(probe);
  const hits: PenStroke[] = [];
  for (const object of candidates) {
    // Exhaustive by construction: every kind the scene holds today is a pen. A
    // new kind lands here with a compiler error rather than a silent skip.
    if (object.kind !== 'pen') {
      continue;
    }
    if (hitTestStroke(object, widthOf(object), probe)) {
      hits.push(object);
    }
  }
  return hits;
}

/**
 * Tests one segment of a stroke at the width interpolated to the nearest point.
 *
 * The width is interpolated along the projection parameter, not taken from an
 * endpoint. A single long segment can carry a large taper — the pipeline
 * resamples at one world unit so it rarely does in practice, but a loaded or
 * hand-built stroke can — and an endpoint width would then erase ink a whole
 * stroke-width away from where the user's eraser actually is.
 */
function hitTestSegment(
  stroke: PenStroke,
  baseWidthWorld: number,
  probe: EraseProbe,
  span: { readonly fromIndex: number; readonly toIndex: number },
): boolean {
  const { fromIndex, toIndex } = span;
  const { xs, ys, pressure, origin } = stroke.geometry;
  const ax = (xs[fromIndex] ?? 0) + origin.xWorld;
  const ay = (ys[fromIndex] ?? 0) + origin.yWorld;
  const bx = (xs[toIndex] ?? 0) + origin.xWorld;
  const by = (ys[toIndex] ?? 0) + origin.yWorld;
  const { distance, t } = projectOntoSegment(probe.xWorld, probe.yWorld, { ax, ay, bx, by });
  const halfWidth = interpolateHalfWidth(
    baseWidthWorld,
    pressure?.[fromIndex],
    pressure?.[toIndex],
    t,
  );
  return distance <= probe.radiusWorld + halfWidth;
}

/**
 * Half the stroke width at parameter `t` along a segment.
 *
 * `widthAt` is applied to each endpoint and the results blended, so the pressure
 * floor ({@link widthAt}'s minimum fraction) is honoured at both ends rather
 * than the taper crossing below it.
 */
function interpolateHalfWidth(
  baseWidthWorld: number,
  pressureFrom: number | undefined,
  pressureTo: number | undefined,
  t: number,
): number {
  const fromWidth = widthAt(baseWidthWorld, pressureFrom);
  const toWidth = widthAt(baseWidthWorld, pressureTo);
  return (fromWidth + (toWidth - fromWidth) * t) / 2;
}

/** The result of projecting a point onto a segment. */
interface Projection {
  /** Distance from the point to the nearest point of the segment. */
  readonly distance: number;
  /** Clamped parameter `[0, 1]` of that nearest point along the segment. */
  readonly t: number;
}

/** A segment's endpoints, grouped so the projection stays inside the §6 param limit. */
interface Segment {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
}

/**
 * Projects a point onto a line segment.
 *
 * The projection is clamped to the segment's ends, which is what makes a point
 * beyond an endpoint measure to the endpoint rather than to the infinite line.
 * Degenerate segments (a zero-length chord) fall out correctly: the projection
 * divides by zero, so the `lengthSquared === 0` guard returns the endpoint
 * distance instead of `NaN`.
 *
 * @param px - Point x.
 * @param py - Point y.
 * @param segment - The segment's endpoints.
 * @returns The distance and the clamped parameter.
 */
function projectOntoSegment(px: number, py: number, segment: Segment): Projection {
  const { ax, ay, bx, by } = segment;
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSquared = dx * dx + dy * dy;
  if (lengthSquared === 0) {
    return { distance: Math.hypot(px - ax, py - ay), t: 0 };
  }
  const raw = ((px - ax) * dx + (py - ay) * dy) / lengthSquared;
  const t = Math.min(1, Math.max(0, raw));
  return { distance: Math.hypot(px - (ax + t * dx), py - (ay + t * dy)), t };
}

/** Rejects a probe the distance math cannot answer meaningfully. */
function assertValidProbe(probe: EraseProbe): void {
  if (!Number.isFinite(probe.xWorld) || !Number.isFinite(probe.yWorld)) {
    throw new RangeError(
      `hit test: probe is not finite: (${String(probe.xWorld)}, ${String(probe.yWorld)})`,
    );
  }
  if (!Number.isFinite(probe.radiusWorld) || probe.radiusWorld < 0) {
    throw new RangeError(`hit test: radius must be non-negative, got ${String(probe.radiusWorld)}`);
  }
}
