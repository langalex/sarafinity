import { describe, expect, it } from 'vite-plus/test';
import { bootDocument } from './document-boot.ts';
import {
  DEFAULT_STYLE_ID,
  SceneStore,
  StyleTable,
  layerId,
  objectId,
  type PenStroke,
} from '../scene/index.ts';
import type { IoClient } from '../persist/index.ts';
import {
  CATALOG_FILE_NAME,
  DocumentCatalog,
  DocumentStore,
  FileParseError,
  parseCatalog,
} from '../persist/index.ts';

class MemoryIo implements IoClient {
  readonly files = new Map<string, Uint8Array>();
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

/** Creates a real container with one stroke, so boot can parse it. */
async function seedDocument(io: MemoryIo, id: string, strokeId: string): Promise<void> {
  const { store, styles } = scene();
  store.add(stroke(strokeId));
  await DocumentStore.create({ io, documentId: id, name: `${id}.srfn`, store, styles });
}

function readCatalog(io: MemoryIo) {
  const bytes = io.files.get(CATALOG_FILE_NAME);
  if (bytes === undefined) {
    return [];
  }
  return parseCatalog(bytes)?.documents ?? [];
}

describe('bootDocument', () => {
  it('creates the legacy default image on a fresh storage directory', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();

    const booted = await bootDocument({
      io,
      store,
      styles,
      now: () => 0,
      wallClock: () => 1_000,
    });

    expect(booted?.entry.name).toBe('default.srfn');
    expect(io.files.has('default.srfn')).toBe(true);
    expect(readCatalog(io).map((entry) => entry.name)).toEqual(['default.srfn']);
    booted?.dispose();
  });

  it('opens the most recently accessed image when no id is requested', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'older', 'old-stroke');
    await seedDocument(io, 'newer', 'new-stroke');
    const catalog = new DocumentCatalog({ io, now: () => 10 });
    await catalog.create({ id: 'older', name: 'older.srfn', createdAtMs: 1 });
    await catalog.create({ id: 'newer', name: 'newer.srfn', createdAtMs: 2 });
    const { store, styles } = scene();

    const booted = await bootDocument({
      io,
      store,
      styles,
      now: () => 0,
      wallClock: () => 50,
    });

    expect(booted?.entry.id).toBe('newer');
    expect(store.get(objectId('new-stroke'))).toBeDefined();
    booted?.dispose();
  });

  it('opens the requested document id', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'first', 'first-stroke');
    await seedDocument(io, 'second', 'second-stroke');
    const { store, styles } = scene();

    const booted = await bootDocument({
      io,
      store,
      styles,
      now: () => 0,
      wallClock: () => 50,
      requestedId: 'first',
    });

    expect(booted?.entry.id).toBe('first');
    expect(store.get(objectId('first-stroke'))).toBeDefined();
    booted?.dispose();
  });

  it('creates a new image for a new flag when its file does not exist yet', async () => {
    const io = new MemoryIo();
    const { store, styles } = scene();

    const booted = await bootDocument({
      io,
      store,
      styles,
      now: () => 0,
      wallClock: () => 700,
      requestedId: 'fresh',
      createNew: true,
    });

    expect(booted?.entry.id).toBe('fresh');
    expect(booted?.entry.name).toBe('fresh.srfn');
    expect(io.files.has('fresh.srfn')).toBe(true);
    expect(readCatalog(io).map((entry) => entry.id)).toEqual(['fresh']);
    booted?.dispose();
  });

  it('does not reset the creation time when a new-flag route is reloaded', async () => {
    const io = new MemoryIo();
    const first = await bootDocument({
      io,
      store: scene().store,
      styles: scene().styles,
      now: () => 0,
      wallClock: () => 100,
      requestedId: 'fresh',
      createNew: true,
    });
    first?.dispose();

    const second = await bootDocument({
      io,
      store: scene().store,
      styles: scene().styles,
      now: () => 0,
      wallClock: () => 900,
      requestedId: 'fresh',
      createNew: true,
    });

    expect(second?.entry.createdAtMs).toBe(100);
    expect(second?.entry.lastAccessedAtMs).toBe(900);
    second?.dispose();
  });

  it('falls back to the most recent image when the requested id is unknown', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'known', 'known-stroke');
    const { store, styles } = scene();

    const booted = await bootDocument({
      io,
      store,
      styles,
      now: () => 0,
      wallClock: () => 50,
      requestedId: 'missing',
    });

    expect(booted?.entry.id).toBe('known');
    booted?.dispose();
  });

  it('records the open time in the catalog', async () => {
    const io = new MemoryIo();
    await seedDocument(io, 'known', 'known-stroke');
    await new DocumentCatalog({ io, now: () => 1 }).create({
      id: 'known',
      name: 'known.srfn',
      createdAtMs: 1,
    });

    const booted = await bootDocument({
      io,
      store: scene().store,
      styles: scene().styles,
      now: () => 0,
      wallClock: () => 5_000,
      requestedId: 'known',
    });

    expect(booted?.entry.lastAccessedAtMs).toBe(5_000);
    expect(readCatalog(io)[0]?.lastAccessedAtMs).toBe(5_000);
    booted?.dispose();
  });

  it('leaves an injected I/O client open when disposed', async () => {
    const io = new MemoryIo();
    const booted = await bootDocument({
      io,
      store: scene().store,
      styles: scene().styles,
      now: () => 0,
      wallClock: () => 0,
    });

    booted?.dispose();

    expect(io.disposed).toBe(false);
  });

  it('surfaces the storage error when a document file is corrupt', async () => {
    const io = new MemoryIo();
    io.files.set('default.srfn', new Uint8Array([1, 2, 3]));

    await expect(
      bootDocument({
        io,
        store: scene().store,
        styles: scene().styles,
        now: () => 0,
        wallClock: () => 0,
      }),
    ).rejects.toBeInstanceOf(FileParseError);
  });
});
