import { describe, expect, it } from 'vite-plus/test';
import { crc32 } from './crc32.ts';
import { FileParseError } from './errors.ts';
import { decodeJournal, encodeJournalRecord, type JournalRecord } from './journal.ts';
import { layerId, objectId, type SceneOp } from '../../scene/index.ts';

/** Narrows an op to its add branch, failing the test on any other shape. */
function requireAddOp(op: SceneOp | undefined): Extract<SceneOp, { kind: 'add' }> {
  if (op === undefined || op.kind !== 'add') {
    throw new Error(`expected an add op, got ${op?.kind ?? 'undefined'}`);
  }
  return op;
}

function sampleRecord(sequence: number): JournalRecord {
  return {
    sequence,
    op: {
      kind: 'add',
      object: {
        kind: 'pen',
        id: objectId('stroke-00000001'),
        layerId: layerId('base'),
        z: 0,
        bbox: { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 },
        styleId: 1,
        seed: 0,
        geometry: {
          origin: { xWorld: 0, yWorld: 0 },
          xs: new Float32Array([0, 10]),
          ys: new Float32Array([0, 10]),
          pressure: null,
        },
      },
    },
  };
}

describe('encodeJournalRecord', () => {
  it('prefixes a length and a checksum that cover the payload', () => {
    const encoded = encodeJournalRecord(sampleRecord(3));
    const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
    expect(view.getUint32(0, true)).toBe(encoded.byteLength - 8);
    const storedCrc = view.getUint32(encoded.byteLength - 4, true);
    expect(storedCrc).toBe(crc32(encoded.subarray(4, encoded.byteLength - 4)));
  });
});

describe('decodeJournal', () => {
  it('round-trips records in order', () => {
    const first = encodeJournalRecord(sampleRecord(1));
    const second = encodeJournalRecord(sampleRecord(2));
    const bytes = new Uint8Array(first.byteLength + second.byteLength);
    bytes.set(first, 0);
    bytes.set(second, first.byteLength);

    const outcome = decodeJournal(bytes);
    expect(outcome.records).toHaveLength(2);
    expect(outcome.records.map((record) => record.sequence)).toEqual([1, 2]);
    expect(outcome.consumedBytes).toBe(bytes.byteLength);
  });

  it('decodes an add record into a scene op the store can apply', () => {
    const encoded = encodeJournalRecord(sampleRecord(1));
    const [record] = decodeJournal(encoded).records;
    expect(record?.op.kind).toBe('add');
    // Narrow with a throwing guard rather than `if`: the assertions below are
    // unconditional, so a decode that returned the wrong kind fails here with a
    // message rather than silently skipping the body.
    const op = requireAddOp(record?.op);
    expect(op.object.id).toBe('stroke-00000001');
    expect(Array.from(op.object.geometry.xs)).toEqual([0, 10]);
  });

  it('stops at a torn tail and reports the bytes that are intact', () => {
    const intact = encodeJournalRecord(sampleRecord(1));
    const torn = new Uint8Array(intact.byteLength);
    torn.set(intact.subarray(0, 6));
    const bytes = new Uint8Array(intact.byteLength + torn.byteLength);
    bytes.set(intact, 0);
    bytes.set(torn, intact.byteLength);

    const outcome = decodeJournal(bytes);
    expect(outcome.records).toHaveLength(1);
    expect(outcome.consumedBytes).toBe(intact.byteLength);
  });

  it('stops at a record whose checksum fails instead of applying corrupt data', () => {
    const intact = encodeJournalRecord(sampleRecord(1));
    const corrupt = encodeJournalRecord(sampleRecord(2)).slice();
    corrupt[corrupt.length - 1] = (corrupt[corrupt.length - 1] ?? 0) ^ 0xff;
    const bytes = new Uint8Array(intact.byteLength + corrupt.byteLength);
    bytes.set(intact, 0);
    bytes.set(corrupt, intact.byteLength);

    const outcome = decodeJournal(bytes);
    expect(outcome.records).toHaveLength(1);
  });

  it('refuses an absurd record length instead of allocating it', () => {
    const bytes = new Uint8Array(8);
    new DataView(bytes.buffer).setUint32(0, 0x7fffffff, true);
    const outcome = decodeJournal(bytes);
    expect(outcome.records).toHaveLength(0);
    expect(outcome.consumedBytes).toBe(0);
  });

  it('rejects a truncated record header without throwing out of the parser', () => {
    const bytes = new Uint8Array([1, 0]);
    expect(() => decodeJournal(bytes)).not.toThrow();
    expect(decodeJournal(bytes).records).toHaveLength(0);
  });

  it('throws a typed error for a decodable frame with an unknown record kind', () => {
    const payload = new Uint8Array([0xff, 0, 0, 0, 0, 0, 0, 0, 0]);
    const framed = new Uint8Array(payload.byteLength + 8);
    const view = new DataView(framed.buffer);
    view.setUint32(0, payload.byteLength, true);
    framed.set(payload, 4);
    view.setUint32(framed.byteLength - 4, crc32(payload), true);
    expect(() => decodeJournal(framed)).toThrow(FileParseError);
  });
});
