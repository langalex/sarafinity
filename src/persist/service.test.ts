import { describe, expect, it } from 'vite-plus/test';
import { PersistenceService } from './service.ts';
import type { PersistenceSink, SinkWrite } from './service.ts';
import { JournalBuffer } from './journal/journal-buffer.ts';
import { decodeJournal } from './format/journal.ts';
import type { SaveFailure } from './format/errors.ts';
import { layerId, objectId, type PenStroke } from '../scene/index.ts';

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

/** A recording sink that resolves immediately and counts calls. */
class RecordingSink implements PersistenceSink {
  readonly writes: SinkWrite[] = [];
  failNext = false;

  write(write: SinkWrite): Promise<void> {
    if (this.failNext) {
      this.failNext = false;
      return Promise.reject(new Error('disk full'));
    }
    this.writes.push(write);
    return Promise.resolve();
  }
}

/** A sink whose writes stay pending until the test releases them. */
class GatedSink implements PersistenceSink {
  readonly writes: SinkWrite[] = [];
  private readonly gates: Array<{
    readonly resolve: () => void;
    readonly reject: (error: Error) => void;
  }> = [];

  write(write: SinkWrite): Promise<void> {
    this.writes.push(write);
    return new Promise((resolve, reject) => {
      this.gates.push({ resolve, reject });
    });
  }

  /** Completes the oldest pending write; `fail` rejects it like a full disk. */
  releaseNext(outcome: 'ok' | 'fail' = 'ok'): void {
    const gate = this.gates.shift();
    if (gate === undefined) {
      throw new Error('releaseNext called with no pending write');
    }
    if (outcome === 'fail') {
      gate.reject(new Error('disk full'));
      return;
    }
    gate.resolve();
  }
}

interface Harness {
  readonly service: PersistenceService;
  readonly sink: RecordingSink;
  readonly clock: { nowMs: number };
}

function harness(options: { initialLsn?: number; debounceMs?: number } = {}): Harness {
  const sink = new RecordingSink();
  const clock = { nowMs: 0 };
  const journal = new JournalBuffer(options.initialLsn ?? 0);
  const service = new PersistenceService({
    sink,
    journal,
    now: () => clock.nowMs,
    debounceMs: options.debounceMs ?? 500,
  });
  return { service, sink, clock };
}

describe('PersistenceService debounce', () => {
  it('does not write before the debounce elapses', () => {
    const { service, sink, clock } = harness();
    service.record({ kind: 'add', object: stroke('a') });
    clock.nowMs = 400;
    expect(service.poll()).toBe(0);
    expect(sink.writes).toHaveLength(0);
  });

  it('writes once after the debounce window from the last edit', () => {
    const { service, sink, clock } = harness();
    service.record({ kind: 'add', object: stroke('a') });
    clock.nowMs = 300;
    service.record({ kind: 'add', object: stroke('b') });
    clock.nowMs = 700;
    expect(service.poll()).toBe(0);
    clock.nowMs = 801;
    expect(service.poll()).toBe(1);
    expect(sink.writes).toHaveLength(1);
    expect(sink.writes[0]?.kind).toBe('append-journal');
  });

  it('batches a burst of edits into one write', () => {
    const { service, clock } = harness();
    for (let index = 0; index < 10; index += 1) {
      service.record({ kind: 'add', object: stroke(`s${String(index)}`) });
      clock.nowMs += 10;
    }
    clock.nowMs += 600;
    expect(service.poll()).toBe(1);
  });

  it('does nothing when no edit is pending', () => {
    const { service, clock } = harness();
    clock.nowMs = 10_000;
    expect(service.poll()).toBe(0);
  });
});

describe('PersistenceService flush', () => {
  it('flushes immediately on demand, ignoring the debounce', async () => {
    const { service, sink } = harness();
    service.record({ kind: 'add', object: stroke('a') });
    await service.flush();
    expect(sink.writes).toHaveLength(1);
  });

  it('flushes nothing when the buffer is empty', async () => {
    const { service, sink } = harness();
    await service.flush();
    expect(sink.writes).toHaveLength(0);
  });

  it('survives a failed write and retries the same records on the next flush', async () => {
    const { service, sink } = harness();
    service.record({ kind: 'add', object: stroke('a') });
    sink.failNext = true;
    await service.flush();
    expect(sink.writes).toHaveLength(0);
    expect(service.lastFailure()).toBeDefined();
    await service.flush();
    // The op was not lost: the failed flush restored it to the buffer.
    expect(sink.writes).toHaveLength(1);
  });

  it('reports the highest persisted LSN only after a successful write', async () => {
    const { service, sink } = harness({ initialLsn: 4 });
    service.record({ kind: 'add', object: stroke('a') });
    expect(service.persistedLsn()).toBe(4);
    sink.failNext = true;
    await service.flush();
    expect(service.persistedLsn()).toBe(4);
    await service.flush();
    expect(service.persistedLsn()).toBe(5);
  });
});

/** Lets every pending microtask run, without a wall-clock wait. */
async function settleMicrotasks(turns = 8): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    await Promise.resolve();
  }
}

describe('PersistenceService overlapping writes', () => {
  function gatedHarness(): {
    readonly service: PersistenceService;
    readonly sink: GatedSink;
    readonly clock: { nowMs: number };
  } {
    const sink = new GatedSink();
    const clock = { nowMs: 0 };
    const service = new PersistenceService({
      sink,
      journal: new JournalBuffer(0),
      now: () => clock.nowMs,
      debounceMs: 500,
    });
    return { service, sink, clock };
  }

  it('waits for the write already in flight instead of resolving early', async () => {
    const { service, sink, clock } = gatedHarness();
    service.record({ kind: 'add', object: stroke('a') });
    clock.nowMs = 600;
    expect(service.poll()).toBe(1);

    let settled = false;
    const flushed = service.flush().then(() => {
      settled = true;
    });
    await settleMicrotasks();
    // The journal is drained by the in-flight write, but the bytes are not
    // durable yet; a flush that returns here lets the gallery navigate before
    // the save lands.
    expect(settled).toBe(false);

    sink.releaseNext();
    await flushed;
    expect(settled).toBe(true);
  });

  it('flushes edits recorded during an in-flight write once it completes', async () => {
    const { service, sink, clock } = gatedHarness();
    service.record({ kind: 'add', object: stroke('a') });
    clock.nowMs = 600;
    expect(service.poll()).toBe(1);
    // A second edit lands while the first append is still pending.
    service.record({ kind: 'add', object: stroke('b') });

    let settled = false;
    const flushed = service.flush().then(() => {
      settled = true;
    });
    await settleMicrotasks();
    expect(sink.writes).toHaveLength(1);

    sink.releaseNext();
    await settleMicrotasks();
    // The flush must pick up the edit that missed the first snapshot.
    expect(sink.writes).toHaveLength(2);
    expect(settled).toBe(false);

    sink.releaseNext();
    await flushed;
    expect(service.persistedLsn()).toBe(2);
  });

  it('polls an edit recorded during an in-flight write once its debounce elapses', async () => {
    const { service, sink, clock } = gatedHarness();
    service.record({ kind: 'add', object: stroke('a') });
    clock.nowMs = 600;
    expect(service.poll()).toBe(1);
    service.record({ kind: 'add', object: stroke('b') });
    sink.releaseNext();
    await settleMicrotasks();

    // The first write's success must not clear the newer edit's debounce
    // timestamp, or the buffered edit would wait for an unrelated frame.
    clock.nowMs = 1200;
    expect(service.poll()).toBe(1);
    sink.releaseNext();
    await settleMicrotasks();
    expect(service.persistedLsn()).toBe(2);
  });

  it('does not start a second append when two flushes overlap', async () => {
    const { service, sink } = gatedHarness();
    service.record({ kind: 'add', object: stroke('a') });

    const first = service.flush();
    const second = service.flush();
    await settleMicrotasks();
    expect(sink.writes).toHaveLength(1);

    sink.releaseNext();
    await Promise.all([first, second]);
    expect(sink.writes).toHaveLength(1);
    expect(service.persistedLsn()).toBe(1);
  });

  it('stops retrying after a failed flush instead of spinning', async () => {
    const { service, sink } = gatedHarness();
    service.record({ kind: 'add', object: stroke('a') });

    const first = service.flush();
    await settleMicrotasks();
    sink.releaseNext('fail');
    await first;
    expect(service.lastFailure()).toBeDefined();

    // The records are back in the buffer for the next explicit flush; a flush
    // that has just failed must not immediately retry them in a loop.
    expect(service.isWriting()).toBe(false);
    expect(sink.writes).toHaveLength(1);
  });
});

describe('PersistenceService checkpoint trigger', () => {
  it('signals a checkpoint when the journal exceeds the byte budget', () => {
    const { service } = harness();
    // A big stroke pushes the estimate past a tiny budget.
    service.record({
      kind: 'add',
      object: {
        ...stroke('big'),
        geometry: {
          origin: { xWorld: 0, yWorld: 0 },
          xs: new Float32Array(5000),
          ys: new Float32Array(5000),
          pressure: null,
        },
      },
    });
    expect(service.needsCheckpoint(1000)).toBe(true);
  });

  it('signals a checkpoint when the record count exceeds the limit', () => {
    const { service } = harness();
    for (let index = 0; index < 5; index += 1) {
      service.record({ kind: 'add', object: stroke(`s${String(index)}`) });
    }
    expect(service.needsCheckpoint(1024 * 1024, 4)).toBe(true);
    expect(service.needsCheckpoint(1024 * 1024, 10)).toBe(false);
  });

  it('signals no checkpoint while the buffer is empty', () => {
    const { service } = harness();
    expect(service.needsCheckpoint(1, 1)).toBe(false);
  });
});

describe('PersistenceService absorbed checkpoints', () => {
  it('advances the LSN for edits a checkpoint absorbed', () => {
    const { service } = harness();
    service.record({ kind: 'add', object: stroke('a') });
    // The checkpoint absorbed two further edits without journaling them.
    service.markAbsorbed(2);
    expect(service.persistedLsn()).toBe(3);
    // The next journaled record sorts after the absorbed edits.
    service.record({ kind: 'add', object: stroke('b') });
    expect(service.persistedLsn()).toBe(3);
  });

  it('ignores a zero or negative absorbed count', () => {
    const { service } = harness({ initialLsn: 5 });
    service.markAbsorbed(0);
    service.markAbsorbed(-2);
    expect(service.persistedLsn()).toBe(5);
  });
});

describe('PersistenceService recovery notice', () => {
  it('records the number of replayed edits for a one-time notice', () => {
    const { service } = harness();
    service.noteRecovered(3);
    expect(service.takeRecoveryNotice()).toBe(3);
    // One-time: the second read is zero, so the notice does not nag.
    expect(service.takeRecoveryNotice()).toBe(0);
  });

  it('accumulates rather than overwrites across multiple notes', () => {
    const { service } = harness();
    service.noteRecovered(2);
    service.noteRecovered(1);
    expect(service.takeRecoveryNotice()).toBe(3);
  });
});

/** A stroke one point past the format's cap: the codec refuses it. */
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

describe('PersistenceService save failures', () => {
  it('reports a failed append and reports the recovery on the next write', async () => {
    const { service, sink } = harness();
    const seen: (SaveFailure | undefined)[] = [];
    service.subscribeSaveFailures((failure) => seen.push(failure));

    service.record({ kind: 'add', object: stroke('a') });
    sink.failNext = true;
    await service.flush();
    expect(service.lastFailure()?.code).toBe('STORAGE_IO_FAILED');

    await service.flush();
    expect(service.lastFailure()).toBeUndefined();
    expect(seen.map((failure) => failure?.code)).toEqual(['STORAGE_IO_FAILED', undefined]);
  });

  it('reports an unencodable edit instead of throwing out of the frame body', async () => {
    const { service, clock } = harness();
    service.record({ kind: 'add', object: oversizedStroke('oversized') });
    clock.nowMs = 1_000;

    // `poll` is called from the frame body: a rejection here is an unhandled one,
    // which is how the failure reached the debug panel instead of the user.
    expect(service.poll()).toBe(1);
    await settleMicrotasks();

    const failure = service.lastFailure();
    expect(failure?.code).toBe('PERSIST_ENCODE_FAILED');
    // The detail names the record for the log; the banner uses the code alone.
    expect(failure?.detail).toContain('record');
  });

  it('still saves the edits recorded after an unencodable one', async () => {
    const { service, sink } = harness();
    service.record({ kind: 'add', object: oversizedStroke('oversized') });
    service.record({ kind: 'add', object: stroke('after') });

    await service.flush();

    const written = sink.writes.flatMap((write) => decodeJournal(write.bytes).records);
    expect(written.map((record) => record.sequence)).toEqual([2]);
    expect(written[0]?.op.kind === 'add' ? written[0].op.object.id : '').toBe('after');
  });

  it('keeps the encode failure visible after a later successful write', async () => {
    const { service } = harness();
    service.record({ kind: 'add', object: oversizedStroke('oversized') });
    await service.flush();
    service.record({ kind: 'add', object: stroke('after') });
    await service.flush();

    // The dropped edit is lost for good; a clean write must not hide that.
    expect(service.lastFailure()?.code).toBe('PERSIST_ENCODE_FAILED');
  });

  it('reports a checkpoint failure to the same subscribers', () => {
    const { service } = harness();
    const seen: (SaveFailure | undefined)[] = [];
    service.subscribeSaveFailures((failure) => seen.push(failure));

    service.noteCheckpointFailure(new Error('disk full'));

    expect(seen.map((failure) => failure?.code)).toEqual(['STORAGE_IO_FAILED']);
    expect(service.lastFailure()?.detail).toBe('disk full');
  });

  it('drops every listener on dispose of the subscription', () => {
    const { service } = harness();
    const seen: (SaveFailure | undefined)[] = [];
    const detach = service.subscribeSaveFailures((failure) => seen.push(failure));
    detach();
    service.noteCheckpointFailure(new Error('disk full'));
    expect(seen).toHaveLength(0);
  });
});

describe('PersistenceService after a lost edit', () => {
  it('still drains edits recorded while the next write was in flight', async () => {
    // The lost edit must not turn into a second, silent stall: the flush loop
    // stops for a *failed write*, not for a record the codec dropped.
    const sink = new GatedSink();
    const clock = { nowMs: 0 };
    const service = new PersistenceService({
      sink,
      journal: new JournalBuffer(0),
      now: () => clock.nowMs,
    });
    service.record({ kind: 'add', object: oversizedStroke('oversized') });
    service.record({ kind: 'add', object: stroke('first') });

    const flush = service.flush();
    await settleMicrotasks();
    service.record({ kind: 'add', object: stroke('during') });
    sink.releaseNext();
    await settleMicrotasks();
    sink.releaseNext();
    await flush;

    const written = sink.writes.flatMap((write) => decodeJournal(write.bytes).records);
    expect(written.map((record) => record.sequence)).toEqual([2, 3]);
    expect(service.lastFailure()?.code).toBe('PERSIST_ENCODE_FAILED');
  });
});
