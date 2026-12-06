import { describe, expect, it } from 'vite-plus/test';
import {
  CATALOG_FILE_NAME,
  CATALOG_TEMP_FILE_NAME,
  MAX_CATALOG_BYTES,
  parseCatalog,
  serializeCatalog,
  type CatalogEntry,
} from './catalog.ts';
import { DocumentCatalog } from './catalog-store.ts';
import { StorageAccessError } from './format/errors.ts';
import type { IoClient } from './io/client.ts';

/** A memory-backed document store, enough for the catalog's file protocol. */
class MemoryIo implements IoClient {
  readonly files = new Map<string, Uint8Array>();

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
    const current = this.bytes(document.name);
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

  async estimate(): Promise<{ readonly usageBytes: number; readonly quotaBytes: number }> {
    return { usageBytes: 0, quotaBytes: 0 };
  }

  dispose(): void {}

  private bytes(name: string): Uint8Array {
    const bytes = this.files.get(name);
    if (bytes === undefined) {
      throw new Error(`no file ${name}`);
    }
    return bytes;
  }
}

/**
 * A store whose catalog file is held open by another context.
 *
 * This is the shape an iPad produces after the drawing page navigates to the
 * gallery: the previous page's worker has not been torn down yet, so the
 * platform refuses a second exclusive handle on `catalog.json`.
 */
class LockedCatalogIo extends MemoryIo {
  override async open(document: { name: string }): Promise<number> {
    if (document.name === CATALOG_FILE_NAME) {
      throw new StorageAccessError('STORAGE_LOCKED', 'held by another page');
    }
    return super.open(document);
  }
}

function entry(overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    id: 'doc-a',
    name: 'doc-a.srfn',
    createdAtMs: 1_000,
    lastAccessedAtMs: 2_000,
    previewDataUrl: null,
    ...overrides,
  };
}

function writeCatalog(io: MemoryIo, documents: readonly CatalogEntry[]): void {
  io.files.set(CATALOG_FILE_NAME, serializeCatalog({ version: 1, documents: [...documents] }));
}

function readCatalog(io: MemoryIo): readonly CatalogEntry[] {
  const bytes = io.files.get(CATALOG_FILE_NAME);
  if (bytes === undefined) {
    return [];
  }
  return parseCatalog(bytes)?.documents ?? [];
}

describe('DocumentCatalog.list', () => {
  it('discovers .srfn files and ignores the catalog and temporary files', async () => {
    const io = new MemoryIo();
    io.files.set('one.srfn', new Uint8Array(1));
    io.files.set('two.srfn', new Uint8Array(1));
    io.files.set('one.srfn.tmp', new Uint8Array(1));
    io.files.set(CATALOG_TEMP_FILE_NAME, new Uint8Array(1));
    io.files.set('notes.txt', new Uint8Array(1));
    const catalog = new DocumentCatalog({ io, now: () => 5_000 });

    const entries = await catalog.list();

    expect(entries.map((item) => item.name)).toEqual(['one.srfn', 'two.srfn']);
    expect(entries.every((item) => item.createdAtMs === 5_000)).toBe(true);
    expect(entries.every((item) => item.lastAccessedAtMs === 5_000)).toBe(true);
  });

  it('sorts catalogued documents by last access, newest first', async () => {
    const io = new MemoryIo();
    io.files.set('old.srfn', new Uint8Array(1));
    io.files.set('new.srfn', new Uint8Array(1));
    writeCatalog(io, [
      entry({ id: 'old', name: 'old.srfn', lastAccessedAtMs: 10 }),
      entry({ id: 'new', name: 'new.srfn', lastAccessedAtMs: 30 }),
    ]);
    const catalog = new DocumentCatalog({ io, now: () => 50 });

    expect((await catalog.list()).map((item) => item.id)).toEqual(['new', 'old']);
  });

  it('drops a catalog row whose file is gone and adds a discovered file', async () => {
    const io = new MemoryIo();
    io.files.set('present.srfn', new Uint8Array(1));
    writeCatalog(io, [
      entry({ id: 'gone', name: 'gone.srfn' }),
      entry({ id: 'present', name: 'present.srfn', lastAccessedAtMs: 7 }),
    ]);
    const catalog = new DocumentCatalog({ io, now: () => 20 });

    const entries = await catalog.list();

    expect(entries.map((item) => item.id)).toEqual(['present']);
    expect(entries[0]?.lastAccessedAtMs).toBe(7);
  });

  it('rebuilds from files when the catalog is corrupt', async () => {
    const io = new MemoryIo();
    io.files.set('kept.srfn', new Uint8Array(1));
    io.files.set(CATALOG_FILE_NAME, new TextEncoder().encode('{not json'));
    const catalog = new DocumentCatalog({ io, now: () => 12 });

    expect((await catalog.list()).map((item) => item.id)).toEqual(['kept']);
  });

  it('lists the files when another context holds the catalog open', async () => {
    const io = new LockedCatalogIo();
    io.files.set('kept.srfn', new Uint8Array(1));
    writeCatalog(io, [
      entry({
        id: 'kept',
        name: 'kept.srfn',
        lastAccessedAtMs: 7,
        previewDataUrl: 'data:image/jpeg;base64,AAAA',
      }),
    ]);
    const catalog = new DocumentCatalog({ io, now: () => 42 });

    const entries = await catalog.list();

    // Discovery cannot recover dates or previews, but the gallery stays usable
    // instead of failing behind a lock the user never asked for.
    expect(entries.map((item) => item.id)).toEqual(['kept']);
    expect(entries[0]?.lastAccessedAtMs).toBe(42);
    expect(entries[0]?.previewDataUrl).toBeNull();
  });

  it('ignores a catalog above the size cap', async () => {
    const io = new MemoryIo();
    io.files.set('kept.srfn', new Uint8Array(1));
    io.files.set(CATALOG_FILE_NAME, new Uint8Array(MAX_CATALOG_BYTES + 1));
    const catalog = new DocumentCatalog({ io, now: () => 12 });

    expect((await catalog.list()).map((item) => item.id)).toEqual(['kept']);
  });

  it('derives ids from file names without colliding with catalogued ids', async () => {
    const io = new MemoryIo();
    io.files.set('same.srfn', new Uint8Array(1));
    writeCatalog(io, [entry({ id: 'same', name: 'other.srfn', lastAccessedAtMs: 99 })]);
    io.files.set('other.srfn', new Uint8Array(1));
    const catalog = new DocumentCatalog({ io, now: () => 12 });

    const entries = await catalog.list();

    expect(entries).toHaveLength(2);
    expect(new Set(entries.map((item) => item.id)).size).toBe(2);
  });
});

describe('DocumentCatalog.find', () => {
  it('reports the lock rather than guessing which file an id names', async () => {
    const io = new LockedCatalogIo();
    io.files.set('default.srfn', new Uint8Array(1));
    io.files.set('another.srfn', new Uint8Array(1));
    writeCatalog(io, [entry({ id: 'sarafinity-default', name: 'default.srfn' })]);
    const catalog = new DocumentCatalog({ io, now: () => 5 });

    // An id is not a file name: the legacy `sarafinity-default` opens
    // `default.srfn` only because the catalog says so. Guessing would open the
    // wrong image, which is worse than leaving the session unsaved.
    await expect(catalog.find('sarafinity-default')).rejects.toThrow('STORAGE_LOCKED');
  });
});

describe('DocumentCatalog.create', () => {
  it('adds a new entry with the current time', async () => {
    const io = new MemoryIo();
    const catalog = new DocumentCatalog({ io, now: () => 900 });

    const created = await catalog.create({ id: 'doc-new', name: 'doc-new.srfn' });

    expect(created.createdAtMs).toBe(900);
    expect(created.lastAccessedAtMs).toBe(900);
    expect(readCatalog(io).map((item) => item.id)).toEqual(['doc-new']);
  });
});

describe('DocumentCatalog.touch', () => {
  it('moves a document to the front of the gallery', async () => {
    const io = new MemoryIo();
    io.files.set('a.srfn', new Uint8Array(1));
    io.files.set('b.srfn', new Uint8Array(1));
    writeCatalog(io, [
      entry({ id: 'a', name: 'a.srfn', lastAccessedAtMs: 10 }),
      entry({ id: 'b', name: 'b.srfn', lastAccessedAtMs: 20 }),
    ]);
    const catalog = new DocumentCatalog({ io, now: () => 30 });

    const touched = await catalog.touch('a');

    expect(touched?.lastAccessedAtMs).toBe(30);
    expect((await catalog.list()).map((item) => item.id)).toEqual(['a', 'b']);
  });

  it('does not move the timestamp backwards when the clock does', async () => {
    const io = new MemoryIo();
    io.files.set('a.srfn', new Uint8Array(1));
    writeCatalog(io, [entry({ id: 'a', name: 'a.srfn', lastAccessedAtMs: 50 })]);
    const catalog = new DocumentCatalog({ io, now: () => 10 });

    expect((await catalog.touch('a'))?.lastAccessedAtMs).toBe(50);
  });

  it('returns undefined for an unknown id', async () => {
    const io = new MemoryIo();
    const catalog = new DocumentCatalog({ io, now: () => 10 });
    expect(await catalog.touch('missing')).toBeUndefined();
  });
});

describe('DocumentCatalog.setPreview', () => {
  it('stores the preview and updates last access', async () => {
    const io = new MemoryIo();
    io.files.set('a.srfn', new Uint8Array(1));
    writeCatalog(io, [entry({ id: 'a', name: 'a.srfn', lastAccessedAtMs: 10 })]);
    const catalog = new DocumentCatalog({ io, now: () => 40 });

    await catalog.setPreview('a', 'data:image/jpeg;base64,AAAA');

    const stored = readCatalog(io)[0];
    expect(stored?.previewDataUrl).toBe('data:image/jpeg;base64,AAAA');
    expect(stored?.lastAccessedAtMs).toBe(40);
  });

  it('accepts null to clear a preview', async () => {
    const io = new MemoryIo();
    io.files.set('a.srfn', new Uint8Array(1));
    writeCatalog(io, [
      entry({ id: 'a', name: 'a.srfn', previewDataUrl: 'data:image/jpeg;base64,AAAA' }),
    ]);
    const catalog = new DocumentCatalog({ io, now: () => 40 });

    await catalog.setPreview('a', null);

    expect(readCatalog(io)[0]?.previewDataUrl).toBeNull();
  });
});

describe('DocumentCatalog.remove', () => {
  it('removes the catalog row only, leaving the document to the caller', async () => {
    const io = new MemoryIo();
    io.files.set('a.srfn', new Uint8Array(1));
    writeCatalog(io, [entry({ id: 'a', name: 'a.srfn' })]);
    const catalog = new DocumentCatalog({ io, now: () => 40 });

    expect(await catalog.remove('a')).toBe(true);

    expect(readCatalog(io)).toEqual([]);
    expect(io.files.has('a.srfn')).toBe(true);
  });

  it('removes a row whose file was deleted first, cleaning the stored catalog', async () => {
    const io = new MemoryIo();
    io.files.set('a.srfn', new Uint8Array(1));
    writeCatalog(io, [entry({ id: 'a', name: 'a.srfn' })]);
    const catalog = new DocumentCatalog({ io, now: () => 40 });
    await io.delete({ name: 'a.srfn' });

    expect(await catalog.remove('a')).toBe(true);

    expect(readCatalog(io)).toEqual([]);
  });

  it('reports false for an id that is not present', async () => {
    const io = new MemoryIo();
    const catalog = new DocumentCatalog({ io, now: () => 40 });
    expect(await catalog.remove('missing')).toBe(false);
  });
});

describe('catalog writes', () => {
  it('serializes concurrent updates instead of losing one', async () => {
    const io = new MemoryIo();
    io.files.set('a.srfn', new Uint8Array(1));
    io.files.set('b.srfn', new Uint8Array(1));
    writeCatalog(io, [
      entry({ id: 'a', name: 'a.srfn', lastAccessedAtMs: 10 }),
      entry({ id: 'b', name: 'b.srfn', lastAccessedAtMs: 20 }),
    ]);
    const catalog = new DocumentCatalog({ io, now: () => 30 });

    await Promise.all([catalog.touch('a'), catalog.touch('b')]);

    const stored = readCatalog(io);
    expect(stored.find((item) => item.id === 'a')?.lastAccessedAtMs).toBe(30);
    expect(stored.find((item) => item.id === 'b')?.lastAccessedAtMs).toBe(30);
  });

  it('leaves no temporary file behind', async () => {
    const io = new MemoryIo();
    const catalog = new DocumentCatalog({ io, now: () => 1 });
    await catalog.create({ id: 'a', name: 'a.srfn' });
    expect(io.files.has(CATALOG_TEMP_FILE_NAME)).toBe(false);
  });

  it('writes a parseable, sorted catalog', async () => {
    const io = new MemoryIo();
    io.files.set('old.srfn', new Uint8Array(1));
    io.files.set('new.srfn', new Uint8Array(1));
    const catalog = new DocumentCatalog({ io, now: () => 0 });
    await catalog.create({ id: 'old', name: 'old.srfn', createdAtMs: 1 });
    const second = new DocumentCatalog({ io, now: () => 2 });
    await second.create({ id: 'new', name: 'new.srfn' });

    const stored = readCatalog(io);
    expect(stored.map((item) => item.id)).toEqual(['new', 'old']);
  });
});
