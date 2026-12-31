import { describe, expect, it } from 'vite-plus/test';
import { attachDrawingPersistence } from './drawing-persistence.ts';
import { fitOpenView } from './open-view.ts';
import { worldToScreen } from '../camera/index.ts';
import type { AppState } from './app-boot.ts';
import {
  DEFAULT_STYLE_ID,
  SceneStore,
  StyleTable,
  layerId,
  objectId,
  type PenStroke,
} from '../scene/index.ts';
import type { IoClient } from '../persist/index.ts';
import type { WorldRect } from '../shared/index.ts';
import {
  CATALOG_FILE_NAME,
  DocumentCatalog,
  DocumentStore,
  StorageAccessError,
  parseCatalog,
} from '../persist/index.ts';

/** The narrow I/O surface boot and the catalog use, memory-backed. */
class MemoryIo implements IoClient {
  readonly files = new Map<string, Uint8Array>();
  /** File names whose next append rejects, to simulate a full disk. */
  readonly failingAppends = new Set<string>();
  /** When set, `exists` rejects with it, so boot cannot open a document. */
  failingExists: StorageAccessError | undefined;
  /** File names whose next append waits for the test to release it. */
  readonly appendGates = new Map<string, Promise<void>>();
  /** File names the app explicitly released. */
  readonly closed = new Set<string>();
  disposed = false;

  private bytes(name: string): Uint8Array {
    const value = this.files.get(name);
    if (value === undefined) {
      throw new Error(`no file ${name}`);
    }
    return value;
  }

  async open(document: { name: string }): Promise<number> {
    if (!this.files.has(document.name)) {
      this.files.set(document.name, new Uint8Array(0));
    }
    return this.bytes(document.name).byteLength;
  }

  async read(document: { name: string }, offset: number, length: number): Promise<Uint8Array> {
    return this.bytes(document.name).slice(offset, offset + length);
  }

  async append(document: { name: string }, bytes: Uint8Array): Promise<number> {
    const gate = this.appendGates.get(document.name);
    if (gate !== undefined) {
      this.appendGates.delete(document.name);
      await gate;
    }
    if (this.failingAppends.has(document.name)) {
      throw new Error(`disk full writing ${document.name}`);
    }
    const current = this.files.get(document.name) ?? new Uint8Array(0);
    const next = new Uint8Array(current.byteLength + bytes.byteLength);
    next.set(current);
    next.set(bytes, current.byteLength);
    this.files.set(document.name, next);
    return next.byteLength;
  }

  async writeAt(document: { name: string }, offset: number, bytes: Uint8Array): Promise<number> {
    const current = (this.files.get(document.name) ?? new Uint8Array(0)).slice();
    const next = new Uint8Array(Math.max(current.byteLength, offset + bytes.byteLength));
    next.set(current);
    next.set(bytes, offset);
    this.files.set(document.name, next);
    return next.byteLength;
  }

  async truncate(document: { name: string }, length: number): Promise<number> {
    const next = new Uint8Array(length);
    next.set((this.files.get(document.name) ?? new Uint8Array(0)).subarray(0, length));
    this.files.set(document.name, next);
    return next.byteLength;
  }

  async close(document: { name: string }): Promise<void> {
    this.closed.add(document.name);
  }

  async exists(document: { name: string }): Promise<boolean> {
    if (this.failingExists !== undefined) {
      throw this.failingExists;
    }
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

const STYLE = {
  colorHex: '#1A1A1A',
  opacity: 1,
  widthWorld: 3,
  blend: 'source-over',
  preset: 'ink',
} as const;

function scene(): {
  readonly store: SceneStore;
  readonly styles: StyleTable;
  readonly invalidated: WorldRect[];
  invalidateWorld(rect: WorldRect): void;
} {
  const store = new SceneStore();
  const styles = new StyleTable();
  styles.intern(STYLE);
  const invalidated: WorldRect[] = [];
  return {
    store,
    styles,
    invalidated,
    invalidateWorld: (rect) => {
      invalidated.push(rect);
    },
  };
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

/** Creates a real document and its catalog row, so boot can select it. */
async function seedDocument(io: MemoryIo, id: string): Promise<void> {
  const store = new SceneStore();
  const styles = new StyleTable();
  styles.intern(STYLE);
  const name = `${id}.srfn`;
  await DocumentStore.create({ io, documentId: id, name, store, styles });
  await new DocumentCatalog({ io, now: () => 1 }).create({ id, name, createdAtMs: 1 });
}

/** Creates a document holding one stroke with the given footprint. */
async function seedDocumentWithStroke(io: MemoryIo, id: string, bbox: WorldRect): Promise<void> {
  const store = new SceneStore();
  const styles = new StyleTable();
  styles.intern(STYLE);
  store.add({ ...stroke(`${id}-stroke`), bbox });
  const name = `${id}.srfn`;
  await DocumentStore.create({ io, documentId: id, name, store, styles });
  await new DocumentCatalog({ io, now: () => 1 }).create({ id, name, createdAtMs: 1 });
}

function readCatalog(io: MemoryIo) {
  const bytes = io.files.get(CATALOG_FILE_NAME);
  if (bytes === undefined) {
    return [];
  }
  return parseCatalog(bytes)?.documents ?? [];
}

/** Lets every pending microtask run, without a wall-clock wait. */
async function settleMicrotasks(turns = 8): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    await Promise.resolve();
  }
}

describe('attachDrawingPersistence', () => {
  it('opens the requested document and stores a preview before the gallery', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'doc-a');
    const drawing = scene();
    const frames: number[] = [];
    let renders = 0;

    const handle = attachDrawingPersistence({
      drawing,
      scheduler: { requestFrame: () => frames.push(1) },
      io,
      requestedDocumentId: 'doc-a',
      now: () => 0,
      wallClock: () => 500,
      renderPreview: () => {
        renders += 1;
        return 'data:image/jpeg;base64,PREVIEW';
      },
    });

    expect(await handle.prepareForGallery()).toBe(true);

    expect(frames).toHaveLength(1);
    expect(renders).toBe(1);
    const row = readCatalog(io).find((entry) => entry.id === 'doc-a');
    expect(row?.previewDataUrl).toBe('data:image/jpeg;base64,PREVIEW');
    expect(row?.lastAccessedAtMs).toBe(500);
    handle.dispose();
  });

  it('keeps the previous preview when rendering fails and still allows navigation', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'doc-a');
    await new DocumentCatalog({ io, now: () => 2 }).setPreview(
      'doc-a',
      'data:image/jpeg;base64,OLD',
    );
    const drawing = scene();

    const handle = attachDrawingPersistence({
      drawing,
      scheduler: { requestFrame: () => undefined },
      io,
      requestedDocumentId: 'doc-a',
      now: () => 0,
      wallClock: () => 500,
      renderPreview: () => {
        throw new Error('no 2d context');
      },
    });

    expect(await handle.prepareForGallery()).toBe(true);

    expect(readCatalog(io)[0]?.previewDataUrl).toBe('data:image/jpeg;base64,OLD');
    handle.dispose();
  });

  it('reports a failed journal flush and leaves the preview untouched', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'doc-a');
    const drawing = scene();
    let renders = 0;

    const handle = attachDrawingPersistence({
      drawing,
      scheduler: { requestFrame: () => undefined },
      io,
      requestedDocumentId: 'doc-a',
      now: () => 0,
      wallClock: () => 500,
      renderPreview: () => {
        renders += 1;
        return 'data:image/jpeg;base64,FIRST';
      },
    });

    expect(await handle.prepareForGallery()).toBe(true);
    drawing.store.add(stroke('after-first-save'));
    io.failingAppends.add('doc-a.srfn');

    expect(await handle.prepareForGallery()).toBe(false);

    expect(renders).toBe(1);
    expect(readCatalog(io)[0]?.previewDataUrl).toBe('data:image/jpeg;base64,FIRST');
    handle.dispose();
  });

  it('surfaces the loaded content footprint for rasterization', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'doc-a');
    const drawing = scene();

    const handle = attachDrawingPersistence({
      drawing,
      scheduler: { requestFrame: () => undefined },
      io,
      requestedDocumentId: 'doc-a',
      now: () => 0,
      wallClock: () => 500,
      renderPreview: () => 'data:image/jpeg;base64,PREVIEW',
    });

    await handle.prepareForGallery();

    expect(drawing.invalidated).toHaveLength(1);
    handle.dispose();
  });

  it('fits the open view to loaded content before queuing its tiles', async () => {
    const io = new MemoryIo();
    const content: WorldRect = {
      minXWorld: 4000,
      minYWorld: 2000,
      maxXWorld: 6000,
      maxYWorld: 4000,
    };
    await seedDocumentWithStroke(io, 'doc-a', content);
    const drawing = scene();
    const state: AppState = {
      camera: {
        centerWorldX: 0,
        centerWorldY: 0,
        zoom: 1,
        viewportWidthPx: 1000,
        viewportHeightPx: 800,
        dpr: 2,
      },
    };
    const zoomsAtInvalidation: number[] = [];
    const invalidate = drawing.invalidateWorld.bind(drawing);
    drawing.invalidateWorld = (rect) => {
      zoomsAtInvalidation.push(state.camera.zoom);
      invalidate(rect);
    };

    const handle = attachDrawingPersistence({
      drawing,
      scheduler: { requestFrame: () => undefined },
      io,
      requestedDocumentId: 'doc-a',
      now: () => 0,
      wallClock: () => 500,
      renderPreview: () => 'data:image/jpeg;base64,PREVIEW',
      onLoaded: (scene) => {
        fitOpenView(state, scene.store.contentBounds());
      },
    });

    await handle.prepareForGallery();

    // The hook ran after the strokes reached the scene, so bounds were known,
    // and before invalidation, so the queued LOD matches the fitted camera.
    const topLeft = worldToScreen(state.camera, content.minXWorld, content.minYWorld);
    expect(topLeft.xPx).toBeGreaterThan(0);
    expect(topLeft.yPx).toBeGreaterThan(0);
    expect(zoomsAtInvalidation).toEqual([state.camera.zoom]);
    handle.dispose();
  });

  it('closes the document and catalog files before the gallery opens', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'doc-a');
    const drawing = scene();

    const handle = attachDrawingPersistence({
      drawing,
      scheduler: { requestFrame: () => undefined },
      io,
      requestedDocumentId: 'doc-a',
      now: () => 0,
      wallClock: () => 500,
      renderPreview: () => 'data:image/jpeg;base64,PREVIEW',
    });

    expect(await handle.prepareForGallery()).toBe(true);

    // The next page cannot open a file this page's worker still holds: OPFS
    // grants one exclusive handle, and on iPad the old worker outlives the
    // navigation long enough for the gallery's catalog read to collide.
    expect([...io.closed].sort()).toEqual(['doc-a.srfn', CATALOG_FILE_NAME].sort());
    handle.dispose();
  });

  it('releases the document and catalog files even when the flush fails', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'doc-a');
    const drawing = scene();
    const handle = attachDrawingPersistence({
      drawing,
      scheduler: { requestFrame: () => undefined },
      io,
      requestedDocumentId: 'doc-a',
      now: () => 0,
      wallClock: () => 500,
      renderPreview: () => 'data:image/jpeg;base64,PREVIEW',
    });
    expect(await handle.prepareForGallery()).toBe(true);
    io.closed.clear();

    drawing.store.add(stroke('unsaved'));
    io.failingAppends.add('doc-a.srfn');

    expect(await handle.prepareForGallery()).toBe(false);
    expect([...io.closed].sort()).toEqual(['doc-a.srfn', CATALOG_FILE_NAME].sort());
    handle.dispose();
  });

  it('reports a failed save and still releases the files when a checkpoint rejects', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'doc-a');
    const drawing = scene();
    const clock = { nowMs: 0 };
    const handle = attachDrawingPersistence({
      drawing,
      scheduler: { requestFrame: () => undefined },
      io,
      requestedDocumentId: 'doc-a',
      now: () => clock.nowMs,
      wallClock: () => 500,
      renderPreview: () => 'data:image/jpeg;base64,PREVIEW',
    });
    expect(await handle.prepareForGallery()).toBe(true);
    io.closed.clear();

    // A stroke in a colour whose style row the manifest cannot describe forces a
    // checkpoint; the frame body starts it without awaiting it.
    const blue = drawing.styles.intern({
      colorHex: '#2B6CB0',
      opacity: 0.4,
      widthWorld: 12,
      blend: 'multiply',
      preset: 'marker',
    });
    drawing.store.add({ ...stroke('blue'), styleId: blue });
    clock.nowMs = 500;

    // Hold the checkpoint inside its temp-file append. The gallery tap then
    // arrives while the checkpoint is the only work in flight, so the flush has
    // nothing of its own to await and `whenIdle` sees the checkpoint's promise.
    let release = (): void => undefined;
    io.appendGates.set(
      'doc-a.srfn.tmp',
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    expect(handle.poll()).toBe(1);
    await settleMicrotasks();

    io.failingAppends.add('doc-a.srfn.tmp');
    const prepared = handle.prepareForGallery();
    // Let the flush and the preview finish so `releaseFiles` is parked on the
    // checkpoint's promise before the failure lands.
    await settleMicrotasks(20);
    release();

    // The failed save is reported, but the tap must still reach the gallery: a
    // rejected checkpoint cannot strand the user on a canvas that looks inert.
    await expect(prepared).resolves.toBe(false);
    expect([...io.closed].sort()).toEqual(['doc-a.srfn', CATALOG_FILE_NAME].sort());
    handle.dispose();
  });

  it('leaves a caller-supplied I/O client open when disposed', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'doc-a');
    const drawing = scene();

    const handle = attachDrawingPersistence({
      drawing,
      scheduler: { requestFrame: () => undefined },
      io,
      requestedDocumentId: 'doc-a',
      now: () => 0,
      wallClock: () => 500,
      renderPreview: () => 'data:image/jpeg;base64,PREVIEW',
    });
    await handle.prepareForGallery();

    handle.dispose();

    expect(io.disposed).toBe(false);
  });
});

describe('attachDrawingPersistence save status', () => {
  it('says the drawing is unsaved when no document could be opened', async () => {
    const io = new MemoryIo();
    io.failingExists = new StorageAccessError('STORAGE_LOCKED', 'held by the previous page');
    const drawing = scene();

    const handle = attachDrawingPersistence({
      drawing,
      scheduler: { requestFrame: () => undefined },
      io,
      requestedDocumentId: 'doc-a',
      createNew: true,
      now: () => 0,
      wallClock: () => 500,
    });

    // Boot has no caller to return a rejection to; the status is how the route
    // learns that nothing this session draws will reach disk.
    expect(await handle.prepareForGallery()).toBe(true);
    expect(handle.saves.current()).toEqual({
      code: 'STORAGE_LOCKED',
      detail: 'held by the previous page',
    });
    handle.dispose();
  });

  it('reports a failed append as soon as the debounced write runs', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'doc-a');
    const drawing = scene();
    const clock = { nowMs: 0 };
    const handle = attachDrawingPersistence({
      drawing,
      scheduler: { requestFrame: () => undefined },
      io,
      requestedDocumentId: 'doc-a',
      now: () => clock.nowMs,
      wallClock: () => 500,
      renderPreview: () => 'data:image/jpeg;base64,PREVIEW',
    });
    await handle.prepareForGallery();

    drawing.store.add(stroke('after-boot'));
    io.failingAppends.add('doc-a.srfn');
    clock.nowMs += 1_000;
    expect(handle.poll()).toBe(1);
    await settleMicrotasks();

    expect(handle.saves.current()?.code).toBe('STORAGE_IO_FAILED');
    handle.dispose();
  });

  it('clears the status once a later append reaches disk', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'doc-a');
    const drawing = scene();
    const clock = { nowMs: 0 };
    const handle = attachDrawingPersistence({
      drawing,
      scheduler: { requestFrame: () => undefined },
      io,
      requestedDocumentId: 'doc-a',
      now: () => clock.nowMs,
      wallClock: () => 500,
      renderPreview: () => 'data:image/jpeg;base64,PREVIEW',
    });
    await handle.prepareForGallery();
    const seen: (string | undefined)[] = [];
    handle.saves.subscribe((failure) => seen.push(failure?.code));

    drawing.store.add(stroke('unsaved'));
    io.failingAppends.add('doc-a.srfn');
    clock.nowMs += 1_000;
    handle.poll();
    await settleMicrotasks();
    io.failingAppends.delete('doc-a.srfn');
    clock.nowMs += 1_000;
    handle.poll();
    await settleMicrotasks();

    expect(seen).toEqual(['STORAGE_IO_FAILED', undefined]);
    expect(handle.saves.current()).toBeUndefined();
    handle.dispose();
  });
});
