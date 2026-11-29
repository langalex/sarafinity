import { describe, expect, it } from 'vite-plus/test';
import { generateSyntheticDocument } from './synthetic-document.ts';

describe('generateSyntheticDocument', () => {
  it('produces the requested number of strokes', () => {
    const doc = generateSyntheticDocument({ strokeCount: 250, seed: 1 });
    expect(doc.strokes).toHaveLength(250);
  });

  it('is deterministic for a given seed (plan §4.2 determinstic rendering)', () => {
    const a = generateSyntheticDocument({ strokeCount: 50, seed: 99 });
    const b = generateSyntheticDocument({ strokeCount: 50, seed: 99 });
    expect(a.strokes[10]).toEqual(b.strokes[10]);
    expect(a.bounds).toEqual(b.bounds);
  });

  it('differs between seeds', () => {
    const a = generateSyntheticDocument({ strokeCount: 50, seed: 1 });
    const b = generateSyntheticDocument({ strokeCount: 50, seed: 2 });
    expect(a.strokes[10]).not.toEqual(b.strokes[10]);
  });

  it('spreads strokes over the requested area rather than one tile', () => {
    // The M0-2 raster spike confined every stroke to a single 512 tile, which is
    // why its number measured one worst-case tile instead of a realistic one.
    // This generator must spread geometry, and the test pins that down.
    const doc = generateSyntheticDocument({ strokeCount: 400, seed: 5, areaWorld: 20_000 });
    expect(doc.bounds.maxXWorld - doc.bounds.minXWorld).toBeGreaterThan(10_000);
    expect(doc.bounds.maxYWorld - doc.bounds.minYWorld).toBeGreaterThan(10_000);
  });

  it('reports bounds that contain every stroke bbox', () => {
    const doc = generateSyntheticDocument({ strokeCount: 120, seed: 7 });
    for (const stroke of doc.strokes) {
      expect(stroke.bbox.minXWorld).toBeGreaterThanOrEqual(doc.bounds.minXWorld);
      expect(stroke.bbox.minYWorld).toBeGreaterThanOrEqual(doc.bounds.minYWorld);
      expect(stroke.bbox.maxXWorld).toBeLessThanOrEqual(doc.bounds.maxXWorld);
      expect(stroke.bbox.maxYWorld).toBeLessThanOrEqual(doc.bounds.maxYWorld);
    }
  });

  it('gives every stroke a distinct id', () => {
    const doc = generateSyntheticDocument({ strokeCount: 200, seed: 3 });
    expect(new Set(doc.strokes.map((s) => s.id)).size).toBe(200);
  });

  it('produces non-empty geometry per stroke', () => {
    const doc = generateSyntheticDocument({ strokeCount: 20, seed: 4, pointsPerStroke: 12 });
    for (const stroke of doc.strokes) {
      expect(stroke.xs.length).toBe(12);
      expect(stroke.ys.length).toBe(12);
      expect(stroke.widthsWorld.length).toBe(12);
    }
  });

  it('keeps widths positive so a rasterizer never fills a degenerate path', () => {
    const doc = generateSyntheticDocument({ strokeCount: 100, seed: 8 });
    for (const stroke of doc.strokes) {
      for (const width of stroke.widthsWorld) {
        expect(width).toBeGreaterThan(0);
      }
    }
  });

  it('generates an empty document with empty bounds, not inverted ones', () => {
    const doc = generateSyntheticDocument({ strokeCount: 0, seed: 1 });
    expect(doc.strokes).toHaveLength(0);
    expect(doc.bounds.minXWorld).toBe(0);
    expect(doc.bounds.maxXWorld).toBe(0);
  });

  it('rejects a negative stroke count', () => {
    expect(() => generateSyntheticDocument({ strokeCount: -1, seed: 1 })).toThrow(/strokeCount/);
  });

  it('rejects a non-positive area', () => {
    expect(() => generateSyntheticDocument({ strokeCount: 1, seed: 1, areaWorld: 0 })).toThrow(
      /areaWorld/,
    );
  });

  it('rejects fewer than two points per stroke', () => {
    expect(() =>
      generateSyntheticDocument({ strokeCount: 1, seed: 1, pointsPerStroke: 1 }),
    ).toThrow(/pointsPerStroke/);
  });

  it('takes the same time order of magnitude for 10k strokes as a bench needs', () => {
    const started = performance.now();
    const doc = generateSyntheticDocument({ strokeCount: 10_000, seed: 11, pointsPerStroke: 16 });
    const elapsed = performance.now() - started;
    expect(doc.strokes).toHaveLength(10_000);
    // Bench fixture, not a runtime budget: must stay well under a second so the
    // bench page is usable. Generous bound to avoid CI flakiness.
    expect(elapsed).toBeLessThan(3000);
  });
});
