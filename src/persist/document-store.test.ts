import { describe, expect, it } from 'vite-plus/test';
import { DocumentStore } from './document-store.ts';
import type { IoClient } from './io/client.ts';
import { parseContainer } from './format/container.ts';
import { encodeJournalRecords } from './format/journal.ts';
import { DEFAULT_STYLE_ID, SceneStore, StyleTable, layerId, objectId } from '../scene/index.ts';
import type { PenStroke } from '../scene/index.ts';
import { loadSceneFromContainer } from './snapshot.ts';

/** A memory-backed IoClient, so the store's file protocol is tested without OPFS. */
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

  async writeAt(document: { name: string }, offset: number, bytes: Uint8Array): Promise<number> {
    const current = this.file(document.name).slice();
    const next = new Uint8Array(Math.max(current.byteLength, offset + bytes.byteLength));
    next.set(current);
    next.set(bytes, offset);
    this.files.set(document.name, next);
    return next.byteLength;
  }

  async truncate(document: { name: string }, length: number): Promise<number> {
    const next = new Uint8Array(length);
    next.set(this.file(document.name).subarray(0, length));
    this.files.set(document.name, next);
    return next.byteLength;
  }

  async close(): Promise<void> {
    // Nothing to release.
  }

  async exists(document: { name: string }): Promise<boolean> {
    return this.files.has(document.name);
  }

  async delete(document: { name: string }): Promise<void> {
    this.files.delete(document.name);
  }

  async list(): Promise<readonly string[]> {
    return [...this.files.keys()].sort();
  }

  async persist(): Promise<boolean> {
    return true;
  }

  async estimate(): Promise<{ usageBytes: number; quotaBytes: number }> {
    return { usageBytes: 0, quotaBytes: 0 };
  }

  dispose(): void {
    // Nothing to release.
  }
}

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
  store.add(stroke('a'));
  return { store, styles };
}

describe('DocumentStore.create', () => {
  it('writes a complete checkpoint container', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    const bytes = io.files.get('doc.srfn');
    expect(bytes).toBeDefined();
    if (bytes === undefined) {
      return;
    }
    const parsed = parseContainer(bytes);
    expect(parsed.documentId).toBe('doc');
    expect(parsed.objects).toHaveLength(1);
    expect(doc.persistedLsn()).toBe(0);
  });
});

describe('DocumentStore.appendJournal', () => {
  it('appends records to EOF and grows the file', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    const before = io.files.get('doc.srfn')?.byteLength ?? 0;
    const bytes = encodeJournalRecords([{ sequence: 1, op: { kind: 'add', object: stroke('b') } }]);
    await doc.appendJournal(bytes, 1);
    expect(doc.persistedLsn()).toBe(1);
    expect((io.files.get('doc.srfn')?.byteLength ?? 0) - before).toBe(bytes.byteLength);
  });

  it('truncates a torn journal back to the last good record on open', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    const good = encodeJournalRecords([{ sequence: 1, op: { kind: 'add', object: stroke('b') } }]);
    await doc.appendJournal(good, 1);
    // Simulate a torn append: half a record lands at EOF.
    const partial = new Uint8Array(good.byteLength);
    partial.set(good.subarray(0, 6));
    await io.append({ name: 'doc.srfn' }, partial);

    const loaded = await DocumentStore.open({ io, name: 'doc.srfn' });
    expect(loaded.parsed.records).toHaveLength(1);
    // Opening must repair the file so the next append follows the intact region.
    // `journalStart` is the offset of the first *new* record, i.e. the intact
    // end, so after the repair the file ends exactly there.
    const sizeAfterOpen = io.files.get('doc.srfn')?.byteLength ?? 0;
    expect(sizeAfterOpen).toBe(loaded.journalStart);
    expect(loaded.lastAppliedLsn).toBe(1);
  });
});

describe('DocumentStore.open', () => {
  it('returns the parsed scene and the LSN to resume from', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    await doc.appendJournal(
      encodeJournalRecords([{ sequence: 1, op: { kind: 'remove', id: objectId('a') } }]),
      1,
    );
    const loaded = await DocumentStore.open({ io, name: 'doc.srfn' });
    const sceneState = loadSceneFromContainer(loaded.parsed);
    expect(loaded.lastAppliedLsn).toBe(1);
    expect(sceneState.store.count()).toBe(0);
  });
});

describe('DocumentStore.checkpoint', () => {
  it('rewrites the file compactly and drops the journal', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    await doc.appendJournal(
      encodeJournalRecords([{ sequence: 1, op: { kind: 'remove', id: objectId('a') } }]),
      1,
    );
    // Compact the current scene (which no longer holds 'a') at LSN 1.
    await doc.checkpoint({ store: new SceneStore(), styles, checkpointLsn: 1 });
    const bytes = io.files.get('doc.srfn');
    expect(bytes).toBeDefined();
    if (bytes === undefined) {
      return;
    }
    const parsed = parseContainer(bytes);
    expect(parsed.records).toHaveLength(0);
    expect(parsed.checkpointLsn).toBe(1);
    expect(parsed.objects).toHaveLength(0);
  });

  it('writes the checkpoint via a temp file, so a crash mid-write leaves the old file intact', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const doc = await DocumentStore.create({
      io,
      documentId: 'doc',
      name: 'doc.srfn',
      store,
      styles,
    });
    const before = Array.from(io.files.get('doc.srfn') ?? []);
    // Make the temp rename fail by deleting the temp file between write and rename.
    const originalAppend = io.append.bind(io);
    let tempWritten = false;
    io.append = async (document, bytes) => {
      if (document.name.endsWith('.tmp')) {
        tempWritten = true;
        // Drop the temp file to simulate an interrupted checkpoint.
        io.files.delete(document.name);
        return 0;
      }
      return originalAppend(document, bytes);
    };
    await expect(doc.checkpoint({ store, styles, checkpointLsn: 0 })).rejects.toThrow(/no file/);
    expect(tempWritten).toBe(true);
    expect(Array.from(io.files.get('doc.srfn') ?? [])).toEqual(before);
  });
});
