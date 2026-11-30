import { describe, expect, it } from 'vite-plus/test';
import { createPersistence } from './persistence.ts';
import { DEFAULT_STYLE_ID, SceneStore, StyleTable, layerId, objectId } from '../scene/index.ts';
import type { PenStroke } from '../scene/index.ts';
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

/** The narrow I/O surface persistence needs, memory-backed. */
class MemoryIo implements IoClient {
  readonly files = new Map<string, Uint8Array>();
  appendCalls = 0;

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
    this.appendCalls += 1;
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

describe('createPersistence', () => {
  it('journals a committed stroke through the store observer', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    const clock = { nowMs: 0 };
    const persistence = createPersistence({
      document: doc,
      store,
      now: () => clock.nowMs,
    });
    store.add(stroke('a'));
    clock.nowMs = 1000;
    expect(persistence.poll()).toBe(1);
    await persistence.whenIdle();
    expect(doc.persistedLsn()).toBe(1);
  });

  it('journals an undo as a remove, so history survives a reload', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    const clock = { nowMs: 0 };
    const persistence = createPersistence({ document: doc, store, now: () => clock.nowMs });
    store.add(stroke('a'));
    store.remove(objectId('a'));
    clock.nowMs = 1000;
    persistence.poll();
    await persistence.whenIdle();
    expect(doc.persistedLsn()).toBe(2);
  });

  it('does not journal a load, because the observer is attached after create', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    store.add(stroke('a'));
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    const clock = { nowMs: 0 };
    createPersistence({ document: doc, store, now: () => clock.nowMs });
    // Creating the file did not go through the store observer, so nothing is
    // pending and a poll writes nothing.
    expect(doc.persistedLsn()).toBe(0);
  });

  it('flushes pending edits on demand for a lifecycle save', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    const clock = { nowMs: 0 };
    const persistence = createPersistence({ document: doc, store, now: () => clock.nowMs });
    store.add(stroke('a'));
    await persistence.flush();
    expect(doc.persistedLsn()).toBe(1);
  });

  it('exposes a recovered-edit count for the open path to surface once', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    const persistence = createPersistence({
      document: doc,
      store,
      now: () => 0,
      recoveredEdits: 3,
    });
    expect(persistence.takeRecoveryNotice()).toBe(3);
    expect(persistence.takeRecoveryNotice()).toBe(0);
  });

  it('detaches the store observer on dispose', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    const persistence = createPersistence({ document: doc, store, now: () => 0 });
    persistence.dispose();
    store.add(stroke('a'));
    await persistence.flush();
    expect(doc.persistedLsn()).toBe(0);
  });
});
