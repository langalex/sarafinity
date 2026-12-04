import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { buildOutline, type CapStyle } from './outline.ts';
import { isCapStyle } from './taper.ts';

/** Min/max of the even (x) or odd (y) values in a flat polygon. */
function span(polygon: readonly number[], axis: 0 | 1): { min: number; max: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (let index = axis; index < polygon.length; index += 2) {
    min = Math.min(min, polygon[index] ?? 0);
    max = Math.max(max, polygon[index] ?? 0);
  }
  return { min, max };
}

/** A point or pair of coordinates on a flat `[x0, y0, …]` array. */
interface Vec2 {
  readonly x: number;
  readonly y: number;
}

/**
 * Counts outline vertices closer to the centreline than the stroke's half-width.
 *
 * A correctly built outline's every vertex lies at least `halfWidth` from the
 * centreline segment; a cap that bulges inward drops below it. Only the
 * straight segment from the origin is tested, so the distance is a single
 * point-to-segment computation with no mitre ambiguity.
 */
function countInsideStroke(outline: readonly number[], end: Vec2, halfWidth: number): number {
  let count = 0;
  for (let index = 0; index < outline.length; index += 2) {
    const point = { x: outline[index] ?? 0, y: outline[index + 1] ?? 0 };
    if (distanceToSegment(point, { x: 0, y: 0 }, end) < halfWidth - 1e-6) {
      count += 1;
    }
  }
  return count;
}

/** Euclidean distance from a point to the segment `from → to`. */
function distanceToSegment(point: Vec2, from: Vec2, to: Vec2): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared === 0
      ? 0
      : Math.max(
          0,
          Math.min(1, ((point.x - from.x) * dx + (point.y - from.y) * dy) / lengthSquared),
        );
  return Math.hypot(point.x - (from.x + t * dx), point.y - (from.y + t * dy));
}

/**
 * Reports whether a point is inside a closed polygon, by the nonzero winding rule
 * the rasterizer fills with.
 *
 * The cap is a rounded shape, and a vertex-based check cannot see a flat spot
 * between two vertices — which is exactly what a coarse fan produces. This is the
 * same fill rule `scene-rasterizer.ts` draws with, so the test measures the shape
 * the user sees rather than the polygon's control points.
 */
function isFilled(polygon: readonly number[], point: Vec2): boolean {
  let winding = 0;
  const count = polygon.length / 2;
  for (let index = 0; index < count; index += 1) {
    const next = (index + 1) % count;
    const ax = polygon[index * 2] ?? 0;
    const ay = polygon[index * 2 + 1] ?? 0;
    const bx = polygon[next * 2] ?? 0;
    const by = polygon[next * 2 + 1] ?? 0;
    const side = (bx - ax) * (point.y - ay) - (point.x - ax) * (by - ay);
    if (ay <= point.y) {
      if (by > point.y && side > 0) {
        winding += 1;
      }
    } else if (by <= point.y && side < 0) {
      winding -= 1;
    }
  }
  return winding !== 0;
}

/**
 * Samples a ring at `radius` around `centre`, over the half-circle that points
 * along `direction` — the part of the cap that protrudes past the stroke.
 *
 * Returns the angles whose point is not filled. A round cap must fill every one:
 * its silhouette is a half-disc, and any gap is a flat spot on the tip.
 */
function unfilledCapAngles(
  polygon: readonly number[],
  centre: Vec2,
  direction: Vec2,
  radius: number,
): number[] {
  const base = Math.atan2(direction.y, direction.x);
  const gaps: number[] = [];
  // Sweep 170°, inset from the rim points on either side so the two straight rim
  // edges are not mistaken for cap gaps.
  for (let step = 0; step <= 17; step += 1) {
    const angle = base - (85 * Math.PI) / 180 + (step * 170 * Math.PI) / 180 / 17;
    const point = {
      x: centre.x + Math.cos(angle) * radius,
      y: centre.y + Math.sin(angle) * radius,
    };
    if (!isFilled(polygon, point)) {
      gaps.push((angle * 180) / Math.PI);
    }
  }
  return gaps;
}

describe('cap styles (plan §7.1 "close the caps with round or flat joins", M2-6)', () => {
  /** A straight horizontal line from (0,0) to (100,0) at width 8. */
  const line = [0, 0, 100, 0];

  it('defaults to round caps, which is what the pen ships with', () => {
    const outline = buildOutline({ points: line, widthWorld: 8 });
    const xs = span(outline, 0);
    // A round cap extends half the width past each end.
    expect(xs.max).toBeCloseTo(104, 6);
    expect(xs.min).toBeCloseTo(-4, 6);
  });

  it('ends a flat cap exactly at the endpoint', () => {
    const outline = buildOutline({ points: line, widthWorld: 8, cap: 'flat' });
    const xs = span(outline, 0);
    expect(xs.max).toBeCloseTo(100, 6);
    expect(xs.min).toBeCloseTo(0, 6);
  });

  it('keeps a flat cap the same width as a round one at the butt end', () => {
    const flat = buildOutline({ points: line, widthWorld: 8, cap: 'flat' });
    const ys = span(flat, 1);
    expect(ys.max - ys.min).toBeCloseTo(8, 6);
  });

  it('uses far fewer vertices for a flat cap than for a round one', () => {
    // The round cap is a multi-segment fan at each end; the flat cap adds none.
    const round = buildOutline({ points: line, widthWorld: 8, cap: 'round' });
    const flat = buildOutline({ points: line, widthWorld: 8, cap: 'flat' });
    expect(flat.length).toBeLessThan(round.length);
    // Two rim points per centreline point plus the closing repeat.
    expect(flat.length).toBe(2 * 2 * 2 + 2);
  });

  it('produces a closed polygon for either cap', () => {
    // Collected rather than asserted inside the loop (AGENTS.md §2.2 asks for a
    // message per loop assertion; one aggregated failure names every bad cap).
    const unclosed = (['round', 'flat'] satisfies readonly CapStyle[]).filter((cap) => {
      const outline = buildOutline({ points: line, widthWorld: 8, cap });
      return (
        Math.abs((outline[0] ?? Number.NaN) - (outline[outline.length - 2] ?? Number.NaN)) > 1e-9 ||
        Math.abs((outline[1] ?? Number.NaN) - (outline[outline.length - 1] ?? Number.NaN)) > 1e-9
      );
    });
    expect(unclosed, `caps that did not close: ${unclosed.join(', ')}`).toEqual([]);
  });

  it('rejects an unknown cap style rather than silently drawing round', () => {
    // Boundary data: a loaded style names the cap as an untrusted string, so the
    // guard — not a cast — is what the builder runs. Assert the guard directly, as
    // `isPenPresetId` is asserted in `styles.preset.test.ts`.
    const fromDocument: unknown = 'square';
    expect(isCapStyle(fromDocument)).toBe(false);
    expect(isCapStyle('flat')).toBe(true);
  });

  it('bulges every round cap away from the stroke, at every direction and width', () => {
    // Regression: the cap fan used to normalise its sweep toward the *positive*
    // half-turn, but the rim points are a semicircle apart and floating point
    // puts that half-turn on either side of π. When it landed a hair past π the
    // fan swept the wrong way and the cap bulged into the stroke. At large
    // widths that reads as a blob at one end instead of a rounded tip — often
    // described as the end of the stroke looking flipped or rotated.
    //
    // A cap vertex must never sit closer to the centreline than half the width.
    // Sweeping the direction in one-degree steps covers the whole unit circle,
    // and three widths cover the shallow-angle case where the rim points are
    // far enough from π for the error to surface only at a large radius.
    const inward: string[] = [];
    for (const widthWorld of [8, 40, 200]) {
      const half = widthWorld / 2;
      for (let degrees = 0; degrees < 360; degrees += 1) {
        const angle = (degrees * Math.PI) / 180;
        const endX = Math.cos(angle) * 200;
        const endY = Math.sin(angle) * 200;
        const outline = buildOutline({ points: [0, 0, endX, endY], widthWorld });
        const offenders = countInsideStroke(outline, { x: endX, y: endY }, half);
        if (offenders > 0) {
          inward.push(`${String(degrees)}° w${String(widthWorld)}: ${String(offenders)} vertices`);
        }
      }
    }
    expect(inward, `caps bulging into the stroke: ${inward.slice(0, 8).join('; ')}`).toEqual([]);
  });

  it('points the end cap along the stroke, not back over it', () => {
    // The shallow diagonal is the case the bug surfaced on: the rim points are
    // a half-turn apart, so their angle delta lands on π where its sign is a
    // coin flip. Here the flip put the whole fan behind the endpoint, which at
    // this width visibly cuts the end of the stroke off.
    const degrees = 14;
    const angle = (degrees * Math.PI) / 180;
    const endX = Math.cos(angle) * 200;
    const endY = Math.sin(angle) * 200;
    const widthWorld = 40;
    const outline = buildOutline({ points: [0, 0, endX, endY], widthWorld });

    // The farthest vertex along the direction of travel is the cap's apex; it
    // must sit half a width past the endpoint. Projecting rather than indexing
    // a fan vertex keeps the test about the behavior if the fan's segment count
    // changes.
    let apexProjection = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < outline.length; index += 2) {
      const projection =
        (outline[index] ?? 0) * Math.cos(angle) + (outline[index + 1] ?? 0) * Math.sin(angle);
      apexProjection = Math.max(apexProjection, projection);
    }
    expect(apexProjection).toBeCloseTo(200 + widthWorld / 2, 6);
  });

  it('fills a round cap as a smooth half-disc, not a flat-sided polygon', () => {
    // Regression: the fan was a fixed six segments, so its silhouette inscribed a
    // hexagon inside the true cap circle. The gap grows with the stroke, reaching
    // about 3.4% of the radius — 1 device pixel at 64 px wide on a 2× display and
    // more as the width setting rises. At that size the end reads as a blunt,
    // faceted tip rather than a round one, and the two 15° flat spots are visible
    // against a smooth look. The fan now adapts its segment count to the cap's
    // radius in device pixels, so the flat spots stay sub-pixel at every width.
    const gaps: string[] = [];
    for (const widthWorld of [8, 64, 200]) {
      const half = widthWorld / 2;
      const outline = buildOutline({ points: [0, 0, 200, 0], widthWorld });
      // Just inside the ideal radius: a correct cap fills here, a faceted one does
      // not, because its chord is radially inset by far more than this margin.
      const radius = half * 0.985;
      const endGaps = unfilledCapAngles(outline, { x: 200, y: 0 }, { x: 1, y: 0 }, radius);
      const startGaps = unfilledCapAngles(outline, { x: 0, y: 0 }, { x: -1, y: 0 }, radius);
      if (endGaps.length > 0) {
        gaps.push(`end w${String(widthWorld)}: ${endGaps.length} gaps`);
      }
      if (startGaps.length > 0) {
        gaps.push(`start w${String(widthWorld)}: ${startGaps.length} gaps`);
      }
    }
    expect(gaps, `round caps with faceted gaps: ${gaps.join('; ')}`).toEqual([]);
  });

  it('points the cap along the stroke when a quantised final chord fakes a turn', () => {
    // Regression: the last rim normal came from the last two stored points. At
    // ±1e5 world units a float32 quantum is ~0.008, so a lift that barely moves
    // leaves a final chord of one quantum in one axis and effectively none in the
    // other. That chord's perpendicular is 90° from the stroke's, and because it
    // was summed into the end vertex's mitre it rotated both rim points and the
    // whole cap by half that error — a wide stroke ended in a step, not a round
    // tip. A chord is now only used as a direction once it clears the float32
    // noise floor; otherwise the nearest leg that does is used instead.
    const base = 100_000;
    const points: number[] = [];
    for (let index = 0; index <= 10; index += 1) {
      points.push(base + index * 10, base);
    }
    // A lift one float32 quantum above the last sample: no x progress at all.
    points.push(base + 100, base + 2 ** -7);
    const widthWorld = 64;
    const half = widthWorld / 2;
    const outline = buildOutline({ points, widthWorld });

    // The cap's own rim now lies on the stroke's true normal, which was the
    // horizontal line's ±y: both rim endpoints sit at the full half-width either
    // side of the axis, not half a turn off it.
    let maxAbsY = 0;
    for (let index = 1; index < outline.length; index += 2) {
      maxAbsY = Math.max(maxAbsY, Math.abs((outline[index] ?? 0) - base));
    }
    expect(maxAbsY).toBeCloseTo(half, 0);

    // And the half-disc pointing along the stroke is filled.
    const gaps = unfilledCapAngles(outline, { x: base + 100, y: base }, { x: 1, y: 0 }, half * 0.9);
    expect(gaps, `cap gaps far from the origin: ${gaps.length}`).toEqual([]);
  });

  it('keeps a stroke straight when every chord is below the float32 quantum', () => {
    // The noise floor must not delete directions it cannot resolve: at 1e6 world
    // units with a step below the quantum, *every* chord quantises. Falling back
    // to nothing would leave every normal at one constant and flatten the stroke
    // into a straight band. The longest available leg is used instead, so the
    // outline still follows the path's drift.
    const base = 1_000_000;
    const points: number[] = [];
    for (let index = 0; index <= 200; index += 1) {
      points.push(base + Math.fround(index * 0.001), base);
    }
    const outline = buildOutline({ points, widthWorld: 8 });
    const xs = span(outline, 0);
    const ys = span(outline, 1);
    // A horizontal 0.2-unit path at width 8: about 8.2 wide and 8 tall.
    expect(ys.max - ys.min).toBeCloseTo(8, 0);
    expect(xs.max - xs.min).toBeCloseTo(8.2, 0);
  });

  it('never produces a non-finite coordinate for any cap and any finite path', () => {
    let nonEmpty = 0;
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: -500, max: 500, noNaN: true }), { minLength: 4, maxLength: 20 }),
        fc.constantFrom<CapStyle>('round', 'flat'),
        fc.double({ min: 0.5, max: 30, noNaN: true }),
        (raw, cap, widthWorld) => {
          const points = raw.length % 2 === 0 ? raw : raw.slice(0, -1);
          const outline = buildOutline({ points, widthWorld, cap });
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
