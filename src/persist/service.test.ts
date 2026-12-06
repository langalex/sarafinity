import { describe, expect, it } from 'vite-plus/test';
import { PersistenceService } from './service.ts';
import type { PersistenceSink, SinkWrite } from './service.ts';
import { JournalBuffer } from './journal/journal-buffer.ts';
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
    expect(service.lastError()).toBeDefined();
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
