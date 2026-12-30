import { describe, expect, it } from 'vite-plus/test';
import { JournalBuffer } from './journal-buffer.ts';
import { decodeJournal } from '../format/journal.ts';
import { layerId, objectId, type PenStroke } from '../../scene/index.ts';

function stroke(id: string): PenStroke {
  return {
    kind: 'pen',
    id: objectId(id),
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
  };
}

/** A stroke the format refuses: one point past the cap. */
function oversizedStroke(id: string): PenStroke {
  const count = 10_001;
  return {
    ...stroke(id),
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array(count),
      ys: new Float32Array(count),
      pressure: null,
    },
  };
}

describe('JournalBuffer', () => {
  it('starts empty with the initial LSN', () => {
    const buffer = new JournalBuffer(5);
    expect(buffer.isEmpty()).toBe(true);
    expect(buffer.appendedBytes).toBe(0);
    expect(buffer.nextLsn()).toBe(6);
  });

  it('appends an add op with a rising sequence', () => {
    const buffer = new JournalBuffer(0);
    buffer.append({ kind: 'add', object: stroke('a') });
    buffer.append({ kind: 'remove', id: objectId('b') });
    expect(buffer.isEmpty()).toBe(false);
    const { records } = decodeJournal(buffer.take().bytes);
    expect(records.map((record) => record.sequence)).toEqual([1, 2]);
    expect(buffer.isEmpty()).toBe(true);
  });

  it('reports an estimate in the same order of magnitude as the encoded size', () => {
    const buffer = new JournalBuffer(0);
    buffer.append({ kind: 'add', object: stroke('a') });
    const estimate = buffer.appendedBytes;
    const { bytes } = buffer.take();
    expect(bytes.byteLength).toBeGreaterThan(0);
    // The estimate only drives the "compact when the journal is large" trigger,
    // so it must be within a factor of two, not byte-exact.
    expect(estimate).toBeGreaterThan(bytes.byteLength / 2);
    expect(estimate).toBeLessThan(bytes.byteLength * 2);
  });

  it('tracks the last sequence so a reload resumes the LSN', () => {
    const buffer = new JournalBuffer(41);
    buffer.append({ kind: 'remove', id: objectId('x') });
    expect(buffer.nextLsn()).toBe(43);
  });

  it('encodes nothing after take', () => {
    const buffer = new JournalBuffer(0);
    buffer.append({ kind: 'remove', id: objectId('x') });
    expect(buffer.take().bytes.byteLength).toBeGreaterThan(0);
    expect(buffer.take().bytes.byteLength).toBe(0);
  });

  it('reserves sequence numbers for edits a checkpoint absorbed', () => {
    const buffer = new JournalBuffer(4);
    expect(buffer.reserve(2)).toBe(6);
    expect(buffer.nextLsn()).toBe(7);
    // Nothing was queued: the checkpoint is what made those edits durable.
    expect(buffer.pendingCount()).toBe(0);
    expect(buffer.isEmpty()).toBe(true);
  });

  it('rejects a reserve count that is not a non-negative integer', () => {
    const buffer = new JournalBuffer(0);
    expect(() => buffer.reserve(-1)).toThrow(/non-negative/);
    expect(() => buffer.reserve(1.5)).toThrow(/non-negative/);
    expect(buffer.nextLsn()).toBe(1);
  });

  it('restores a failed snapshot under its original LSNs', () => {
    const buffer = new JournalBuffer(0);
    buffer.append({ kind: 'remove', id: objectId('x') });
    const snapshot = buffer.take();
    buffer.restore(snapshot.records);
    const retried = buffer.take();
    expect(retried.journalLsn).toBe(snapshot.journalLsn);
    expect(decodeJournal(retried.bytes).records.map((record) => record.sequence)).toEqual([1]);
  });

  it('sets aside a record it cannot encode so the rest of the burst still reaches disk', () => {
    // A stroke above the format's vertex cap cannot be framed, and throwing out
    // of `take` used to leave it at the head of the queue for ever: every later
    // edit failed to encode with it, so nothing drawn after it was ever saved.
    const buffer = new JournalBuffer(0);
    buffer.append({ kind: 'add', object: stroke('first') });
    buffer.append({ kind: 'add', object: oversizedStroke('oversized') });
    buffer.append({ kind: 'remove', id: objectId('last') });

    const snapshot = buffer.take();

    expect(snapshot.rejected.map((record) => record.sequence)).toEqual([2]);
    expect(decodeJournal(snapshot.bytes).records.map((record) => record.sequence)).toEqual([1, 3]);
    expect(buffer.isEmpty()).toBe(true);
  });

  it('reports an unencodable record without bytes to write', () => {
    const buffer = new JournalBuffer(0);
    buffer.append({ kind: 'add', object: oversizedStroke('oversized') });

    const snapshot = buffer.take();

    expect(snapshot.bytes.byteLength).toBe(0);
    expect(snapshot.rejected).toHaveLength(1);
    expect(buffer.pendingCount()).toBe(0);
  });
});
