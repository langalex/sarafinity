import { describe, expect, it } from 'vite-plus/test';
import type { WorldRect } from '../../shared/geometry.ts';
import { layerId, objectId, type PenStroke } from '../types.ts';
import { SpatialIndex } from './spatial-index.ts';

function rect(
  minXWorld: number,
  minYWorld: number,
  maxXWorld: number,
  maxYWorld: number,
): WorldRect {
  return { minXWorld, minYWorld, maxXWorld, maxYWorld };
}

function objectAt(id: string, bbox: WorldRect): PenStroke {
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId('base'),
    z: 0,
    bbox,
    styleId: 1,
    seed: 1,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([0]),
      ys: new Float32Array([0]),
      pressure: null,
    },
  };
}

describe('SpatialIndex', () => {
  it('returns nothing from an empty index', () => {
    expect(new SpatialIndex().search(rect(-1e9, -1e9, 1e9, 1e9))).toEqual([]);
  });

  it('finds an object whose bbox intersects the query', () => {
    const index = new SpatialIndex();
    const object = objectAt('a', rect(0, 0, 10, 10));
    index.insert(object);
    expect(index.search(rect(5, 5, 15, 15))).toEqual([object]);
  });

  it('does not find an object outside the query rect', () => {
    const index = new SpatialIndex();
    index.insert(objectAt('a', rect(0, 0, 10, 10)));
    expect(index.search(rect(20, 20, 30, 30))).toEqual([]);
  });

  it('includes an object that merely touches the query edge', () => {
    const index = new SpatialIndex();
    const object = objectAt('a', rect(0, 0, 10, 10));
    index.insert(object);
    expect(index.search(rect(10, 0, 20, 10))).toEqual([object]);
  });

  it('removes an object so it is no longer found', () => {
    const index = new SpatialIndex();
    const object = objectAt('a', rect(0, 0, 10, 10));
    index.insert(object);
    index.remove(object);
    expect(index.search(rect(0, 0, 10, 10))).toEqual([]);
  });

  it('reports its size', () => {
    const index = new SpatialIndex();
    index.insert(objectAt('a', rect(0, 0, 1, 1)));
    index.insert(objectAt('b', rect(2, 2, 3, 3)));
    expect(index.size()).toBe(2);
  });

  it('bulk-loads many objects and finds every one', () => {
    const index = new SpatialIndex();
    const objects = Array.from({ length: 100 }, (_unused, i) =>
      objectAt(`o${String(i)}`, rect(i * 10, 0, i * 10 + 5, 5)),
    );
    index.load(objects);
    expect(index.size()).toBe(100);
    expect(index.search(rect(0, 0, 15, 5)).length).toBe(2);
  });

  it('rejects a non-finite bbox rather than poisoning every later query', () => {
    const index = new SpatialIndex();
    expect(() => index.insert(objectAt('bad', rect(Number.NaN, 0, 10, 10)))).toThrow(RangeError);
  });

  it('rejects an inverted bbox, which would be invisible to every query', () => {
    const index = new SpatialIndex();
    expect(() => index.insert(objectAt('bad', rect(10, 10, 0, 0)))).toThrow(RangeError);
  });

  it('reports a zero-area bbox as valid, because a hairline stroke is drawable', () => {
    const index = new SpatialIndex();
    const hairline = objectAt('line', rect(5, 5, 5, 5));
    index.insert(hairline);
    expect(index.search(rect(0, 0, 10, 10))).toEqual([hairline]);
  });

  it('clears every entry', () => {
    const index = new SpatialIndex();
    index.insert(objectAt('a', rect(0, 0, 1, 1)));
    index.clear();
    expect(index.size()).toBe(0);
  });
});
