/**
 * Reading and writing the gallery catalog over the app's I/O client.
 *
 * The catalog is a small JSON sidecar, but it still crosses a storage boundary
 * and is validated on the way in (`catalog.ts`). The store adds the parts that
 * need the platform:
 *
 * - **Discovery.** The `.srfn` files are the source of truth for which images
 *   exist. A file with no catalog row is adopted with "now" as its dates; a row
 *   whose file is gone is hidden. A lost catalog therefore costs dates and
 *   previews, never access to the artwork.
 * - **Verified rewrites.** A new catalog is staged in `catalog.json.tmp`, read
 *   back, and only then copied over the target. The `.tmp` name is excluded from
 *   discovery, so a crash before the copy leaves the previous catalog in place.
 *   A crash during the copy corrupts the catalog, which `list()` rebuilds from
 *   the files: the dates and previews are lost, the artwork is not.
 *
 * It imports only `persist`'s own I/O types; it knows nothing about scenes,
 * rendering, or the gallery UI (AGENTS.md §7).
 */

import { StorageAccessError } from './format/errors.ts';
import type { IoClient } from './io/client.ts';
import {
  CATALOG_FILE_NAME,
  CATALOG_TEMP_FILE_NAME,
  CATALOG_VERSION,
  EMPTY_CATALOG,
  MAX_CATALOG_BYTES,
  parseCatalog,
  removeCatalogEntry,
  serializeCatalog,
  sortCatalogEntries,
  upsertCatalogEntry,
  type CatalogData,
  type CatalogEntry,
} from './catalog.ts';

/** What the catalog needs from the app. */
export interface DocumentCatalogOptions {
  readonly io: IoClient;
  /** Wall-clock milliseconds; injected so tests and the app share a clock seam. */
  readonly now: () => number;
}

/** The args to create one catalog row. */
export interface CreateCatalogEntryOptions {
  readonly id: string;
  readonly name: string;
  readonly createdAtMs?: number;
}

/**
 * The gallery's view of the document directory.
 *
 * Every method reads the catalog fresh rather than caching, so another tab's
 * change is seen on the next operation. Writes are not serialized across tabs;
 * multi-tab locking is already a recorded M4 follow-up, and the catalog is
 * metadata that can be rebuilt.
 */
export class DocumentCatalog {
  private readonly io: IoClient;
  private readonly now: () => number;
  /** Tail of the write queue; see {@link exclusive}. */
  private pending: Promise<void> = Promise.resolve();

  /**
   * @param options - The I/O client and the wall clock.
   */
  constructor(options: DocumentCatalogOptions) {
    this.io = options.io;
    this.now = options.now;
  }

  /**
   * Lists the images that currently exist, most recently opened first.
   *
   * Discovery and sorting are read-only: a gallery visit does not rewrite the
   * catalog. The next `touch`, `create`, or `remove` persists the merged view.
   *
   * A catalog another context still holds open is treated like a missing one:
   * the `.srfn` files are the source of truth for *what exists*, so the gallery
   * lists them without metadata rather than failing behind a lock the reader
   * never needs. Losing dates and previews until the next write is the designed
   * degradation; losing access to the artwork is not.
   *
   * @returns Every catalogued or discovered `.srfn` file.
   */
  async list(): Promise<readonly CatalogEntry[]> {
    try {
      const merged = await this.loadMerged();
      return sortCatalogEntries(merged.documents);
    } catch (error) {
      if (!isLocked(error)) {
        throw error;
      }
      return this.discover();
    }
  }

  /**
   * Finds one image by catalog id.
   *
   * Unlike {@link list}, this does not fall back to file discovery: an id is
   * not a file name (`sarafinity-default` lives in `default.srfn`), so a guess
   * could open the wrong image. A locked catalog is reported instead.
   *
   * @param id - The `?doc=` key.
   * @returns The entry, or `undefined` when it is unknown or its file is gone.
   */
  async find(id: string): Promise<CatalogEntry | undefined> {
    const merged = await this.loadMerged();
    return findEntry(merged, id);
  }

  /**
   * Adds an image to the catalog.
   *
   * The caller creates the `.srfn` file; this records the gallery row. If the
   * write fails, the file still exists and the next `list()` discovers it.
   *
   * @param options - Identity, file name, and optional creation time.
   * @returns The row that was written.
   */
  async create(options: CreateCatalogEntryOptions): Promise<CatalogEntry> {
    return this.exclusive(async () => {
      const merged = await this.loadMerged();
      const createdAtMs = options.createdAtMs ?? this.now();
      const entry: CatalogEntry = {
        id: options.id,
        name: options.name,
        createdAtMs,
        lastAccessedAtMs: createdAtMs,
        previewDataUrl: null,
      };
      await this.write(upsertCatalogEntry(merged, entry));
      return entry;
    });
  }

  /**
   * Records that an image was opened.
   *
   * The timestamp never moves backwards, so a device clock adjustment cannot
   * reorder the gallery into the past.
   *
   * @param id - The catalog key.
   * @returns The updated row, or `undefined` for an unknown id.
   */
  async touch(id: string): Promise<CatalogEntry | undefined> {
    return this.exclusive(async () => {
      const merged = await this.loadMerged();
      const existing = findEntry(merged, id);
      if (existing === undefined) {
        return undefined;
      }
      const updated: CatalogEntry = {
        ...existing,
        lastAccessedAtMs: Math.max(existing.lastAccessedAtMs, this.now()),
      };
      await this.write(upsertCatalogEntry(merged, updated));
      return updated;
    });
  }

  /**
   * Stores the image's latest preview and records the access.
   *
   * @param id - The catalog key.
   * @param previewDataUrl - A JPEG/PNG data URL, or `null` to clear it.
   * @returns The updated row, or `undefined` for an unknown id.
   */
  async setPreview(id: string, previewDataUrl: string | null): Promise<CatalogEntry | undefined> {
    return this.exclusive(async () => {
      const merged = await this.loadMerged();
      const existing = findEntry(merged, id);
      if (existing === undefined) {
        return undefined;
      }
      const updated: CatalogEntry = {
        ...existing,
        lastAccessedAtMs: Math.max(existing.lastAccessedAtMs, this.now()),
        previewDataUrl,
      };
      await this.write(upsertCatalogEntry(merged, updated));
      return updated;
    });
  }

  /**
   * Removes an image's catalog row.
   *
   * The caller deletes the `.srfn` file; keeping the two operations separate is
   * what lets the gallery report a file-deletion failure before hiding the card.
   *
   * @param id - The catalog key.
   * @returns True when a row was removed.
   */
  async remove(id: string): Promise<boolean> {
    return this.exclusive(async () => {
      // Check the stored rows, not the merged view: the gallery deletes the file
      // first, so the row is already hidden by discovery and a merged check would
      // report "not found" while leaving a stale row in the file forever.
      const stored = await this.readCatalog();
      if (findEntry(stored, id) === undefined) {
        return false;
      }
      const merged = await this.loadMerged();
      await this.write(removeCatalogEntry(merged, id));
      return true;
    });
  }

  /**
   * Runs one read-modify-write against the catalog after every earlier one.
   *
   * Two touches fired in the same frame (opening a document and capturing its
   * preview, say) would otherwise both read the same catalog and the later write
   * would erase the earlier update. They also share the `.tmp` staging name, so
   * concurrency is not merely lossy but corrupting. The queue makes the
   * read-modify-write sequence atomic within this client; cross-tab writes remain
   * last-writer-wins, which the header documents as an M4 follow-up.
   */
  private exclusive<T>(action: () => Promise<T>): Promise<T> {
    const run = this.pending.then(action, action);
    this.pending = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Reads the catalog and merges it with the files that exist now. */
  private async loadMerged(): Promise<CatalogData> {
    const [data, files] = await Promise.all([this.readCatalog(), this.io.list()]);
    return mergeWithFiles(data, files, this.now());
  }

  /** Lists the files on disk with no catalog metadata, as a read-only fallback. */
  private async discover(): Promise<readonly CatalogEntry[]> {
    const files = await this.io.list();
    return sortCatalogEntries(mergeWithFiles(EMPTY_CATALOG, files, this.now()).documents);
  }

  /** Reads and validates the catalog file, falling back to empty on corruption. */
  private async readCatalog(): Promise<CatalogData> {
    if (!(await this.io.exists({ name: CATALOG_FILE_NAME }))) {
      return EMPTY_CATALOG;
    }
    const size = await this.io.open({ name: CATALOG_FILE_NAME });
    if (size === 0 || size > MAX_CATALOG_BYTES) {
      return EMPTY_CATALOG;
    }
    const bytes = await this.io.read({ name: CATALOG_FILE_NAME }, 0, size);
    return parseCatalog(bytes) ?? EMPTY_CATALOG;
  }

  /**
   * Stages, verifies, and replaces the catalog file.
   *
   * @throws StorageAccessError when the staged bytes do not read back as a
   *   catalog, or a storage operation fails.
   */
  private async write(data: CatalogData): Promise<void> {
    const sorted: CatalogData = {
      version: CATALOG_VERSION,
      documents: sortCatalogEntries(data.documents),
    };
    const bytes = serializeCatalog(sorted);
    if (bytes.byteLength > MAX_CATALOG_BYTES) {
      throw new StorageAccessError(
        'STORAGE_IO_FAILED',
        'catalog exceeds the size cap; previews must be reduced',
      );
    }
    await this.io.truncate({ name: CATALOG_TEMP_FILE_NAME }, 0);
    try {
      await this.io.append({ name: CATALOG_TEMP_FILE_NAME }, bytes);
      const written = await this.io.read({ name: CATALOG_TEMP_FILE_NAME }, 0, bytes.byteLength);
      if (parseCatalog(written) === undefined) {
        throw new StorageAccessError('STORAGE_IO_FAILED', 'catalog write did not verify');
      }
      // Overwrite in place and shrink any longer previous catalog, so a stale
      // tail can never turn valid JSON into an invalid file.
      await this.io.writeAt({ name: CATALOG_FILE_NAME }, 0, bytes);
      await this.io.truncate({ name: CATALOG_FILE_NAME }, bytes.byteLength);
    } finally {
      await this.io.delete({ name: CATALOG_TEMP_FILE_NAME });
    }
  }
}

/** Finds an entry by id in a catalog. */
function findEntry(data: CatalogData, id: string): CatalogEntry | undefined {
  return data.documents.find((entry) => entry.id === id);
}

/** True when another context holds the file open, so a read cannot start. */
function isLocked(error: unknown): boolean {
  return error instanceof StorageAccessError && error.code === 'STORAGE_LOCKED';
}

/**
 * Merges catalog rows with the `.srfn` files that currently exist.
 *
 * Catalog order is preserved for known files; discovered files are appended in
 * sorted-name order so the result is deterministic before the final sort.
 *
 * @param data - The parsed catalog.
 * @param files - Every name in the app directory.
 * @param nowMs - The time to stamp on a discovered file.
 * @returns The merged catalog.
 */
function mergeWithFiles(data: CatalogData, files: readonly string[], nowMs: number): CatalogData {
  const documentFiles = files.filter(isDocumentFile).sort();
  const available = new Set(documentFiles);
  const documents = data.documents.filter((entry) => available.has(entry.name));
  const seenNames = new Set(documents.map((entry) => entry.name));
  const usedIds = new Set(documents.map((entry) => entry.id));

  for (const name of documentFiles) {
    if (seenNames.has(name)) {
      continue;
    }
    const id = uniqueId(idFromFileName(name), usedIds);
    documents.push({
      id,
      name,
      createdAtMs: nowMs,
      lastAccessedAtMs: nowMs,
      previewDataUrl: null,
    });
    seenNames.add(name);
    usedIds.add(id);
  }
  return { version: CATALOG_VERSION, documents };
}

/** True for a document file, excluding the catalog and staged rewrites. */
function isDocumentFile(name: string): boolean {
  return name.endsWith('.srfn') && !name.endsWith('.tmp') && name !== CATALOG_FILE_NAME;
}

/** The catalog id derived from a discovered `.srfn` file. */
function idFromFileName(name: string): string {
  return name.slice(0, -'.srfn'.length);
}

/** Suffixes a derived id until it is unique among the known entries. */
function uniqueId(base: string, used: ReadonlySet<string>): string {
  if (!used.has(base)) {
    return base;
  }
  let suffix = 2;
  let candidate = `${base}-${String(suffix)}`;
  while (used.has(candidate)) {
    suffix += 1;
    candidate = `${base}-${String(suffix)}`;
  }
  return candidate;
}
