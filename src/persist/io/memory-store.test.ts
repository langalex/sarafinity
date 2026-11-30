import { describe, expect, it } from 'vite-plus/test';
import {
  OpfsStore,
  toStorageError,
  type DirectoryLike,
  type FileHandleLike,
  type OpfsRootLike,
  type SyncAccessLike,
} from './opfs-store.ts';

/**
 * A memory-backed OPFS stand-in.
 *
 * The point of the structural `OpfsRootLike` interface is this fake: the store's
 * range logic, handle reuse, and truncation can be tested under `node`, where
 * `navigator.storage` does not exist. It also lets a test inject a failure
 * (quota, missing entry) without a browser.
 */
class MemoryFile implements FileHandleLike {
  data = new Uint8Array(0);
  closed = false;
  flushes = 0;

  async createSyncAccessHandle(): Promise<SyncAccessLike> {
    return {
      read: (buffer, options) => {
        const at = options?.at ?? 0;
        const slice = this.data.subarray(at, at + buffer.byteLength);
        buffer.set(slice);
        return slice.byteLength;
      },
      write: (buffer, options) => {
        const at = options?.at ?? 0;
        const end = at + buffer.byteLength;
        if (end > this.data.byteLength) {
          const grown = new Uint8Array(end);
          grown.set(this.data);
          this.data = grown;
        }
        this.data.set(buffer, at);
        return buffer.byteLength;
      },
      getSize: () => this.data.byteLength,
      truncate: (newSize) => {
        const next = new Uint8Array(newSize);
        next.set(this.data.subarray(0, newSize));
        this.data = next;
      },
      flush: () => {
        this.flushes += 1;
      },
      close: () => {
        this.closed = true;
      },
    };
  }
}

class MemoryDirectory implements DirectoryLike {
  readonly files = new Map<string, MemoryFile>();

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike> {
    const existing = this.files.get(name);
    if (existing !== undefined) {
      return existing;
    }
    if (options?.create !== true) {
      throw notFound(name);
    }
    const file = new MemoryFile();
    this.files.set(name, file);
    return file;
  }

  async removeEntry(name: string): Promise<void> {
    if (!this.files.delete(name)) {
      throw notFound(name);
    }
  }
}

class MemoryRoot implements OpfsRootLike {
  readonly directories = new Map<string, MemoryDirectory>();

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryLike> {
    let directory = this.directories.get(name);
    if (directory === undefined) {
      if (options?.create !== true) {
        throw notFound(name);
      }
      directory = new MemoryDirectory();
      this.directories.set(name, directory);
    }
    return directory;
  }
}

function notFound(name: string): Error {
  const error = new Error(`not found: ${name}`);
  error.name = 'NotFoundError';
  return error;
}

describe('OpfsStore', () => {
  it('creates a document on first open and reports zero bytes', async () => {
    const store = new OpfsStore(new MemoryRoot());
    expect(await store.open('a.srfn')).toBe(0);
  });

  it('appends and reads back a byte range', async () => {
    const store = new OpfsStore(new MemoryRoot());
    await store.append('a.srfn', new Uint8Array([1, 2, 3, 4]));
    await store.append('a.srfn', new Uint8Array([5, 6]));
    expect(await store.read('a.srfn', 2, 3)).toEqual(new Uint8Array([3, 4, 5]));
  });

  it('clamps a read that runs past EOF instead of throwing', async () => {
    const store = new OpfsStore(new MemoryRoot());
    await store.append('a.srfn', new Uint8Array([1, 2, 3]));
    expect(await store.read('a.srfn', 1, 100)).toEqual(new Uint8Array([2, 3]));
  });

  it('honours write-at for a footer or header patch', async () => {
    const store = new OpfsStore(new MemoryRoot());
    await store.append('a.srfn', new Uint8Array([0, 0, 0, 0]));
    await store.writeAt('a.srfn', 1, new Uint8Array([9, 9]));
    expect(await store.read('a.srfn', 0, 4)).toEqual(new Uint8Array([0, 9, 9, 0]));
  });

  it('truncates to shrink and to grow', async () => {
    const store = new OpfsStore(new MemoryRoot());
    await store.append('a.srfn', new Uint8Array([1, 2, 3, 4]));
    expect(await store.truncate('a.srfn', 2)).toBe(2);
    expect(await store.truncate('a.srfn', 4)).toBe(4);
  });

  it('reuses one access handle across writes and closes it on demand', async () => {
    const root = new MemoryRoot();
    const store = new OpfsStore(root);
    await store.open('a.srfn');
    await store.append('a.srfn', new Uint8Array([1]));
    const file = root.directories.get('sarafinity')?.files.get('a.srfn');
    expect(file?.closed).toBe(false);
    await store.close('a.srfn');
    expect(file?.closed).toBe(true);
  });

  it('flushes open handles without closing them', async () => {
    const root = new MemoryRoot();
    const store = new OpfsStore(root);
    await store.open('a.srfn');
    await store.flushAll();
    const file = root.directories.get('sarafinity')?.files.get('a.srfn');
    expect(file?.flushes).toBe(1);
    expect(file?.closed).toBe(false);
  });

  it('reports existence and deletes', async () => {
    const store = new OpfsStore(new MemoryRoot());
    expect(await store.exists('a.srfn')).toBe(false);
    await store.open('a.srfn');
    expect(await store.exists('a.srfn')).toBe(true);
    await store.delete('a.srfn');
    expect(await store.exists('a.srfn')).toBe(false);
  });

  it('deleting an absent document is a no-op, not an error', async () => {
    const store = new OpfsStore(new MemoryRoot());
    await expect(store.delete('missing.srfn')).resolves.toBeUndefined();
  });

  it('rejects an invalid read range before allocating', async () => {
    const store = new OpfsStore(new MemoryRoot());
    await store.open('a.srfn');
    await expect(store.read('a.srfn', -1, 4)).rejects.toThrow(/STORAGE_IO_FAILED/);
    await expect(store.read('a.srfn', 0, 1_000_000_000)).rejects.toThrow(/STORAGE_IO_FAILED/);
  });

  it('maps a missing document to STORAGE_NOT_FOUND', async () => {
    const store = new OpfsStore(new MemoryRoot());
    await expect(store.read('missing.srfn', 0, 1)).rejects.toThrow(/STORAGE_NOT_FOUND/);
  });
});

describe('toStorageError', () => {
  it('maps a quota failure to STORAGE_QUOTA_EXCEEDED', () => {
    const error = new Error('full');
    error.name = 'QuotaExceededError';
    expect(toStorageError(error, 'STORAGE_IO_FAILED').code).toBe('STORAGE_QUOTA_EXCEEDED');
  });

  it('maps a permission failure to STORAGE_PERMISSION_DENIED', () => {
    const error = new Error('denied');
    error.name = 'NotAllowedError';
    expect(toStorageError(error, 'STORAGE_IO_FAILED').code).toBe('STORAGE_PERMISSION_DENIED');
  });

  it('maps a second-handle failure to STORAGE_LOCKED', () => {
    const error = new Error('locked');
    error.name = 'InvalidStateError';
    expect(toStorageError(error, 'STORAGE_IO_FAILED').code).toBe('STORAGE_LOCKED');
  });

  it('falls back to the supplied code for an unknown error', () => {
    expect(toStorageError(new Error('weird'), 'STORAGE_IO_FAILED').code).toBe('STORAGE_IO_FAILED');
  });
});
