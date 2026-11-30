/**
 * Opening or creating the app's document and wiring autosave (plan §9.3, §9.4).
 *
 * Boot must not block on storage: the canvas has to come up and be drawable even
 * if the worker is slow, unavailable, or the file is corrupt. So this is an
 * asynchronous *attachment* layered on a live session rather than a gate in
 * front of it:
 *
 * - The session starts empty and interactive immediately.
 * - Once the document opens (or a fresh one is created), its objects are loaded
 *   into the live store and autosave attaches.
 * - If storage is unavailable, the session simply runs without persistence and
 *   the caller shows the unsaved state.
 *
 * The loaded document replaces the empty store's contents through the same
 * `SceneStore.apply` funnel every edit uses, and autosave's observer is attached
 * *after* that load, so a load never journals itself.
 */

import type { PenStroke } from '../scene/index.ts';
import type { SceneStore, StyleTable } from '../scene/index.ts';
import type { WorldRect } from '../shared/index.ts';
import {
  DocumentStore,
  loadSceneFromContainer,
  startIoWorker,
  type IoClient,
} from '../persist/index.ts';
import { createPersistence, type Persistence } from './persistence.ts';

/** The one document a build of the app works with. */
export const DEFAULT_DOCUMENT_ID = 'sarafinity-default';
/** Its file name in app storage. */
export const DEFAULT_DOCUMENT_NAME = 'default.srfn';

/** What attachment produced. */
export interface AttachedDocument {
  readonly persistence: Persistence;
  /** Edits recovered on open; surface once via the persistence handle. */
  readonly recoveredEdits: number;
  /** Detaches autosave and closes the worker. */
  dispose(): void;
}

/** The options for attaching a document to a live session. */
export interface AttachDocumentOptions {
  readonly store: SceneStore;
  readonly styles: StyleTable;
  readonly now: () => number;
  /** Overrides the worker; a test passes a memory client. */
  readonly io?: IoClient;
  readonly documentId?: string;
  readonly name?: string;
  /**
   * Called once with the recovered objects and the world rect they occupy, so
   * the app can enqueue the tiles that must be re-rasterized. A load is not an
   * edit the session's commit path sees, so the caller owns this invalidation.
   */
  readonly onLoaded?: (objects: readonly PenStroke[], dirtyWorld: WorldRect) => void;
}

/**
 * Creates or opens the default document and attaches autosave.
 *
 * @param options - The live store, styles, clock, and optional overrides.
 * @returns The attachment, or `undefined` when storage is unavailable.
 */
export async function attachDocument(
  options: AttachDocumentOptions,
): Promise<AttachedDocument | undefined> {
  const { store, styles, now } = options;
  const io = options.io ?? startIoWorker();
  if (io === undefined) {
    return undefined;
  }
  const documentId = options.documentId ?? DEFAULT_DOCUMENT_ID;
  const name = options.name ?? DEFAULT_DOCUMENT_NAME;

  const opened = await openOrCreate({ io, store, styles, documentId, name });
  // Read the accumulated dirty rect *before* the persistence observer attaches:
  // it is the load's footprint, and it is what the caller rasterizes.
  const dirtyWorld = store.takeDirty();
  const persistence = createPersistence({
    document: opened.document,
    store,
    now,
    recoveredEdits: opened.recoveredEdits,
  });
  options.onLoaded?.(opened.objects, dirtyWorld);

  return {
    persistence,
    recoveredEdits: opened.recoveredEdits,
    dispose: () => {
      persistence.dispose();
      io.dispose();
    },
  };
}

/** The result of opening or creating. */
interface OpenedDocumentResult {
  readonly document: DocumentStore;
  readonly objects: readonly PenStroke[];
  readonly recoveredEdits: number;
}

/** Opens the document if it exists, otherwise creates it empty. */
async function openOrCreate(options: {
  readonly io: IoClient;
  readonly store: SceneStore;
  readonly styles: StyleTable;
  readonly documentId: string;
  readonly name: string;
}): Promise<OpenedDocumentResult> {
  const { io, store, styles, documentId, name } = options;
  if (!(await io.exists({ name }))) {
    const document = await DocumentStore.create({ io, documentId, name, store, styles });
    return { document, objects: [], recoveredEdits: 0 };
  }
  const opened = await DocumentStore.open({ io, name });
  const loaded = loadSceneFromContainer(opened.parsed);
  // Replace the live store's contents: the session may already hold strokes the
  // user drew during the async open, and a load must add to them, not wipe them.
  const existing = new Set(store.queryVisible(EVERYWHERE).map((object) => object.id));
  for (const object of loaded.store.queryVisible(EVERYWHERE)) {
    if (object.kind === 'pen' && !existing.has(object.id)) {
      store.apply({ kind: 'add', object });
    }
  }
  // Keep the dirty rect the adds produced: the caller turns it into tiles so the
  // loaded ink rasterizes. Discarding it here would leave the store populated
  // but the screen blank until an unrelated edit happened to dirty the region —
  // the failure the reload e2e caught.
  const document = DocumentStore.attach(io, name, documentId, opened.lastAppliedLsn);
  return {
    document,
    objects: loaded.store.queryVisible(EVERYWHERE).filter(isPenStroke),
    recoveredEdits: loaded.replayedRecords,
  };
}

/** The world rect covering the document's bounded coordinate space (plan A5). */
const EVERYWHERE = {
  minXWorld: -1_000_000,
  minYWorld: -1_000_000,
  maxXWorld: 1_000_000,
  maxYWorld: 1_000_000,
} as const;

/** Narrows a loaded object to a pen stroke. */
function isPenStroke(object: { readonly kind: string }): object is PenStroke {
  return object.kind === 'pen';
}
