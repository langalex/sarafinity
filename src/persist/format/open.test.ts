import { describe, expect, it } from 'vite-plus/test';
import { buildContainer, type ContainerInput } from './container.ts';
import { openContainerIndex, readBucketObjects } from './open.ts';
import { crc32 } from './crc32.ts';
import { layerId, objectId, type SceneObject } from '../../scene/index.ts';

function stroke(id: string, xWorld: number): SceneObject {
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId('base'),
    z: 0,
    bbox: { minXWorld: xWorld, minYWorld: 0, maxXWorld: xWorld + 10, maxYWorld: 10 },
    styleId: 1,
    seed: 0,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([xWorld, xWorld + 10]),
      ys: new Float32Array([0, 10]),
      pressure: null,
    },
  };
}

const STYLES: ContainerInput['styles'] = [
  { colorHex: '#1A1A1A', opacity: 1, widthWorld: 3, blend: 'source-over', preset: 'ink' },
];

describe('openContainerIndex', () => {
  it('returns the manifest and summaries without decoding object geometry', () => {
    const objects = [stroke('a', 0), stroke('b', 10_000)];
    const bytes = buildContainer({
      documentId: 'd',
      styles: STYLES,
      objects,
      chunkSpanWorld: 4096,
    });
    const index = openContainerIndex(bytes);
    expect(index.documentId).toBe('d');
    expect(index.styles).toHaveLength(1);
    // Two buckets, because the strokes are 10k units apart on a 4k grid.
    expect(index.summaries.length).toBeGreaterThanOrEqual(2);
    expect(index.objectCount).toBe(2);
    expect(index.footer.journalLsn).toBe(0);
  });

  it('reads a bucket by its summary range', () => {
    const objects = [stroke('a', 0), stroke('b', 5)];
    const bytes = buildContainer({
      documentId: 'd',
      styles: STYLES,
      objects,
      chunkSpanWorld: 4096,
    });
    const index = openContainerIndex(bytes);
    const summary = index.summaries[0];
    expect(summary).toBeDefined();
    if (summary === undefined) {
      return;
    }
    const loaded = readBucketObjects(bytes, summary, openContainerIndex(bytes).header.version);
    expect(loaded.map((object) => object.id)).toEqual(['a', 'b']);
  });

  it('reports a summary whose range does not fit the file as corrupt', () => {
    const bytes = buildContainer({ documentId: 'd', styles: STYLES, objects: [stroke('a', 0)] });
    const index = openContainerIndex(bytes);
    const summary = index.summaries[0];
    if (summary === undefined) {
      throw new Error('expected a summary');
    }
    const corrupt = { ...summary, offset: bytes.byteLength + 100 };
    expect(() => readBucketObjects(bytes, corrupt, 2)).toThrow(/FILE_CORRUPT_INDEX/);
  });

  it('finds the footer by arithmetic when the header pointer is wrong', () => {
    const bytes = buildContainer({ documentId: 'd', styles: STYLES, objects: [stroke('a', 0)] });
    // Point the header's footer pointer outside the file and repair the header
    // checksum, so only the pointer is wrong. The footer follows the meta chunk,
    // so the open path must locate it without trusting the header at all.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint32(12, bytes.byteLength + 4096, true);
    view.setUint32(16, 0, true);
    view.setUint32(60, crc32(bytes.subarray(0, 60)), true);
    const index = openContainerIndex(bytes);
    expect(index.documentId).toBe('d');
    expect(index.recoveredFooter).toBe(true);
  });
});
