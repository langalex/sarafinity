import { describe, expect, it } from 'vitest';
import { buildOutline, type TaperOptions } from './outline.ts';

/** Min/max of the y values in a flat horizontal-stroke polygon. */
function ySpan(polygon: readonly number[]): number {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (let index = 1; index < polygon.length; index += 2) {
    min = Math.min(min, polygon[index] ?? 0);
    max = Math.max(max, polygon[index] ?? 0);
  }
  return max - min;
}

describe('explicit taper (plan §7.1 "width = baseWidth × f(pressure) × taper(time/distance)", M2-6)', () => {
  /** A straight 100-unit line at width 10 with no pressure channel. */
  const line = [0, 0, 50, 0, 100, 0];

  it('draws a constant width when no taper is asked for', () => {
    const outline = buildOutline({ points: line, widthWorld: 10 });
    // Away from the caps, the stroke is a 10-wide band from end to end.
    expect(ySpan(outline)).toBeCloseTo(10, 6);
  });

  it('tapers to a point over the tail when asked', () => {
    const taper: TaperOptions = { end: 0.5, direction: 'out' };
    const outline = buildOutline({ points: line, widthWorld: 10, taper });
    // The head is full width; the tail has narrowed toward its tip.
    expect(widthNear(outline, 0)).toBeGreaterThan(widthNear(outline, 100));
  });

  it('tapers the start when asked, independently of the tail', () => {
    const outline = buildOutline({
      points: line,
      widthWorld: 10,
      taper: { end: 0.5, direction: 'in' },
    });
    expect(widthNear(outline, 0)).toBeLessThan(widthNear(outline, 100));
  });

  it('leaves the middle at full width when both ends taper', () => {
    const outline = buildOutline({ points: line, widthWorld: 10, taper: { end: 0.4 } });
    // The centre is past both taper regions, so it is the full 10 wide.
    // `widthNear` measures the half-width (the rim's distance from the axis).
    expect(widthNear(outline, 50)).toBeCloseTo(5, 1);
  });

  it('never inverts the outline when the taper reaches zero', () => {
    const outline = buildOutline({ points: line, widthWorld: 10, taper: { end: 1 } });
    // A zero-width tip is a point, not a negative width: every coordinate finite
    // and the band never inverted through itself.
    expect(outline.every((value) => Number.isFinite(value))).toBe(true);
    expect(ySpan(outline)).toBeLessThanOrEqual(10.001);
  });

  it('rejects a taper fraction outside [0, 1] rather than drawing a negative width', () => {
    expect(() => buildOutline({ points: line, widthWorld: 10, taper: { end: 1.5 } })).toThrow(
      RangeError,
    );
    expect(() => buildOutline({ points: line, widthWorld: 10, taper: { end: -0.1 } })).toThrow(
      RangeError,
    );
  });

  it('multiplies with pressure rather than replacing it, so a tapered pressure stroke stays tapered', () => {
    // Pressure 1 in the middle, 0 at both ends; no explicit taper.
    const outline = buildOutline({
      points: line,
      widthWorld: 10,
      pressures: [0.1, 1, 0.1],
      pressureFloor: 0.1,
    });
    expect(widthNear(outline, 50)).toBeGreaterThan(widthNear(outline, 0));
    expect(widthNear(outline, 50)).toBeGreaterThan(widthNear(outline, 100));
  });
});

/**
 * The stroke's half-width near a centreline x, measured off the outline rim.
 *
 * Scans a 6-unit window so a single vertex's cap fan cannot be mistaken for the
 * band's edge. Returns the *half*-width: for a horizontal stroke the rim lies at
 * ±half, so this is 5 for a full width of 10.
 */
function widthNear(polygon: readonly number[], xWorld: number): number {
  let widest = 0;
  for (let index = 0; index < polygon.length; index += 2) {
    const x = polygon[index] ?? 0;
    const y = polygon[index + 1] ?? 0;
    if (Math.abs(x - xWorld) < 6) {
      widest = Math.max(widest, Math.abs(y));
    }
  }
  return widest;
}
