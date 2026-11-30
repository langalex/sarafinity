import { describe, expect, it } from 'vite-plus/test';
import { attachDocument } from './document-session.ts';
import {
  DEFAULT_STYLE_ID,
  SceneStore,
  StyleTable,
  layerId,
  objectId,
  type PenStroke,
} from '../scene/index.ts';
import type { IoClient } from '../persist/index.ts';
import { DocumentStore } from '../persist/index.ts';

function stroke(id: string): PenStroke {
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId('base'),
    z: 0,
    bbox: { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 },
    styleId: DEFAULT_STYLE_ID,
    seed: 0,
    geometry: { xs: new Float32Array([0, 10]), ys: new Float32Array([0, 10]), pressure: null },
  };
}

class MemoryIo implements IoClient {
  readonly files = new Map<string, Uint8Array>();

  private file(name: string): Uint8Array {
    const bytes = this.files.get(name);
    if (bytes === undefined) {
      throw new Error(`no file ${name}`);
    }
    return bytes;
  }
  async open(document: { name: string }): Promise<number> {
    if (!this.files.has(document.name)) {
      this.files.set(document.name, new Uint8Array(0));
    }
    return this.file(document.name).byteLength;
  }
  async read(document: { name: string }, offset: number, length: number): Promise<Uint8Array> {
    return this.file(document.name).slice(offset, offset + length);
  }
  async append(document: { name: string }, bytes: Uint8Array): Promise<number> {
    const current = this.files.get(document.name) ?? new Uint8Array(0);
    const next = new Uint8Array(current.byteLength + bytes.byteLength);
    next.set(current);
    next.set(bytes, current.byteLength);
    this.files.set(document.name, next);
    return next.byteLength;
  }
  async writeAt(): Promise<number> {
    return 0;
  }
  async truncate(document: { name: string }, length: number): Promise<number> {
    const next = new Uint8Array(length);
    next.set(this.file(document.name).subarray(0, length));
    this.files.set(document.name, next);
    return next.byteLength;
  }
  async close(): Promise<void> {}
  async exists(document: { name: string }): Promise<boolean> {
    return this.files.has(document.name);
  }
  async delete(document: { name: string }): Promise<void> {
    this.files.delete(document.name);
  }
  async list(): Promise<readonly string[]> {
    return [...this.files.keys()];
  }
  async persist(): Promise<boolean> {
    return true;
  }
  async estimate(): Promise<{ usageBytes: number; quotaBytes: number }> {
    return { usageBytes: 0, quotaBytes: 0 };
  }
  dispose(): void {}
}

function scene(): { store: SceneStore; styles: StyleTable } {
  const store = new SceneStore();
  const styles = new StyleTable();
  styles.intern({
    colorHex: '#1A1A1A',
    opacity: 1,
    widthWorld: 3,
    blend: 'source-over',
    preset: 'ink',
  });
  return { store, styles };
}

describe('attachDocument', () => {
  it('creates an empty document when none exists and attaches autosave', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const attached = await attachDocument({ io, store, styles, now: () => 0 });
    expect(attached).toBeDefined();
    expect(io.files.has('default.srfn')).toBe(true);
    attached?.dispose();
  });

  it('loads an existing document into the live store', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const seeded = new SceneStore();
    seeded.add(stroke('persisted'));
    await DocumentStore.create({
      io,
      documentId: 'sarafinity-default',
      name: 'default.srfn',
      store: seeded,
      styles,
    });

    const attached = await attachDocument({ io, store, styles, now: () => 0 });
    expect(store.get(objectId('persisted'))?.id).toBe('persisted');
    expect(attached?.recoveredEdits).toBe(0);
    attached?.dispose();
  });

  it('keeps strokes drawn during the async open, without wiping them', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const seeded = new SceneStore();
    seeded.add(stroke('persisted'));
    await DocumentStore.create({
      io,
      documentId: 'sarafinity-default',
      name: 'default.srfn',
      store: seeded,
      styles,
    });
    // A stroke the user drew while the open was in flight.
    store.add(stroke('drawn-during-open'));

    const attached = await attachDocument({ io, store, styles, now: () => 0 });
    expect(store.get(objectId('persisted'))?.id).toBe('persisted');
    expect(store.get(objectId('drawn-during-open'))?.id).toBe('drawn-during-open');
    attached?.dispose();
  });

  it('surfaces the recovered-edit count from the replayed journal', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'sarafinity-default',
      name: 'default.srfn',
      store,
      styles,
    });
    const { encodeJournalRecords } = await import('../persist/index.ts');
    await doc.appendJournal(
      encodeJournalRecords([{ sequence: 1, op: { kind: 'add', object: stroke('recovered') } }]),
      1,
    );

    const fresh = scene();
    const attached = await attachDocument({
      io,
      store: fresh.store,
      styles: fresh.styles,
      now: () => 0,
    });
    expect(attached?.recoveredEdits).toBe(1);
    expect(attached?.persistence.takeRecoveryNotice()).toBe(1);
    attached?.dispose();
  });

  it('returns undefined when the worker cannot start', async () => {
    const { store, styles } = scene();
    // No `io` is supplied and the node environment has no `Worker` constructor,
    // so `startIoWorker` folds the failure into `undefined`: the app runs an
    // unsaved session rather than crashing at boot.
    const attached = await attachDocument({ store, styles, now: () => 0 });
    expect(attached).toBeUndefined();
  });
});
