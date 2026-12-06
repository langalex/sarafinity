/**
 * Choosing which image to open, and recording that choice (ADR 0018).
 *
 * The drawing app used to boot one fixed file. With a gallery there are three
 * cases, and they must all keep the canvas interactive immediately:
 *
 * - **`/`** opens the most recently accessed image, or creates the first one.
 * - **`?doc=<id>`** opens that image.
 * - **`?doc=<id>&new=1`** creates it if it does not exist yet; the gallery's
 *   "New image" button navigates here rather than writing a file itself.
 *
 * The catalog and the document share one I/O client, so opening and recording
 * the access are one ordered operation. Access time is written *after* the
 * document is attached: a failed open must not move an image to the top of the
 * gallery.
 *
 * This module is app composition, not persistence: it knows the route's
 * vocabulary (`requestedId`, `createNew`), which the catalog deliberately does
 * not.
 */

import type { PenStroke, SceneStore, StyleTable } from '../scene/index.ts';
import type { WorldRect } from '../shared/index.ts';
import {
  CATALOG_FILE_NAME,
  DocumentCatalog,
  startIoWorker,
  type CatalogEntry,
  type IoClient,
} from '../persist/index.ts';
import { DEFAULT_DOCUMENT_ID, DEFAULT_DOCUMENT_NAME, attachDocument } from './document-session.ts';
import { documentFileName } from './document-id.ts';
import type { Persistence } from './persistence.ts';

/** What boot needs from the app. */
export interface BootDocumentOptions {
  readonly store: SceneStore;
  readonly styles: StyleTable;
  /** Monotonic clock for the persistence debounce; not a date. */
  readonly now: () => number;
  /** Wall-clock epoch milliseconds for catalog dates. */
  readonly wallClock: () => number;
  /** The `?doc=` value, when the URL names an image. */
  readonly requestedId?: string;
  /** The `new=1` route: create `requestedId` when its file is absent. */
  readonly createNew?: boolean;
  /** Overrides the worker; a test passes a memory client. */
  readonly io?: IoClient;
  /** Propagated to {@link attachDocument}; the caller owns tile invalidation. */
  readonly onLoaded?: (objects: readonly PenStroke[], dirtyWorld: WorldRect) => void;
}

/** A document that is open, catalogued, and recording its access time. */
export interface BootedDocument {
  /** The catalog row, with its access time already updated. */
  readonly entry: CatalogEntry;
  readonly catalog: DocumentCatalog;
  readonly persistence: Persistence;
  /** Edits recovered on open; surface once via the persistence handle. */
  readonly recoveredEdits: number;
  /**
   * Closes the document's and catalog's storage handles, best effort.
   *
   * OPFS grants one exclusive handle per file. A page that navigates away keeps
   * its worker — and the worker its handles — until the browser tears it down,
   * which on iPad can be after the next page has already started. Releasing the
   * files before navigation is what stops the gallery (or the next document)
   * from being refused with `STORAGE_LOCKED`.
   */
  releaseFiles(): Promise<void>;
  /** Detaches autosave and stops a worker this call started. */
  dispose(): void;
}

/**
 * Resolves an image, opens or creates it, and records the access.
 *
 * @param options - The live scene, clocks, and optional route/id overrides.
 * @returns The open document, or `undefined` when storage is unavailable.
 * @throws StorageAccessError when a catalog or document operation fails.
 * @throws FileParseError when the selected document is corrupt or unsupported.
 */
export async function bootDocument(
  options: BootDocumentOptions,
): Promise<BootedDocument | undefined> {
  const ownsIo = options.io === undefined;
  const io = options.io ?? startIoWorker();
  if (io === undefined) {
    return undefined;
  }
  const catalog = new DocumentCatalog({ io, now: options.wallClock });
  try {
    return await openAndTouch({ options, io, catalog, ownsIo });
  } catch (error) {
    if (ownsIo) {
      io.dispose();
    }
    throw error;
  }
}

/** The parts of a boot that must clean up together. */
interface OpenBootArgs {
  readonly options: BootDocumentOptions;
  readonly io: IoClient;
  readonly catalog: DocumentCatalog;
  readonly ownsIo: boolean;
}

/** Opens the selected entry, records the access, and hands back both. */
async function openAndTouch(args: OpenBootArgs): Promise<BootedDocument | undefined> {
  const { options, io, catalog, ownsIo } = args;
  const entry = await resolveEntry({
    catalog,
    io,
    requestedId: options.requestedId,
    createNew: options.createNew === true,
    wallClock: options.wallClock,
  });
  const attached = await attachDocument({
    io,
    store: options.store,
    styles: options.styles,
    now: options.now,
    documentId: entry.id,
    name: entry.name,
    ...(options.onLoaded === undefined ? {} : { onLoaded: options.onLoaded }),
  });
  if (attached === undefined) {
    return undefined;
  }
  try {
    const touched = await catalog.touch(entry.id);
    return {
      entry: touched ?? entry,
      catalog,
      persistence: attached.persistence,
      recoveredEdits: attached.recoveredEdits,
      releaseFiles: async () => {
        // No append may be in flight when the handle closes, or the worker could
        // close a file the sink is still writing.
        await attached.persistence.whenIdle();
        await closeFile(io, entry.name);
        await closeFile(io, CATALOG_FILE_NAME);
      },
      dispose: () => {
        attached.dispose();
        if (ownsIo) {
          io.dispose();
        }
      },
    };
  } catch (error) {
    // A failed access write must not leak the autosave observer or an open file.
    attached.dispose();
    throw error;
  }
}

/**
 * Closes one file without letting a cleanup failure block navigation.
 *
 * The worker is about to be replaced by the next page's worker, which releases
 * anything a close could not.
 */
async function closeFile(io: IoClient, name: string): Promise<void> {
  try {
    await io.close({ name });
  } catch (error) {
    void error;
  }
}

/** Picks the entry the route asks for, or the most recent one. */
async function resolveEntry(options: {
  readonly catalog: DocumentCatalog;
  readonly io: IoClient;
  readonly requestedId: string | undefined;
  readonly createNew: boolean;
  readonly wallClock: () => number;
}): Promise<CatalogEntry> {
  const { catalog, io, requestedId, createNew, wallClock } = options;
  if (createNew && requestedId !== undefined) {
    const name = documentFileName(requestedId);
    if (!(await io.exists({ name }))) {
      return catalog.create({ id: requestedId, name, createdAtMs: wallClock() });
    }
  }
  if (requestedId !== undefined) {
    const found = await catalog.find(requestedId);
    if (found !== undefined) {
      return found;
    }
  }
  const entries = await catalog.list();
  const mostRecent = entries[0];
  if (mostRecent !== undefined) {
    return mostRecent;
  }
  // A fresh install keeps the original file name and id. Existing storage and
  // the first-run tests both expect `default.srfn`; only the second image
  // onwards gets a ULID name.
  return catalog.create({ id: DEFAULT_DOCUMENT_ID, name: DEFAULT_DOCUMENT_NAME });
}
