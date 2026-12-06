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
  FORMAT_VERSION,
  loadSceneFromContainer,
  rebaseStyles,
  startIoWorker,
  type IoClient,
} from '../persist/index.ts';
import { createPersistence, type Persistence } from './persistence.ts';

/** The legacy first image's id; a fresh install still creates this document. */
export const DEFAULT_DOCUMENT_ID = 'sarafinity-default';
/** Its file name in app storage. */
export const DEFAULT_DOCUMENT_NAME = 'default.srfn';

/** What attachment produced. */
export interface AttachedDocument {
  readonly persistence: Persistence;
  /** Edits recovered on open; surface once via the persistence handle. */
  readonly recoveredEdits: number;
  /** Detaches autosave and stops a worker this call started. */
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
 * Creates or opens the selected document and attaches autosave.
 *
 * @param options - The live store, styles, clock, and identity/file overrides.
 * @returns The attachment, or `undefined` when storage is unavailable.
 */
export async function attachDocument(
  options: AttachDocumentOptions,
): Promise<AttachedDocument | undefined> {
  const { store, styles, now } = options;
  const ownsIo = options.io === undefined;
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
    styles,
    manifestStyleCount: opened.manifestStyleCount,
    now,
    recoveredEdits: opened.recoveredEdits,
  });
  options.onLoaded?.(opened.objects, dirtyWorld);

  return {
    persistence,
    recoveredEdits: opened.recoveredEdits,
    dispose: () => {
      persistence.dispose();
      // A client the caller passed in is shared with the catalog or another
      // subsystem; only a worker this call started is ours to stop.
      if (ownsIo) {
        io.dispose();
      }
    },
  };
}

/** The result of opening or creating. */
interface OpenedDocumentResult {
  readonly document: DocumentStore;
  readonly objects: readonly PenStroke[];
  readonly recoveredEdits: number;
  /**
   * Style rows the persisted file's manifest holds.
   *
   * A journal `add` naming a row beyond this needs a checkpoint first, so the
   * value is the *file's* row count, not the live table's: rows interned after
   * the file was written are exactly the ones the next append cannot describe.
   */
  readonly manifestStyleCount: number;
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
    // The file the create just wrote holds exactly the live table's rows.
    return { document, objects: [], recoveredEdits: 0, manifestStyleCount: styles.size() };
  }
  const opened = await DocumentStore.open({ io, name });
  const loaded = loadSceneFromContainer(opened.parsed);
  // Phase 1: re-express strokes drawn during the async open against the
  // document's table, which is about to replace the boot-time table. Their ids
  // index the boot table, so they must move before `adopt` — afterwards the
  // boot table is gone and the strokes would resolve to document rows.
  rebindSceneStyles(store, styles, loaded.styles);
  // Phase 2: become the document's style id space. Every id in the file —
  // checkpoint and journal alike — is an index into this table.
  styles.adopt(loaded.styles.toSpecs());
  // Add the document's strokes without wiping the ones already in the store
  // (they were either drawn during the open or were persisted ids the live
  // session already holds).
  const existing = new Set(store.queryVisible(EVERYWHERE).map((object) => object.id));
  for (const object of loaded.store.queryVisible(EVERYWHERE)) {
    if (!existing.has(object.id)) {
      store.apply({ kind: 'add', object });
    }
  }
  // Keep the dirty rect the adds produced: the caller turns it into tiles so the
  // loaded ink rasterizes. Discarding it here would leave the store populated
  // but the screen blank until an unrelated edit happened to dirty the region —
  // the failure the reload e2e caught.
  // The file's manifest is the document's identity, not the catalog key or the
  // file name. A legacy file adopted under a derived catalog id must keep the id
  // it was written with; a later checkpoint would otherwise silently rename it.
  const document = DocumentStore.attach(io, name, opened.parsed.documentId, opened.lastAppliedLsn);
  // A file written by an older format version is migrated before autosave
  // attaches (ADR 0012). The journal writer always emits the current version, so
  // appending to a v1 file would leave records the v1 header cannot describe;
  // rewriting the checkpoint first is what keeps "read an old version, write the
  // new one" true for the whole file. The loaded scene is already in the live
  // store, so the rewrite carries every stroke through unchanged.
  if (opened.parsed.header.version < FORMAT_VERSION) {
    // `loaded.store`, not the live one: the migration's job is to rewrite the
    // file the open just read. Strokes drawn during the async open reach disk
    // through the ordinary journal, and the checkpoint LSN is the resumed one.
    await document.checkpoint({
      store: loaded.store,
      styles,
      checkpointLsn: opened.lastAppliedLsn,
    });
  }
  return {
    document,
    objects: loaded.store.queryVisible(EVERYWHERE).filter(isPenStroke),
    recoveredEdits: loaded.replayedRecords,
    // The manifest's rows, not the live table's: boot interns a style for the
    // active tool before the file opens, so the table can already hold a row the
    // file does not.
    manifestStyleCount: opened.parsed.styles.length,
  };
}

/**
 * Rewrites the styles of strokes already in the live scene onto the document's
 * table, keeping their identities and geometry.
 *
 * Remove-then-add rather than a silent field assignment: the store is the one
 * funnel every edit goes through, so this keeps the spatial index and the dirty
 * rect correct. It happens before the persistence observer attaches, so the
 * rewrite is never journaled.
 *
 * @param store - The live scene.
 * @param from - The table the strokes' style ids currently index.
 * @param to - The document's table, which is about to replace `from`.
 */
function rebindSceneStyles(store: SceneStore, from: StyleTable, to: StyleTable): void {
  for (const object of store.queryVisible(EVERYWHERE)) {
    if (object.kind !== 'pen') {
      continue;
    }
    // A same-numbered id is not the same style: `from` and `to` are different
    // tables, so the rewrite has to happen even when the numbers coincide.
    const rebased = rebaseStyles(to, object, from);
    store.remove(object.id);
    store.apply({ kind: 'add', object: rebased });
  }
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
