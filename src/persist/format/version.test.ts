import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vite-plus/test';
import { buildContainer, parseContainer } from './container.ts';
import { FORMAT_VERSION, MIN_READABLE_VERSION } from './constants.ts';
import { crc32 } from './crc32.ts';
import { openContainerIndex, readBucketObjects } from './open.ts';
import { layerId, objectId, type SceneObject } from '../../scene/index.ts';

/**
 * The v1 fixture was written by the format-v1 codec before ADR 0012 added the
 * per-stroke origin. It holds one checkpoint stroke at world (1e6, 1e6) and one
 * journal stroke, and is read-only evidence that a file this app has already
 * written still opens after the version bump.
 */
const V1_FIXTURE = readFileSync(new URL('./fixtures/v1-container.bin', import.meta.url));

const STYLES = [
  {
    colorHex: '#1A1A1A',
    opacity: 1,
    widthWorld: 4,
    blend: 'source-over' as const,
    preset: 'ink' as const,
  },
];

function stroke(id: string, x: number): SceneObject {
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId('base'),
    z: 0,
    bbox: { minXWorld: x, minYWorld: 0, maxXWorld: x + 10, maxYWorld: 10 },
    styleId: 1,
    seed: 0,
    geometry: {
      origin: { xWorld: 1000, yWorld: -2000 },
      xs: new Float32Array([x - 1000, x - 990]),
      ys: new Float32Array([2000, 2000]),
      pressure: null,
    },
  };
}

describe('format version 3', () => {
  it('writes the current version into the header and footer', () => {
    const bytes = buildContainer({ documentId: 'd', styles: STYLES, objects: [] });
    expect(FORMAT_VERSION).toBe(3);
    expect(new DataView(bytes.buffer).getUint16(4, true)).toBe(3);
    const parsed = parseContainer(bytes);
    expect(parsed.header.version).toBe(3);
  });

  it('round-trips the nib preset tag, so a calligraphic stroke keeps its width law', () => {
    const style = STYLES[0];
    if (style === undefined) {
      throw new Error('expected a base style');
    }
    const nibStyle = { ...style, preset: 'nib' as const };
    const parsed = parseContainer(
      buildContainer({ documentId: 'd', styles: [style, nibStyle], objects: [] }),
    );
    expect(parsed.styles.map((style) => style.preset)).toEqual(['ink', 'nib']);
  });

  it('round-trips the per-stroke origin, including a negative one', () => {
    const parsed = parseContainer(
      buildContainer({ documentId: 'd', styles: STYLES, objects: [stroke('a', 500)] }),
    );
    const loaded = parsed.objects[0];
    if (loaded === undefined || loaded.kind !== 'pen') {
      throw new Error('expected a pen stroke');
    }
    expect(loaded.geometry.origin).toEqual({ xWorld: 1000, yWorld: -2000 });
    expect(Array.from(loaded.geometry.xs)).toEqual([-500, -490]);
  });

  it('rejects a version it cannot know with UNSUPPORTED_VERSION', () => {
    const bytes = buildContainer({ documentId: 'd', styles: STYLES, objects: [] });
    // Repair the header CRC so the version check, not the checksum, fails.
    new DataView(bytes.buffer).setUint16(4, FORMAT_VERSION + 1, true);
    new DataView(bytes.buffer).setUint32(60, crc32(bytes.subarray(0, 60)), true);
    expect(() => parseContainer(bytes)).toThrow(/UNSUPPORTED_VERSION/);
  });
});

describe('reading a format-v1 file', () => {
  it('opens a v1 container and reports its version', () => {
    expect(MIN_READABLE_VERSION).toBe(1);
    const parsed = parseContainer(V1_FIXTURE);
    expect(parsed.header.version).toBe(1);
    expect(parsed.documentId).toBe('v1-fixture');
    expect(parsed.objects).toHaveLength(1);
  });

  it('gives a v1 stroke a zero origin, so its absolute coordinates are unchanged', () => {
    const parsed = parseContainer(V1_FIXTURE);
    const loaded = parsed.objects[0];
    if (loaded === undefined || loaded.kind !== 'pen') {
      throw new Error('expected a pen stroke');
    }
    expect(loaded.id).toBe('stroke-checkpoint');
    expect(loaded.geometry.origin).toEqual({ xWorld: 0, yWorld: 0 });
    expect(Array.from(loaded.geometry.xs)).toEqual([1_000_000, 1_000_000.25]);
  });

  it('decodes the v1 journal record into a stroke with a zero origin', () => {
    const parsed = parseContainer(V1_FIXTURE);
    expect(parsed.records).toHaveLength(1);
    const record = parsed.records[0];
    if (record === undefined || record.op.kind !== 'add' || record.op.object.kind !== 'pen') {
      throw new Error('expected an add record for a pen stroke');
    }
    expect(record.sequence).toBe(1);
    expect(record.op.object.id).toBe('stroke-journal');
    expect(record.op.object.geometry.origin).toEqual({ xWorld: 0, yWorld: 0 });
  });

  it('hydrates a v1 bucket through the lazy open path', () => {
    const index = openContainerIndex(V1_FIXTURE);
    expect(index.header.version).toBe(1);
    const summary = index.summaries[0];
    if (summary === undefined) {
      throw new Error('expected a bucket summary');
    }
    const objects = readBucketObjects(V1_FIXTURE, summary, index.header.version);
    expect(objects.map((object) => object.id)).toEqual(['stroke-checkpoint']);
  });

  it('fails a truncated v1 file with a typed parse error, not a crash', () => {
    expect(() => parseContainer(V1_FIXTURE.slice(0, 120))).toThrow(/FILE_/);
  });
});
