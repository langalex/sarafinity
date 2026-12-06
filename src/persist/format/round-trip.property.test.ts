import { describe, expect, it } from 'vite-plus/test';
import fc from 'fast-check';
import { buildContainer, parseContainer } from './container.ts';
import { decodeJournal, encodeJournalRecord, type JournalRecord } from './journal.ts';
import { layerId, objectId, type PenStroke, type StyleSpec } from '../../scene/index.ts';
import { seededRandom } from '../../shared/prng.ts';

const STYLES: readonly StyleSpec[] = [
  { colorHex: '#1A1A1A', opacity: 1, widthWorld: 3, blend: 'source-over', preset: 'ink' },
];

/** A deterministic stroke from a seed; float32 values exactly representable. */
function strokeFrom(seed: number, index: number): PenStroke {
  const rng = seededRandom(seed);
  const count = 2 + rng.int(0, 40);
  const xs = new Float32Array(count);
  const ys = new Float32Array(count);
  const pressure = rng.int(0, 1) === 1 ? new Float32Array(count) : null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let point = 0; point < count; point += 1) {
    // Quarter-unit grid: exactly representable in float32, so equality is exact.
    const x = rng.int(-2000, 2000) / 4;
    const y = rng.int(-2000, 2000) / 4;
    xs[point] = x;
    ys[point] = y;
    if (pressure !== null) {
      pressure[point] = rng.int(0, 100) / 100;
    }
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return {
    kind: 'pen',
    id: objectId(`stroke-${String(index).padStart(8, '0')}`),
    layerId: layerId('base'),
    z: 0,
    bbox: { minXWorld: minX, minYWorld: minY, maxXWorld: maxX, maxYWorld: maxY },
    styleId: 1,
    seed,
    geometry: { origin: { xWorld: 0, yWorld: 0 }, xs, ys, pressure },
  };
}

describe('container round-trip', () => {
  it('returns exactly the strokes it stored, for arbitrary stroke counts', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 60 }),
        fc.integer({ min: 1, max: 1_000_000 }),
        (count, seed) => {
          const objects = Array.from({ length: count }, (_, index) =>
            strokeFrom(seed + index, index),
          );
          const bytes = buildContainer({
            documentId: 'prop-doc',
            styles: STYLES,
            objects,
            chunkSpanWorld: 512,
          });
          const parsed = parseContainer(bytes);
          expect(parsed.objects).toHaveLength(objects.length);
          expect(parsed.documentId).toBe('prop-doc');
          // Objects come back in deterministic bucket order, not insertion order:
          // storage groups geometry by world cell (object-chunk.ts). Compare by id.
          const byId = new Map(parsed.objects.map((object) => [object.id, object]));
          for (const expected of objects) {
            const actual = byId.get(expected.id);
            expect(actual?.id).toBe(expected.id);
            // Every generated object is a pen stroke; a non-pen here would be a
            // decode bug, and the guard makes that fail the property rather than
            // silently skip the comparison.
            if (expected.kind !== 'pen' || actual?.kind !== 'pen') {
              throw new Error('property generator produced a non-pen object');
            }
            expect(Array.from(actual.geometry.xs)).toEqual(Array.from(expected.geometry.xs));
            expect(Array.from(actual.geometry.ys)).toEqual(Array.from(expected.geometry.ys));
            expect(actual.geometry.pressure === null).toBe(expected.geometry.pressure === null);
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  it('is byte-identical for the same document built twice', () => {
    const objects = [strokeFrom(7, 0), strokeFrom(8, 1), strokeFrom(9, 2)];
    const first = buildContainer({ documentId: 'd', styles: STYLES, objects });
    const second = buildContainer({ documentId: 'd', styles: STYLES, objects });
    expect(Array.from(first)).toEqual(Array.from(second));
  });

  it('preserves journal records appended after a checkpoint', () => {
    const records: JournalRecord[] = [
      { sequence: 1, op: { kind: 'add', object: strokeFrom(1, 0) } },
      { sequence: 2, op: { kind: 'remove', id: objectId('stroke-00000000') } },
    ];
    const bytes = buildContainer({
      documentId: 'd',
      styles: STYLES,
      objects: [],
      records,
      checkpointLsn: 0,
      journalLsn: 2,
    });
    const parsed = parseContainer(bytes);
    expect(parsed.records.map((record) => record.sequence)).toEqual([1, 2]);
    expect(parsed.journalLsn).toBe(2);
  });
});

describe('journal framing property', () => {
  it('round-trips any sequence of records', () => {
    fc.assert(
      fc.property(fc.array(fc.integer({ min: 0, max: 1000 }), { maxLength: 20 }), (sequences) => {
        const encoded = sequences.map((sequence, index) =>
          encodeJournalRecord({
            sequence,
            op: { kind: 'remove', id: objectId(`id-${String(index)}`) },
          }),
        );
        const total = encoded.reduce((sum, chunk) => sum + chunk.byteLength, 0);
        const bytes = new Uint8Array(total);
        let offset = 0;
        for (const chunk of encoded) {
          bytes.set(chunk, offset);
          offset += chunk.byteLength;
        }
        const decoded = decodeJournal(bytes);
        expect(decoded.records).toHaveLength(sequences.length);
        expect(decoded.truncated).toBe(false);
      }),
      { numRuns: 30 },
    );
  });
});
