import { describe, expect, it } from 'vite-plus/test';
import { manifestStyleCountOf, needsStyleCheckpoint } from './style-guard.ts';
import { StyleTable, layerId, objectId, type PenStroke } from '../scene/index.ts';

function stroke(styleId: number): PenStroke {
  return {
    kind: 'pen',
    id: objectId('a'),
    layerId: layerId('base'),
    z: 0,
    bbox: { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 },
    styleId,
    seed: 0,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([0, 10]),
      ys: new Float32Array([0, 10]),
      pressure: null,
    },
  };
}

describe('needsStyleCheckpoint', () => {
  it('is false for a stroke whose style the manifest already holds', () => {
    expect(needsStyleCheckpoint({ kind: 'add', object: stroke(1) }, 3)).toBe(false);
  });

  it('is false for a stroke referencing the last manifested row', () => {
    expect(needsStyleCheckpoint({ kind: 'add', object: stroke(3) }, 3)).toBe(false);
  });

  it('is true for a stroke referencing a row beyond the manifest', () => {
    expect(needsStyleCheckpoint({ kind: 'add', object: stroke(4) }, 3)).toBe(true);
  });

  it('is false for a remove of any object', () => {
    expect(needsStyleCheckpoint({ kind: 'remove', id: objectId('a') }, 0)).toBe(false);
  });
});

describe('manifestStyleCountOf', () => {
  it('equals the table size the checkpoint writes', () => {
    const styles = new StyleTable();
    expect(manifestStyleCountOf(styles)).toBe(0);
    styles.intern({
      colorHex: '#1A1A1A',
      opacity: 1,
      widthWorld: 3,
      blend: 'source-over',
      preset: 'ink',
    });
    styles.intern({
      colorHex: '#2B6CB0',
      opacity: 0.4,
      widthWorld: 12,
      blend: 'multiply',
      preset: 'marker',
    });
    expect(manifestStyleCountOf(styles)).toBe(2);
  });
});
