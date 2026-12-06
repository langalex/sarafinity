import { describe, expect, it } from 'vite-plus/test';
import { readFileSync } from 'node:fs';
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
import { DocumentStore, FORMAT_VERSION, parseContainer } from '../persist/index.ts';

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

class MemoryIo implements IoClient {
  readonly files = new Map<string, Uint8Array>();
  disposed = false;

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
  dispose(): void {
    this.disposed = true;
  }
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

  it('leaves a caller-supplied I/O client open so the app can share it', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const attached = await attachDocument({ io, store, styles, now: () => 0 });

    attached?.dispose();

    expect(io.disposed).toBe(false);
  });

  it('keeps the manifest document id when the caller labels the file differently', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    await DocumentStore.create({
      io,
      documentId: 'file-id',
      name: 'default.srfn',
      store: new SceneStore(),
      styles,
    });

    const attached = await attachDocument({
      io,
      store,
      styles,
      now: () => 0,
      documentId: 'catalog-id',
    });
    const secondStyle = styles.intern({
      colorHex: '#AA0000',
      opacity: 1,
      widthWorld: 3,
      blend: 'source-over',
      preset: 'ink',
    });
    store.add({ ...stroke('later'), styleId: secondStyle });
    await attached?.persistence.flush();

    const bytes = io.files.get('default.srfn');
    if (bytes === undefined) {
      throw new Error('document file missing');
    }
    expect(parseContainer(bytes).documentId).toBe('file-id');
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

  it('adopts the document style table so a loaded stroke keeps its colour and width', async () => {
    const io = new MemoryIo();
    // The live table already holds the style the session interned at boot (the
    // fresh-install black ink). The document's row 1 is something else, so the
    // live id 1 must not be treated as the document's id 1.
    const { store, styles } = scene();
    const documentStyles = new StyleTable();
    const blue = documentStyles.intern({
      colorHex: '#2B6CB0',
      opacity: 0.4,
      widthWorld: 12,
      blend: 'multiply',
      preset: 'marker',
    });
    const seeded = new SceneStore();
    const persisted = { ...stroke('persisted'), styleId: blue };
    seeded.add(persisted);
    await DocumentStore.create({
      io,
      documentId: 'sarafinity-default',
      name: 'default.srfn',
      store: seeded,
      styles: documentStyles,
    });

    await attachDocument({ io, store, styles, now: () => 0 });

    const loadedStroke = store.get(objectId('persisted'));
    expect(loadedStroke).toBeDefined();
    // The stroke must resolve through the *live* table the rasterizer uses to
    // the document's row, not to the boot-time row that happens to share id 1.
    const resolved = loadedStroke === undefined ? undefined : styles.get(loadedStroke.styleId);
    expect(resolved?.colorHex).toBe('#2B6CB0');
    expect(resolved?.widthWorld).toBe(12);
    expect(resolved?.preset).toBe('marker');
  });

  it('adopts every document style, so a stroke referencing a later row is not blank', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();
    const documentStyles = new StyleTable();
    documentStyles.intern({
      colorHex: '#1A1A1A',
      opacity: 1,
      widthWorld: 3,
      blend: 'source-over',
      preset: 'ink',
    });
    // The second row is the one the live table has no room for; without adopting
    // it, `styles.get` returns undefined and the rasterizer draws nothing.
    const red = documentStyles.intern({
      colorHex: '#C53030',
      opacity: 0.9,
      widthWorld: 5,
      blend: 'source-over',
      preset: 'pencil',
    });
    const seeded = new SceneStore();
    seeded.add({ ...stroke('first'), styleId: 1 });
    seeded.add({ ...stroke('second'), styleId: red });
    await DocumentStore.create({
      io,
      documentId: 'sarafinity-default',
      name: 'default.srfn',
      store: seeded,
      styles: documentStyles,
    });

    await attachDocument({ io, store, styles, now: () => 0 });

    const second = store.get(objectId('second'));
    expect(second).toBeDefined();
    const resolved = second === undefined ? undefined : styles.get(second.styleId);
    expect(resolved?.colorHex).toBe('#C53030');
    expect(resolved?.preset).toBe('pencil');
  });

  it('reuses a live row by value when the document row matches it', async () => {
    const io = new MemoryIo();
    // Boot interned `#1A1A1A` ink at 3 world units; the document's row 1 is the
    // same value. Remapping must dedupe rather than add a duplicate row.
    const { store, styles } = scene();
    const documentStyles = new StyleTable();
    documentStyles.intern({
      colorHex: '#1A1A1A',
      opacity: 1,
      widthWorld: 3,
      blend: 'source-over',
      preset: 'ink',
    });
    const seeded = new SceneStore();
    seeded.add(stroke('persisted'));
    await DocumentStore.create({
      io,
      documentId: 'sarafinity-default',
      name: 'default.srfn',
      store: seeded,
      styles: documentStyles,
    });

    await attachDocument({ io, store, styles, now: () => 0 });

    expect(styles.size()).toBe(1);
    expect(store.get(objectId('persisted'))?.styleId).toBe(DEFAULT_STYLE_ID);
  });

  it('rewrites a v1 document as the current version on open, before autosave attaches', async () => {
    // ADR 0012: the journal writer emits the current version, so appending to a
    // v1 file would leave it self-inconsistent. The open path checkpoints first;
    // the stroke must survive the rewrite with its absolute coordinates intact.
    // The fixture is a real v1 container: one checkpoint stroke at 1e6 and one
    // journal stroke at world 50.
    const io = new MemoryIo();
    const fixture = readFileSync(
      new URL('../persist/format/fixtures/v1-container.bin', import.meta.url),
    );
    io.files.set('default.srfn', new Uint8Array(fixture));
    const { store, styles } = scene();

    const attached = await attachDocument({ io, store, styles, now: () => 0 });

    const rewritten = io.files.get('default.srfn');
    if (rewritten === undefined) {
      throw new Error('expected the document to remain on disk');
    }
    const parsed = parseContainer(rewritten);
    expect(parsed.header.version).toBe(FORMAT_VERSION);
    // Every object, checkpoint and journal alike, survives the rewrite.
    expect(parsed.objects.map((object) => object.id).sort()).toEqual([
      'stroke-checkpoint',
      'stroke-journal',
    ]);
    expect(parsed.records).toHaveLength(0);
    // The migrated stroke keeps its absolute coordinates (v1's implicit origin
    // is zero). The rewrite writes it as a valid v2 record; it is not rebased,
    // because its stored precision is whatever v1 gave it and rebasing cannot
    // recover lost bits (ADR 0012).
    const legacy = store.get(objectId('stroke-checkpoint'));
    if (legacy?.kind !== 'pen') {
      throw new Error('expected the legacy stroke to load');
    }
    expect(legacy.geometry.xs[0]).toBeCloseTo(1_000_000, 3);
    expect(attached?.recoveredEdits).toBe(1);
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
