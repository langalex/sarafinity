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
