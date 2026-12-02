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
    // The round cap is a six-segment fan at each end; the flat cap adds none.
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
