import { describe, expect, it } from 'vite-plus/test';
import type { WorldRect } from '../../shared/geometry.ts';
import { layerId, objectId, type PenStroke } from '../types.ts';
import { SpatialIndex } from './spatial-index.ts';

/** Plan §6.3: 100k objects, viewport query under 0.3 ms. */
const OBJECT_COUNT = 100_000;
/** Median of this many timed queries; one query is noise on a shared runner. */
const QUERY_SAMPLES = 41;

function tinyStroke(index: number, xWorld: number, yWorld: number): PenStroke {
  return {
    kind: 'pen',
    id: objectId(`o${String(index)}`),
    layerId: layerId('base'),
    z: index,
    bbox: {
      minXWorld: xWorld,
      minYWorld: yWorld,
      maxXWorld: xWorld + 4,
      maxYWorld: yWorld + 4,
    },
    styleId: 1,
    seed: index,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([xWorld]),
      ys: new Float32Array([yWorld]),
      pressure: null,
    },
  };
}

/**
 * A document-shaped distribution: 100k objects over 20k×20k world units, so a
 * 900×700 viewport at zoom 1 sees roughly 150 of them. Uniform random scatter
 * would be easier to build and would mis-measure — real ink clusters.
 */
function buildObjects(): PenStroke[] {
  const objects: PenStroke[] = [];
  for (let i = 0; i < OBJECT_COUNT; i += 1) {
    objects.push(tinyStroke(i, (i % 500) * 40, Math.floor(i / 500) * 100));
  }
  return objects;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted[middle] ?? Number.NaN;
}

describe('SpatialIndex performance', () => {
  const objects = buildObjects();
  const index = new SpatialIndex();
  index.load(objects);

  it('indexes every object', () => {
    expect(index.size()).toBe(OBJECT_COUNT);
  });

  it('answers a viewport query within the plan §6.3 budget', () => {
    // A 900×700 viewport at zoom 1 centred in the document.
    const viewport: WorldRect = {
      minXWorld: 9_000,
      minYWorld: 9_000,
      maxXWorld: 9_900,
      maxYWorld: 9_700,
    };
    // Warm up so the first-run JIT does not dominate a 41-sample median.
    for (let i = 0; i < 5; i += 1) {
      index.search(viewport);
    }
    const samples: number[] = [];
    for (let i = 0; i < QUERY_SAMPLES; i += 1) {
      const start = performance.now();
      index.search(viewport);
      samples.push(performance.now() - start);
    }
    const p50 = median(samples);
    // Generous vs. the 0.3 ms target: CI runners are slower than an M1 iPad and
    // this guards against a complexity regression, not a 30 µs constant.
    expect(p50).toBeLessThan(1.5);
  });
});
