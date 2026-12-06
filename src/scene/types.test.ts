import { describe, expect, it } from 'vite-plus/test';
import { layerId, objectId, type PenStroke } from './types.ts';

describe('objectId', () => {
  it('accepts a non-empty identifier', () => {
    expect(objectId('a')).toBe('a');
  });

  it('accepts an identifier containing only whitespace-free characters', () => {
    expect(objectId('01J8Z-abc')).toBe('01J8Z-abc');
  });

  it('rejects an empty identifier rather than minting an unusable id', () => {
    expect(() => objectId('')).toThrow(RangeError);
  });
});

describe('layerId', () => {
  it('accepts a non-empty identifier', () => {
    expect(layerId('base')).toBe('base');
  });

  it('rejects an empty identifier', () => {
    expect(() => layerId('')).toThrow(RangeError);
  });
});

describe('PenStroke', () => {
  it('carries stroke geometry in parallel arrays', () => {
    const stroke: PenStroke = {
      kind: 'pen',
      id: objectId('s1'),
      layerId: layerId('base'),
      z: 0,
      bbox: { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 },
      styleId: 1,
      seed: 7,
      geometry: {
        origin: { xWorld: 0, yWorld: 0 },
        xs: new Float32Array([0, 10]),
        ys: new Float32Array([0, 10]),
        pressure: null,
      },
    };
    expect(stroke.kind).toBe('pen');
    expect(stroke.geometry.xs.length).toBe(stroke.geometry.ys.length);
  });
});
