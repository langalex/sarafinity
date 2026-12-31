import { describe, expect, it } from 'vite-plus/test';
import {
  MAX_STROKE_VERTICES,
  buildPenStroke,
  layerId,
  objectId,
  type RawSample,
} from '../../scene/index.ts';
import { MAX_STROKE_POINTS, readSceneObject, writeSceneObject } from './object-codec.ts';
import { ByteReader } from './byte-reader.ts';
import { ByteWriter } from './byte-writer.ts';
import { decodeJournal, encodeJournalRecord } from './journal.ts';

/**
 * The two caps that have to agree: what the scene builder can emit, and what the
 * codec will encode. They are separate constants because `scene` is a leaf and
 * may not import the format, so a test is what keeps them equal — and the day
 * they drifted the app lost every edit after a long stroke, because the journal
 * could not encode it.
 */
function longGesture(sampleCount: number, spacingWorld: number): RawSample[] {
  return Array.from({ length: sampleCount }, (_unused, index) => ({
    xWorld: index * spacingWorld,
    yWorld: 0,
  }));
}

function maxLengthStroke(): ReturnType<typeof buildPenStroke> {
  return buildPenStroke(
    {
      id: objectId('long'),
      layerId: layerId('base'),
      z: 0,
      styleId: 1,
      widthWorld: 2,
      seed: 3,
      preset: 'ink',
      worldPerPx: 0.5,
    },
    longGesture(4_000, 5),
  );
}

describe('the stroke vertex cap', () => {
  it('is the same number in the scene builder and the codec', () => {
    expect(MAX_STROKE_POINTS).toBe(MAX_STROKE_VERTICES);
  });

  it('accepts the longest stroke the scene can build', () => {
    const stroke = maxLengthStroke();
    expect(stroke.geometry.xs.length).toBe(MAX_STROKE_POINTS);
    const bytes = new ByteWriter(stroke.geometry.xs.byteLength + 256);
    writeSceneObject(bytes, stroke);
    const read = readSceneObject(new ByteReader(bytes.toBytes()));
    expect(read.kind).toBe('pen');
    expect(read.kind === 'pen' ? read.geometry.xs.length : 0).toBe(MAX_STROKE_POINTS);
  });

  it('journals the longest stroke the scene can build', () => {
    const stroke = maxLengthStroke();
    const record = encodeJournalRecord({ sequence: 1, op: { kind: 'add', object: stroke } });
    const decoded = decodeJournal(record);
    expect(decoded.records.map((entry) => entry.sequence)).toEqual([1]);
  });
});
