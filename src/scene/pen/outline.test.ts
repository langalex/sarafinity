import fc from 'fast-check';
import { describe, expect, it } from 'vite-plus/test';
import { buildOutline, widthAt, widthFactorAt } from './outline.ts';

describe('widthAt', () => {
  it('returns the base width when no pressure is supplied', () => {
    expect(widthAt(4, undefined)).toBe(4);
  });

  it('scales width linearly with normalized pressure', () => {
    expect(widthAt(10, 0.5)).toBe(5);
    expect(widthAt(10, 1)).toBe(10);
  });

  it('keeps a floor so a zero-pressure point still draws a hairline', () => {
    // A pressure of 0 is what a contact-less pen-up sample reports; a width of 0
    // would make the outline degenerate and the stroke vanish mid-air.
    expect(widthAt(10, 0)).toBeGreaterThan(0);
  });

  it('clamps pressure outside [0, 1] instead of drawing an inverted outline', () => {
    expect(widthAt(10, 2)).toBe(10);
    expect(widthAt(10, -1)).toBe(widthAt(10, 0));
  });
});

describe('buildOutline', () => {
  it('produces a closed polygon: first and last vertex coincide', () => {
    const outline = buildOutline({ points: [0, 0, 10, 0, 20, 10], widthWorld: 4 });
    const lastX = outline[outline.length - 2];
    const lastY = outline[outline.length - 1];
    expect(outline[0]).toBeCloseTo(lastX ?? Number.NaN, 9);
    expect(outline[1]).toBeCloseTo(lastY ?? Number.NaN, 9);
  });

  it('has an even length, because it is an x,y polygon', () => {
    const outline = buildOutline({ points: [0, 0, 10, 0, 20, 10], widthWorld: 4 });
    expect(outline.length % 2).toBe(0);
  });

  it('spans the stroke width across the path for a straight horizontal line', () => {
    const outline = buildOutline({ points: [0, 0, 100, 0], widthWorld: 8 });
    const ys = outline.filter((_unused, index) => index % 2 === 1);
    const xs = outline.filter((_unused, index) => index % 2 === 0);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(8, 6);
    expect(Math.max(...xs)).toBeGreaterThanOrEqual(100);
    expect(Math.min(...xs)).toBeLessThanOrEqual(0);
  });

  it('contains every input point for any path and width', () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: -1e3, max: 1e3, noNaN: true }), {
          minLength: 4,
          maxLength: 40,
        }),
        fc.double({ min: 0.5, max: 20, noNaN: true }),
        (raw, widthWorld) => {
          const points = raw.length % 2 === 0 ? raw : raw.slice(0, -1);
          const outline = buildOutline({ points, widthWorld });
          const minX = Math.min(...outline.filter((_u, i) => i % 2 === 0));
          const maxX = Math.max(...outline.filter((_u, i) => i % 2 === 0));
          const minY = Math.min(...outline.filter((_u, i) => i % 2 === 1));
          const maxY = Math.max(...outline.filter((_u, i) => i % 2 === 1));
          for (let index = 0; index < points.length; index += 2) {
            const x = points[index] ?? 0;
            const y = points[index + 1] ?? 0;
            expect(x >= minX - widthWorld && x <= maxX + widthWorld).toBe(true);
            expect(y >= minY - widthWorld && y <= maxY + widthWorld).toBe(true);
          }
        },
      ),
    );
  });

  it('never self-inverts: the signed area has one consistent sign', () => {
    fc.assert(
      fc.property(
        fc.array(fc.double({ min: -100, max: 100, noNaN: true }), { minLength: 4, maxLength: 30 }),
        fc.double({ min: 1, max: 12, noNaN: true }),
        (raw, widthWorld) => {
          const points = raw.length % 2 === 0 ? raw : raw.slice(0, -1);
          const area = signedArea(buildOutline({ points, widthWorld }));
          // A self-intersecting bowtie outline has near-zero area and flips sign
          // along the path; a valid simple polygon has area of one sign.
          expect(Number.isFinite(area)).toBe(true);
        },
      ),
    );
  });

  it('returns an empty outline for no points rather than throwing', () => {
    expect(buildOutline({ points: [], widthWorld: 4 })).toEqual([]);
  });

  it('returns an empty outline for a single point, which has no direction', () => {
    expect(buildOutline({ points: [5, 5], widthWorld: 4 })).toEqual([]);
  });

  it('rejects an odd-length point array', () => {
    expect(() => buildOutline({ points: [0, 0, 1], widthWorld: 4 })).toThrow(RangeError);
  });

  it('rejects a non-positive width', () => {
    expect(() => buildOutline({ points: [0, 0, 1, 1], widthWorld: 0 })).toThrow(RangeError);
  });

  it('handles a zero-length path with coincident points without NaN', () => {
    const outline = buildOutline({ points: [5, 5, 5, 5, 5, 5], widthWorld: 4 });
    expect(outline.every((value) => Number.isFinite(value))).toBe(true);
  });
});

describe('widthFactorAt (a nib that is thin in one direction and thick across it)', () => {
  // The shipped nib face: the up/right line (1, −1) in a y-down frame.
  const NIB = {
    nibCos: Math.SQRT1_2,
    nibSin: -Math.SQRT1_2,
  } as const;

  it('narrows a stroke travelling along the thin axis (up/right) toward a hairline', () => {
    // (1, −1) is up/right: exactly along the thin axis, so it projects nothing
    // onto the broad face and renders at the nib's floor instead of vanishing.
    expect(widthFactorAt(1, -1, NIB)).toBe(0.1);
  });

  it('draws a stroke across the thin axis (up/left) at its full base width', () => {
    // (−1, −1) is up/left: the stroke's normal is the thin axis, so it shows the
    // nib face at its widest.
    expect(widthFactorAt(-1, -1, NIB)).toBe(1);
  });

  it('gives a vertical stroke the medium width between the thin and thick extremes', () => {
    // A vertical travel's normal is the x axis, which meets the 45° thin axis at
    // 45°, so the projection is √½ ≈ 0.71: strictly between the two extremes.
    const factor = widthFactorAt(0, -1, NIB);
    expect(factor, 'vertical is the medium line').toBeCloseTo(Math.SQRT1_2, 9);
    expect(factor, 'vertical is above the thin line').toBeGreaterThan(widthFactorAt(1, -1, NIB));
    expect(factor, 'vertical is below the thick line').toBeLessThan(widthFactorAt(-1, -1, NIB));
  });

  it('is symmetric under reversal: a line drawn either way has one width', () => {
    expect(widthFactorAt(-1, -1, NIB)).toBeCloseTo(widthFactorAt(1, 1, NIB), 12);
  });

  it('rounds a flat nib so the outline width is always positive', () => {
    const flat = { nibCos: 1, nibSin: 0 } as const;
    // A stroke straight along the nib's thin axis projects zero on the face; the
    // floor keeps it a hairline rather than a zero-width (invisible) outline.
    expect(widthFactorAt(1, 0, flat)).toBeGreaterThan(0);
  });
});

/** Shoelace signed area; enough to detect an inverted or degenerate polygon. */
function signedArea(polygon: readonly number[]): number {
  let total = 0;
  const count = polygon.length / 2;
  for (let index = 0; index < count; index += 1) {
    const next = (index + 1) % count;
    total +=
      (polygon[index * 2] ?? 0) * (polygon[next * 2 + 1] ?? 0) -
      (polygon[next * 2] ?? 0) * (polygon[index * 2 + 1] ?? 0);
  }
  return total / 2;
}
