import { describe, expect, it } from 'vite-plus/test';
import { resampleUniform } from './resample.ts';
import { catmullRomCentripetal } from './spline.ts';

describe('catmullRomCentripetal', () => {
  it('passes through every input point, so the drawn line touches the samples', () => {
    const points = [0, 0, 10, 5, 20, 0, 30, 5];
    const smoothed = catmullRomCentripetal(points, 4);
    // Each control point must appear in the output: interpolation, not approximation.
    for (let source = 0; source < points.length; source += 2) {
      const x = points[source] ?? Number.NaN;
      const y = points[source + 1] ?? Number.NaN;
      // Endpoints are exact (copied, not evaluated); interior points are reached
      // by a Barry–Goldman evaluation and so carry rounding, not error.
      const tolerance = source === 0 || source === points.length - 2 ? 0 : 1e-9;
      const found = smoothed.some(
        (value, index) =>
          index % 2 === 0 &&
          Math.abs(value - x) <= tolerance &&
          Math.abs((smoothed[index + 1] ?? Number.NaN) - y) <= tolerance,
      );
      expect(found, `control point ${String(source / 2)} is missing from the smoothed path`).toBe(
        true,
      );
    }
  });

  it('returns the input unchanged when there are fewer than two points', () => {
    expect(catmullRomCentripetal([3, 4], 4)).toEqual([3, 4]);
    expect(catmullRomCentripetal([], 4)).toEqual([]);
  });

  it('is deterministic: the same input yields bit-identical output', () => {
    const points = [0, 0, 5, 9, 11, 2, 18, 7];
    expect(catmullRomCentripetal(points, 6)).toEqual(catmullRomCentripetal(points, 6));
  });

  it('overshoots a sharp corner by a sub-pixel margin, not a visible hook', () => {
    // Centripetal parameterisation does not guarantee convex-hull containment —
    // it guarantees no cusps and no self-intersection between control points.
    // The property that matters visually is that the excursion stays far below
    // one device pixel at normal zoom, which is what this pins.
    const points = [0, 0, 10, 0, 10, 10];
    const smoothed = catmullRomCentripetal(points, 4);
    const maxX = Math.max(...smoothed.filter((_unused, index) => index % 2 === 0));
    expect(maxX - 10).toBeGreaterThanOrEqual(0);
    expect(maxX - 10).toBeLessThan(0.01);
  });
});

describe('resampleUniform', () => {
  it('keeps the first and last point exactly', () => {
    const resampled = resampleUniform({ points: [0, 0, 100, 0], stepWorld: 10 });
    expect(resampled.slice(0, 2)).toEqual([0, 0]);
    expect(resampled.slice(-2)).toEqual([100, 0]);
  });

  it('keeps first and last pressure values in the interleaved form', () => {
    const resampled = resampleUniform({
      points: [0, 0, 100, 0],
      pressures: [0.25, 0.75],
      stepWorld: 10,
    });
    expect(resampled.slice(0, 3)).toEqual([0, 0, 0.25]);
    expect(resampled.slice(-3)).toEqual([100, 0, 0.75]);
  });

  it('spaces interior points close to the requested step', () => {
    const resampled = resampleUniform({ points: [0, 0, 100, 0], stepWorld: 10 });
    // 100 units at a 10-unit step is 10 segments, so 11 points and 20 numbers.
    expect(resampled.length).toBe(22);
    const xs = resampled.filter((_unused, index) => index % 2 === 0);
    for (let index = 1; index < xs.length; index += 1) {
      const step = (xs[index] ?? 0) - (xs[index - 1] ?? 0);
      expect(step).toBeCloseTo(10, 6);
    }
  });

  it('interpolates pressure without changing the point count contract', () => {
    const resampled = resampleUniform({ points: [0, 0, 100, 0], pressures: [0, 1], stepWorld: 10 });
    // The same 11 points as the position-only case, now as [x, y, pressure].
    expect(resampled.length).toBe(33);
    const pressures = resampled.filter((_unused, index) => index % 3 === 2);
    expect(pressures[0]).toBeCloseTo(0, 6);
    expect(pressures.at(-1)).toBeCloseTo(1, 6);
    expect(pressures.length).toBe(resampled.length / 3);
  });

  it('does not duplicate the endpoint when a step lands exactly on it', () => {
    // A short stroke is the common case (a tick mark), and an exact landing is
    // the case the endpoint branch exists for. A duplicate vertex here would be
    // a zero-length segment in the outline walk.
    const resampled = resampleUniform({ points: [0, 0, 10, 0], stepWorld: 10 });
    expect(resampled).toEqual([0, 0, 10, 0]);
  });

  it('returns a single point unchanged rather than dividing by zero', () => {
    expect(resampleUniform({ points: [5, 6], stepWorld: 10 })).toEqual([5, 6]);
  });

  it('rejects a non-positive step', () => {
    expect(() => resampleUniform({ points: [0, 0, 10, 0], stepWorld: 0 })).toThrow(RangeError);
    expect(() => resampleUniform({ points: [0, 0, 10, 0], stepWorld: Number.NaN })).toThrow(
      RangeError,
    );
  });

  it('rejects a point array of odd length, which cannot be x,y pairs', () => {
    expect(() => resampleUniform({ points: [0, 0, 10], stepWorld: 10 })).toThrow(RangeError);
  });
});
