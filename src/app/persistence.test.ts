import { describe, expect, it } from 'vite-plus/test';
import { createPersistence } from './persistence.ts';
import { DEFAULT_STYLE_ID, SceneStore, StyleTable, layerId, objectId } from '../scene/index.ts';
import type { PenStroke } from '../scene/index.ts';
import type { IoClient } from '../persist/index.ts';
import { DocumentStore, loadSceneFromContainer } from '../persist/index.ts';

function stroke(id: string): PenStroke {
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId('base'),
    z: 0,
    bbox: { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 },
    styleId: DEFAULT_STYLE_ID,
    seed: 0,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([0, 10]),
      ys: new Float32Array([0, 10]),
      pressure: null,
    },
  };
}

/** The narrow I/O surface persistence needs, memory-backed. */
class MemoryIo implements IoClient {
  readonly files = new Map<string, Uint8Array>();
  appendCalls = 0;
  /** When true, the next `open` rejects, which is how a checkpoint starts. */
  failNextOpen = false;

  private file(name: string): Uint8Array {
    const bytes = this.files.get(name);
    if (bytes === undefined) {
      throw new Error(`no file ${name}`);
    }
    return bytes;
  }

  async open(document: { name: string }): Promise<number> {
    if (this.failNextOpen) {
      this.failNextOpen = false;
      throw new Error('storage unavailable');
    }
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

describe('createPersistence style checkpoint', () => {
  /** A stroke at an explicit style id, so a test controls the manifest gap. */
  function styledStroke(id: string, styleId: number): PenStroke {
    return { ...stroke(id), styleId };
  }

  it('checkpoints a stroke whose style row the manifest does not hold', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    // A second row appears in the live table after the file was written. The
    // file's manifest still holds one row, which is what the guard must compare
    // against — comparing with the live size would call this row manifested.
    const manifestStyleCount = styles.size();
    const blue = styles.intern({
      colorHex: '#2B6CB0',
      opacity: 0.4,
      widthWorld: 12,
      blend: 'multiply',
      preset: 'marker',
    });
    const persistence = createPersistence({
      document: doc,
      store,
      styles,
      manifestStyleCount,
      now: () => 0,
    });

    store.add(styledStroke('blue', blue));
    await persistence.flush();
    await persistence.whenIdle();

    // Re-open the file the way boot does and resolve the stroke through the
    // loaded table: the row must be in the manifest, or the ink would paint in
    // the wrong colour (or not at all).
    const reopened = await DocumentStore.open({ io, name: 'doc.srfn' });
    const loaded = loadSceneFromContainer(reopened.parsed);
    const recovered = loaded.store.get(objectId('blue'));
    expect(recovered).toBeDefined();
    const spec = loaded.styles.get(recovered?.styleId ?? -1);
    expect(spec?.colorHex).toBe('#2B6CB0');
    expect(spec?.widthWorld).toBe(12);
    expect(spec?.preset).toBe('marker');
  });

  it('keeps a journaled stroke of a known style out of the checkpoint lane', async () => {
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
      styles,
      now: () => clock.nowMs,
    });
    // Style 1 is in the manifest, so this is an ordinary journal append, not a
    // checkpoint: the persisted LSN advances only through the journal path.
    store.add(stroke('a'));
    clock.nowMs = 1000;
    expect(persistence.poll()).toBe(1);
    await persistence.whenIdle();
    expect(doc.persistedLsn()).toBe(1);
  });

  it('retries the withheld ops after a failed checkpoint instead of losing them', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    const manifestStyleCount = styles.size();
    const blue = styles.intern({
      colorHex: '#2B6CB0',
      opacity: 0.4,
      widthWorld: 12,
      blend: 'multiply',
      preset: 'marker',
    });
    const persistence = createPersistence({
      document: doc,
      store,
      styles,
      manifestStyleCount,
      now: () => 0,
    });
    store.add(styledStroke('blue', blue));
    // The checkpoint's first I/O fails; the withheld op must survive it. The
    // failure is reported to the caller that asked for the flush (the lifecycle
    // save path logs it) as well as to the save-indicator error state.
    io.failNextOpen = true;
    await expect(persistence.flush()).rejects.toThrow(/storage unavailable/);
    expect(persistence.lastFailure()).toEqual({
      code: 'STORAGE_IO_FAILED',
      detail: 'storage unavailable',
    });
    // A retry reaches disk, and the file resolves the stroke's style row.
    await persistence.flush();
    await persistence.whenIdle();
    const reopened = await DocumentStore.open({ io, name: 'doc.srfn' });
    const loaded = loadSceneFromContainer(reopened.parsed);
    const recovered = loaded.store.get(objectId('blue'));
    expect(loaded.styles.get(recovered?.styleId ?? -1)?.colorHex).toBe('#2B6CB0');
  });

  it('resolves whenIdle after a checkpoint fails, recording the error instead', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    const manifestStyleCount = styles.size();
    const blue = styles.intern({
      colorHex: '#2B6CB0',
      opacity: 0.4,
      widthWorld: 12,
      blend: 'multiply',
      preset: 'marker',
    });
    const clock = { nowMs: 0 };
    const persistence = createPersistence({
      document: doc,
      store,
      styles,
      manifestStyleCount,
      now: () => clock.nowMs,
    });
    store.add(styledStroke('blue', blue));
    clock.nowMs = 1000;
    io.failNextOpen = true;
    // The frame body starts the checkpoint without awaiting it. A teardown then
    // waits for idle: the checkpoint's rejection is already recorded for the save
    // indicator, so idle must not rethrow it and abort the close/navigation.
    expect(persistence.poll()).toBe(1);
    await expect(persistence.whenIdle()).resolves.toBeUndefined();
    expect(persistence.lastFailure()?.detail).toBe('storage unavailable');
    expect(persistence.isWriting()).toBe(false);
  });

  it('waits for the debounce before starting a style checkpoint', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    const manifestStyleCount = styles.size();
    const blue = styles.intern({
      colorHex: '#2B6CB0',
      opacity: 0.4,
      widthWorld: 12,
      blend: 'multiply',
      preset: 'marker',
    });
    const clock = { nowMs: 0 };
    const persistence = createPersistence({
      document: doc,
      store,
      styles,
      manifestStyleCount,
      now: () => clock.nowMs,
    });
    store.add(styledStroke('blue', blue));
    // A checkpoint is idle work (plan §9.5): the frame right after a colour
    // change must not pay for a full compaction.
    expect(persistence.poll()).toBe(0);
    expect(persistence.isWriting()).toBe(false);
    clock.nowMs = 1000;
    // `poll` starts the checkpoint without awaiting it, exactly as the frame
    // body does; the handle must then report writing until it has settled.
    expect(persistence.poll()).toBe(1);
    await persistence.whenIdle();
    expect(persistence.isWriting()).toBe(false);
  });
});
