import { describe, expect, it } from 'vite-plus/test';
import { layerId, objectId, type PenStroke } from '../types.ts';
import { buildPenStroke, type RawSample } from './stroke.ts';

function sample(xWorld: number, yWorld: number, pressure?: number): RawSample {
  return pressure === undefined ? { xWorld, yWorld } : { xWorld, yWorld, pressure };
}

/** Fixed identity and style shared by every test in this file. */
const options = {
  id: objectId('stroke-1'),
  layerId: layerId('base'),
  z: 0,
  styleId: 1,
  widthWorld: 4,
  seed: 7,
};

describe('buildPenStroke', () => {
  it('produces a pen object with parallel x/y arrays of equal length', () => {
    const stroke = buildPenStroke(options, [sample(0, 0), sample(10, 0), sample(20, 10)]);
    expect(stroke.kind).toBe('pen');
    expect(stroke.geometry.xs.length).toBe(stroke.geometry.ys.length);
    expect(stroke.geometry.xs.length).toBeGreaterThan(0);
  });

  it('keeps the identity and style the caller supplied', () => {
    const stroke = buildPenStroke(options, [sample(0, 0), sample(10, 0)]);
    expect(stroke.id).toBe('stroke-1');
    expect(stroke.layerId).toBe('base');
    expect(stroke.styleId).toBe(1);
    expect(stroke.seed).toBe(7);
  });

  it('covers the centreline plus the stroke width in its bbox', () => {
    const stroke = buildPenStroke(options, [sample(0, 0), sample(100, 0)]);
    expect(stroke.bbox.minXWorld).toBeLessThanOrEqual(0);
    expect(stroke.bbox.maxXWorld).toBeGreaterThanOrEqual(100);
    // Half the 4-unit width on each side of a horizontal line.
    expect(stroke.bbox.minYWorld).toBeCloseTo(-2, 6);
    expect(stroke.bbox.maxYWorld).toBeCloseTo(2, 6);
  });

  it('keeps the pressure channel when samples carry pressure', () => {
    const stroke = buildPenStroke(options, [
      sample(0, 0, 0.2),
      sample(10, 0, 0.8),
      sample(20, 0, 1),
    ]);
    expect(stroke.geometry.pressure).not.toBeNull();
    expect(stroke.geometry.pressure?.length).toBe(stroke.geometry.xs.length);
  });

  it('leaves pressure null when no sample carries it, so a mouse stroke stays flat', () => {
    const stroke = buildPenStroke(options, [sample(0, 0), sample(10, 0)]);
    expect(stroke.geometry.pressure).toBeNull();
  });

  it('rejects fewer than two samples rather than storing an undrawable stroke', () => {
    expect(() => buildPenStroke(options, [])).toThrow(RangeError);
    expect(() => buildPenStroke(options, [sample(1, 1)])).toThrow(RangeError);
  });

  it('rejects a non-finite sample instead of poisoning the bbox and the index', () => {
    expect(() => buildPenStroke(options, [sample(0, 0), sample(Number.NaN, 0)])).toThrow(
      RangeError,
    );
  });

  it('thins coincident samples instead of turning a held stylus into thousands of vertices', () => {
    const samples: RawSample[] = [];
    for (let index = 0; index < 1000; index += 1) {
      samples.push(sample(5, 5));
    }
    samples.push(sample(50, 50));
    const stroke = buildPenStroke(options, samples);
    // 1001 samples collapse to a two-point line, so the vertex count is set by
    // travel distance (~64 units), the 1-unit resample step, and the smoothing
    // subdivision factor — not by the input count. The neighbouring bound pins
    // that: 1000 coincident samples must not yield 1000 vertices.
    expect(stroke.geometry.xs.length).toBeGreaterThanOrEqual(2);
    expect(stroke.geometry.xs.length).toBeLessThan(400);
  });

  it('rounds a sharp corner so the committed path is not an exact right angle', () => {
    // A corner that survives to the committed geometry proves the spline ran.
    // Note *where* the rounding appears: after the 1-unit resample the corner is
    // one vertex among collinear neighbours, so the spline bows the approach
    // rather than cutting a chamfer through the vertex. Sampling coarse samples
    // straight through `catmullRomCentripetal` is what the smoothing tests cover;
    // this test pins that the stroke builder actually invokes it.
    const stroke = buildPenStroke(options, [sample(0, 0), sample(50, 0), sample(50, 50)]);
    const bowsAboveTheAxis = Array.from(stroke.geometry.ys).some(
      (y, index) => (stroke.geometry.xs[index] ?? 0) < 48 && Math.abs(y) > 0.05,
    );
    expect(bowsAboveTheAxis).toBe(true);
  });

  it('is deterministic: identical samples produce identical geometry', () => {
    const samples = [sample(0, 0, 0.5), sample(10, 3, 0.6), sample(25, 9, 0.4)];
    const first: PenStroke = buildPenStroke(options, samples);
    const second: PenStroke = buildPenStroke(options, samples);
    expect(Array.from(first.geometry.xs)).toEqual(Array.from(second.geometry.xs));
    expect(Array.from(first.geometry.ys)).toEqual(Array.from(second.geometry.ys));
  });

  it('spans a hairline: a straight two-point stroke has a non-zero bbox', () => {
    const stroke = buildPenStroke({ ...options, widthWorld: 0.5 }, [sample(0, 0), sample(100, 0)]);
    expect(stroke.bbox.maxYWorld - stroke.bbox.minYWorld).toBeGreaterThan(0);
  });
});

/** Screen-space wave: 120 CSS px long, 24 CSS px amplitude, one sample per 2 px. */
function screenWave(zoom: number): RawSample[] {
  const samples: RawSample[] = [];
  for (let px = 0; px <= 120; px += 2) {
    const yPx = 24 * Math.sin((px / 120) * Math.PI * 2);
    samples.push(sample(px / zoom, yPx / zoom));
  }
  return samples;
}

/** Longest centreline step, in CSS pixels at `zoom`. */
function longestStepPx(stroke: PenStroke, zoom: number): number {
  const { xs, ys } = stroke.geometry;
  let longest = 0;
  for (let index = 1; index < xs.length; index += 1) {
    const stepWorld = Math.hypot(
      (xs[index] ?? 0) - (xs[index - 1] ?? 0),
      (ys[index] ?? 0) - (ys[index - 1] ?? 0),
    );
    longest = Math.max(longest, stepWorld * zoom);
  }
  return longest;
}

describe('buildPenStroke resolution', () => {
  it('stores a zoomed-in stroke at screen resolution, not at one world unit per vertex', () => {
    const zoom = 16;
    const stroke = buildPenStroke(
      { ...options, widthWorld: 3 / zoom, worldPerPx: 1 / zoom },
      screenWave(zoom),
    );
    // One vertex per CSS pixel of the path as drawn. A fixed 1-world-unit step
    // puts vertices 16 px apart at this zoom, which outlines as straight segments.
    expect(longestStepPx(stroke, zoom)).toBeLessThanOrEqual(1.5);
  });

  it('gives the same screen-space path the same detail at any zoom', () => {
    const atOne = buildPenStroke(options, screenWave(1));
    const atSixteen = buildPenStroke(
      { ...options, widthWorld: 3 / 16, worldPerPx: 1 / 16 },
      screenWave(16),
    );
    // The user drew the same 120 px wave in both cases; only the zoom differs.
    // Vertex counts within a quarter is the same shape stored at the same
    // screen resolution, not a different amount of detail.
    const ratio = atSixteen.geometry.xs.length / atOne.geometry.xs.length;
    expect(ratio).toBeGreaterThan(0.75);
    expect(ratio).toBeLessThan(1.25);
  });

  it('defaults to one world unit per vertex when no screen context is supplied', () => {
    const stroke = buildPenStroke(options, [sample(0, 0), sample(100, 0)]);
    expect(longestStepPx(stroke, 1)).toBeCloseTo(1, 6);
  });

  it('rejects an unusable world-per-pixel value rather than emitting degenerate geometry', () => {
    const samples = [sample(0, 0), sample(10, 0)];
    expect(() => buildPenStroke({ ...options, worldPerPx: 0 }, samples)).toThrow(RangeError);
    expect(() => buildPenStroke({ ...options, worldPerPx: -1 }, samples)).toThrow(RangeError);
    expect(() => buildPenStroke({ ...options, worldPerPx: Number.NaN }, samples)).toThrow(
      RangeError,
    );
  });

  it('keeps input samples that are closer than a quarter world unit, so a zoomed-in curve keeps its bends', () => {
    // The same 40 px arc sampled every 2 screen px at 16×: consecutive samples sit
    // 0.125 world units apart. A thinning threshold fixed in world units drops
    // every other one *before* smoothing, which flattens a tight curve the user
    // drew deliberately.
    const zoom = 16;
    const samples: RawSample[] = [];
    for (let px = 0; px <= 40; px += 2) {
      samples.push(sample(px / zoom, (8 * Math.sin((px / 40) * Math.PI)) / zoom));
    }
    const stroke = buildPenStroke(
      { ...options, worldPerPx: 1 / zoom, widthWorld: 3 / zoom },
      samples,
    );
    // Every second input sample survived: 21 in, at least 10 vertices out.
    const stepPx = longestStepPx(stroke, zoom);
    expect(stepPx).toBeLessThanOrEqual(1.5);
  });
});
