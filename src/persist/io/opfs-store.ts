/**
 * The OPFS-backed byte store the I/O worker drives (plan §9.4, §9.6; M4-4).
 *
 * OPFS is the universal path: `showSaveFilePicker` does not exist on iPad
 * Safari, but `navigator.storage.getDirectory()` does, and from a worker its
 * files expose `createSyncAccessHandle` — synchronous reads and writes that are
 * the fastest file access the platform offers. The plan is explicit that all of
 * it happens off the main thread, which is why this module runs in the worker.
 *
 * The store is written against a narrow structural interface for the platform
 * pieces it needs (`DirectoryLike`, `FileLike`), not the full DOM types. That
 * does two jobs: it keeps this module testable under `node` with a memory
 * backing, and it documents the exact platform surface the design depends on —
 * if a Safari version lacks one of these, the compile or the test fails rather
 * than the device.
 *
 * Failure mapping is the other load-bearing rule: every platform exception
 * becomes a typed {@link StorageErrorCode} (`QuotaExceededError` →
 * `STORAGE_QUOTA_EXCEEDED`, `NotFoundError` → `STORAGE_NOT_FOUND`, a permission
 * error → `STORAGE_PERMISSION_DENIED`), so the main thread can show the
 * actionable message from `format/errors.ts` instead of a raw DOM string.
 */

import { StorageAccessError, type StorageErrorCode } from '../format/errors.ts';

/** A synchronous access handle, as Safari and Chromium expose in a worker. */
export interface SyncAccessLike {
  read(buffer: Uint8Array, options?: { readonly at?: number }): number;
  write(buffer: Uint8Array, options?: { readonly at?: number }): number;
  getSize(): number;
  truncate(newSize: number): void;
  flush(): void;
  close(): void;
}

/**
 * A file handle with optional sync access.
 *
 * Only the members the store calls are named. `createWritable` and `getFile`
 * are deliberately absent: the store uses worker sync handles exclusively, and
 * naming the platform's writable-stream signature would make a real
 * `FileSystemFileHandle` fail to satisfy this interface for a method nobody
 * calls.
 */
export interface FileHandleLike {
  createSyncAccessHandle?(): Promise<SyncAccessLike>;
}

/**
 * A directory handle.
 *
 * Generic over the file-handle type so a real `FileSystemDirectoryHandle` (whose
 * `getFileHandle` resolves to `FileSystemFileHandle`) satisfies it structurally,
 * while the `node` tests use {@link FileHandleLike}. The store only ever calls
 * through {@link FileHandleLike}'s members, which both types provide.
 */
export interface DirectoryLike<TFileHandle extends FileHandleLike = FileHandleLike> {
  getFileHandle(name: string, options?: { readonly create?: boolean }): Promise<TFileHandle>;
  removeEntry(name: string): Promise<void>;
  /**
   * Enumerates entries. The value type is `unknown` because a real directory
   * yields a union of files and subdirectories; `list` only reads the names.
   */
  entries?(): AsyncIterableIterator<[string, unknown]>;
}

/**
 * The directory shape a real OPFS directory satisfies.
 *
 * `FileSystemFileHandle` is the platform's file handle; naming the instantiation
 * here keeps the cast-free binding between the store and the worker's platform
 * call in one place.
 */
export type PlatformDirectory = DirectoryLike<FileSystemFileHandle>;

/** The API surface the store needs; the app passes the real OPFS root. */
export interface OpfsRootLike {
  /** The app's directory under the OPFS root, created on demand. */
  getDirectoryHandle(
    name: string,
    options?: { readonly create?: boolean },
  ): Promise<DirectoryLike<FileHandleLike>>;
}

/** An OPFS root whose directories carry real platform file handles. */
export interface PlatformRoot {
  getDirectoryHandle(
    name: string,
    options?: { readonly create?: boolean },
  ): Promise<PlatformDirectory>;
}

/** Largest single read or write this store will attempt; guards a bad length. */
const MAX_TRANSFER_BYTES = 256 * 1024 * 1024;

/**
 * An OPFS byte store over one app directory.
 *
 * Holds one open access handle per document name, so a burst of appends reuses
 * a handle rather than reopening the file per write (the plan's append-heavy
 * journal depends on that). `close` releases the handle; a document left open
 * keeps its handle until then.
 */
export class OpfsStore {
  private readonly root: OpfsRootLike;
  private readonly directoryName: string;
  private readonly handles = new Map<string, SyncAccessLike>();
  private directory: DirectoryLike | undefined;

  /**
   * @param root - The OPFS root (`navigator.storage.getDirectory()`).
   * @param directoryName - The app's subdirectory; created if missing.
   */
  constructor(root: OpfsRootLike, directoryName = 'sarafinity') {
    this.root = root;
    this.directoryName = directoryName;
  }

  /** Opens (creating if needed) a document and returns its size. */
  async open(name: string): Promise<number> {
    const handle = await this.acquire(name, true);
    return handle.getSize();
  }

  /**
   * Reads a byte range.
   *
   * The length is validated against the file size before the buffer is
   * allocated, so a corrupt index cannot ask for a terabyte.
   *
   * @throws StorageAccessError when the file is missing or the range is invalid.
   */
  async read(name: string, offset: number, length: number): Promise<Uint8Array> {
    if (!isCount(offset) || !isCount(length) || length > MAX_TRANSFER_BYTES) {
      throw new StorageAccessError(
        'STORAGE_IO_FAILED',
        `invalid read range ${String(offset)}+${String(length)}`,
      );
    }
    const handle = await this.acquire(name, false);
    const size = handle.getSize();
    if (offset > size) {
      throw new StorageAccessError(
        'STORAGE_IO_FAILED',
        `read at ${String(offset)} past end ${String(size)}`,
      );
    }
    const wanted = Math.min(length, size - offset);
    const buffer = new Uint8Array(wanted);
    handle.read(buffer, { at: offset });
    return buffer;
  }

  /** Appends bytes at the current end. */
  async append(name: string, bytes: Uint8Array): Promise<number> {
    if (bytes.byteLength > MAX_TRANSFER_BYTES) {
      throw new StorageAccessError('STORAGE_IO_FAILED', 'append payload exceeds the cap');
    }
    const handle = await this.acquire(name, true);
    const at = handle.getSize();
    handle.write(bytes, { at });
    return at + bytes.byteLength;
  }

  /** Overwrites bytes at an absolute offset. */
  async writeAt(name: string, offset: number, bytes: Uint8Array): Promise<number> {
    if (!isCount(offset) || bytes.byteLength > MAX_TRANSFER_BYTES) {
      throw new StorageAccessError('STORAGE_IO_FAILED', 'invalid write-at range');
    }
    const handle = await this.acquire(name, true);
    handle.write(bytes, { at: offset });
    const end = offset + bytes.byteLength;
    if (end > handle.getSize()) {
      // A write past EOF must extend the file on every backend; some platforms
      // require an explicit truncate to make that visible to getSize().
      handle.truncate(end);
    }
    return handle.getSize();
  }

  /** Resizes a file. */
  async truncate(name: string, length: number): Promise<number> {
    if (!isCount(length)) {
      throw new StorageAccessError('STORAGE_IO_FAILED', 'invalid truncate length');
    }
    const handle = await this.acquire(name, true);
    handle.truncate(length);
    return handle.getSize();
  }

  /** Flushes and releases a document's handle. */
  async close(name: string): Promise<void> {
    const handle = this.handles.get(name);
    if (handle === undefined) {
      return;
    }
    try {
      handle.flush();
    } finally {
      handle.close();
      this.handles.delete(name);
    }
  }

  /** Flushes every open handle without releasing it (a lifecycle save). */
  async flushAll(): Promise<void> {
    for (const handle of this.handles.values()) {
      handle.flush();
    }
  }

  /** Reports whether a document file exists. */
  async exists(name: string): Promise<boolean> {
    const directory = await this.findDirectory();
    if (directory === undefined) {
      // No app directory yet means no documents in it, which is not an error.
      return false;
    }
    try {
      await directory.getFileHandle(name);
      return true;
    } catch (error) {
      if (isMissing(error)) {
        return false;
      }
      throw toStorageError(error, 'STORAGE_IO_FAILED');
    }
  }

  /** Deletes a document, closing its handle first. */
  async delete(name: string): Promise<void> {
    await this.close(name);
    const directory = await this.ensureDirectory();
    try {
      await directory.removeEntry(name);
    } catch (error) {
      if (isMissing(error)) {
        return;
      }
      throw toStorageError(error, 'STORAGE_IO_FAILED');
    }
  }

  /** Lists the documents in the app directory. */
  async list(): Promise<readonly string[]> {
    const directory = await this.findDirectory();
    if (directory?.entries === undefined) {
      return [];
    }
    const names: string[] = [];
    for await (const [name] of directory.entries()) {
      names.push(name);
    }
    names.sort();
    return names;
  }

  /** Gets the open handle for a document, opening it if needed. */
  private async acquire(name: string, create: boolean): Promise<SyncAccessLike> {
    const existing = this.handles.get(name);
    if (existing !== undefined) {
      return existing;
    }
    const directory = await this.ensureDirectory();
    const file = await this.openFile(directory, name, create);
    if (file.createSyncAccessHandle === undefined) {
      throw new StorageAccessError(
        'STORAGE_UNAVAILABLE',
        'this platform does not expose createSyncAccessHandle in a worker',
      );
    }
    let handle: SyncAccessLike;
    try {
      handle = await file.createSyncAccessHandle();
    } catch (error) {
      throw toStorageError(error, 'STORAGE_IO_FAILED');
    }
    this.handles.set(name, handle);
    return handle;
  }

  /** Opens a file handle, mapping a missing file to a typed error. */
  private async openFile(
    directory: DirectoryLike,
    name: string,
    create: boolean,
  ): Promise<FileHandleLike> {
    try {
      return await directory.getFileHandle(name, create ? { create: true } : undefined);
    } catch (error) {
      if (isMissing(error)) {
        throw new StorageAccessError('STORAGE_NOT_FOUND', `no document named ${name}`);
      }
      throw toStorageError(error, 'STORAGE_IO_FAILED');
    }
  }

  /** The app directory, creating it if needed. */
  private async ensureDirectory(): Promise<DirectoryLike> {
    if (this.directory !== undefined) {
      return this.directory;
    }
    try {
      this.directory = await this.root.getDirectoryHandle(this.directoryName, { create: true });
      return this.directory;
    } catch (error) {
      throw toStorageError(error, 'STORAGE_UNAVAILABLE');
    }
  }

  /** The app directory if it exists, or `undefined`. */
  private async findDirectory(): Promise<DirectoryLike | undefined> {
    if (this.directory !== undefined) {
      return this.directory;
    }
    try {
      this.directory = await this.root.getDirectoryHandle(this.directoryName);
      return this.directory;
    } catch (error) {
      if (isMissing(error)) {
        return undefined;
      }
      throw toStorageError(error, 'STORAGE_UNAVAILABLE');
    }
  }
}

/** True for a finite non-negative integer. */
function isCount(value: number): boolean {
  return Number.isInteger(value) && value >= 0;
}

/** True when a DOM exception says the entry does not exist. */
function isMissing(error: unknown): boolean {
  return error instanceof Error && error.name === 'NotFoundError';
}

/**
 * Maps a platform exception to a typed storage error.
 *
 * @param error - Whatever the platform threw.
 * @param fallback - The code to use when the name is unrecognized.
 * @returns A typed error, never the raw exception.
 */
export function toStorageError(error: unknown, fallback: StorageErrorCode): StorageAccessError {
  const name = error instanceof Error ? error.name : '';
  const detail = error instanceof Error ? error.message : String(error);
  if (name === 'QuotaExceededError') {
    return new StorageAccessError('STORAGE_QUOTA_EXCEEDED', detail);
  }
  if (name === 'NotFoundError') {
    return new StorageAccessError('STORAGE_NOT_FOUND', detail);
  }
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return new StorageAccessError('STORAGE_PERMISSION_DENIED', detail);
  }
  if (name === 'NoModificationAllowedError' || name === 'InvalidStateError') {
    // A second access handle on the same file is the multi-tab/lock case.
    return new StorageAccessError('STORAGE_LOCKED', detail);
  }
  return new StorageAccessError(fallback, detail);
}
