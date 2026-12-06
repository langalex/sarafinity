import { describe, expect, it } from 'vite-plus/test';
import { buildOutline } from './outline.ts';

/**
 * The nib's width must follow the stroke's *drawing* direction, not the
 * direction of each one-pixel resampled chord.
 *
 * The centreline is resampled to about one vertex per device pixel, and a human
 * (or a synthetic pointer) leaves a sub-pixel wobble on every chord. Measuring
 * the width per chord lets that wobble point straight along the nib's thin axis
 * for one vertex and across it for the next, which paints a thick line with
 * hairline notches — the "janky" calligraphic stroke. These tests pin the
 * smoothed law: over a short window of the curve, not a single chord.
 */

const NIB = { nibCos: Math.SQRT1_2, nibSin: -Math.SQRT1_2 };

/**
 * A straight up/right stroke (the nib's thin axis) with a small perpendicular
 * wobble, one vertex per world unit, as the resampler would emit it.
 *
 * @param wobble - Peak perpendicular offset in world units.
 * @returns Flat `[x0, y0, …]`.
 */
function wobblyThinStroke(wobble: number): number[] {
  const points: number[] = [];
  for (let index = 0; index < 60; index += 1) {
    // Up/right is (+1, −1); the wobble is added on the perpendicular, which is
    // the direction the width law measures along.
    const offset = Math.sin(index / 3) * wobble;
    points.push(index + offset * Math.SQRT1_2, -index + offset * Math.SQRT1_2);
  }
  return points;
}

/**
 * The stroke's half-width on each side at every centreline vertex.
 *
 * The outline is `centre ± n·w/2`, so each vertex's half-width is how far the rim
 * reaches from the centreline along the vertex's normal. Measured **per side**
 * and only along the normal: a round cap’s fan bulges sideways behind the last
 * vertices and a nearest-point measure would read that bulge as width.
 *
 * The polygon is laid out as `left` (one vertex per centreline point), the end
 * cap's fan, `right` reversed (one vertex per point), the start cap's fan, and a
 * repeated first vertex. The fan size is derived from the total length rather
 * than hardcoded, so this reader stays correct if the cap segment count changes.
 *
 * @param points - The flat centreline.
 * @returns One `{ left, right }` pair per vertex, in world units.
 */
function halfWidthsAlong(points: readonly number[]): { left: number; right: number }[] {
  const outline = buildOutline({ points, widthWorld: 40, nib: NIB });
  const count = points.length / 2;
  // Two rims (count each) plus two caps (fan each) plus the closing duplicate.
  const fan = (outline.length / 2 - 2 * count - 1) / 2;
  const at = (index: number): { x: number; y: number } => ({
    x: outline[index * 2] ?? 0,
    y: outline[index * 2 + 1] ?? 0,
  });
  const sides: { left: number; right: number }[] = [];
  for (let index = 0; index < count; index += 1) {
    const px = points[index * 2] ?? 0;
    const py = points[index * 2 + 1] ?? 0;
    const previous = Math.max(index - 1, 0);
    const next = Math.min(index + 1, count - 1);
    const dx = (points[next * 2] ?? 0) - (points[previous * 2] ?? 0);
    const dy = (points[next * 2 + 1] ?? 0) - (points[previous * 2 + 1] ?? 0);
    const length = Math.hypot(dx, dy) || 1;
    const nx = -dy / length;
    const ny = dx / length;
    // The right rim is stored reversed, so its vertex `index` sits count-1-index
    // places into its block.
    const left = at(index);
    const right = at(count + fan + (count - 1 - index));
    sides.push({
      left: Math.abs((left.x - px) * nx + (left.y - py) * ny),
      right: Math.abs((right.x - px) * nx + (right.y - py) * ny),
    });
  }
  return sides;
}

/** The full width at each vertex: both half-widths added. */
function widthsAlong(points: readonly number[]): number[] {
  return halfWidthsAlong(points).map((side) => side.left + side.right);
}

describe('a nib stroke keeps its width across a sub-pixel wobble', () => {
  it('does not notch to the hairline on a straight line with a one-pixel wobble', () => {
    // A lone chord can point straight along the thin axis. The finished stroke
    // must not: the total width at every body vertex stays uniform, instead of
    // dropping to a hairline for one vertex and springing back three times wider.
    // A per-chord law produces 4.0 to 9.1 here, a 2.3× ripple that reads as a
    // jittery line; the windowed law is flat. The body is measured, not the last
    // vertices, where the round cap's fan legitimately pulls a rim vertex inward.
    const widths = widthsAlong(wobblyThinStroke(1)).slice(2, -3);
    const thinnest = Math.min(...widths);
    const widest = Math.max(...widths);
    expect(widest - thinnest, `widths ${widths.map((w) => w.toFixed(1)).join(',')}`).toBeLessThan(
      Math.max(0.5, widest * 0.1),
    );
  });

  it('stays at the nib’s thin width on a wobbly thin line', () => {
    // One pixel of wobble on a 40-unit stroke drawn along the thin axis is a ~1.4°
    // heading change, and the nib's response to an angle change is steep: a
    // per-chord law swings the factor up to 0.23 here (9.1 units), the windowed
    // one keeps the stroke at the floor (4.0 units).
    const widths = widthsAlong(wobblyThinStroke(1)).slice(2, -2);
    const widest = Math.max(...widths);
    expect(widest, `widest ${widest.toFixed(1)} of ${String(40)}`).toBeLessThan(40 * 0.125);
  });

  it('varies smoothly from thick to thin on a quarter-turn, rather than snapping', () => {
    // A curved stroke sweeping from up/left (thick) to up/right (thin): the width
    // must change over many vertices. A per-chord law changes on the first vertex.
    const points: number[] = [];
    const radius = 40;
    for (let index = 0; index <= 60; index += 1) {
      const angle = (Math.PI / 2) * (index / 60) + Math.PI / 4;
      points.push(radius * Math.cos(angle), -radius * Math.sin(angle));
    }
    const widths = widthsAlong(points);
    const steps: number[] = [];
    for (let index = 1; index < widths.length; index += 1) {
      steps.push(Math.abs((widths[index] ?? 0) - (widths[index - 1] ?? 0)));
    }
    const largestStep = Math.max(...steps);
    // Over 60 vertices the width travels roughly 32 world units; a smooth sweep
    // moves about half a unit per vertex, a snapping one jumps most of the range.
    expect(largestStep, `largest step ${largestStep.toFixed(1)}`).toBeLessThan(4);
  });
});
