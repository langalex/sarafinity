/**
 * The drawing app's persistence lifecycle, including the gallery hand-off.
 *
 * `attachDocument` opens the file and returns autosave. This module adds the
 * things that need a live scene as well as a file:
 *
 * - It boots through `bootDocument`, so `/` opens the last-accessed image and
 *   `?doc=` opens a chosen one.
 * - It keeps the page's lifecycle flushes (`visibilitychange`, `pagehide`).
 * - It prepares the trip to the gallery: flush the journal, then render and
 *   store a fresh preview. Navigation waits for both, because a same-page
 *   navigation does not give an in-flight worker write time to finish.
 *
 * The preview is optional metadata. A failed preview write leaves the previous
 * preview in place and does not block navigation or report a save failure; the
 * document journal is flushed first and is the thing that must succeed.
 */

import type { SceneStore, StyleTable } from '../scene/index.ts';
import type { WorldRect } from '../shared/index.ts';
import type { IoClient } from '../persist/index.ts';
import type { FrameScheduler } from '../render/index.ts';
import { renderThumbnail } from '../render/index.ts';
import type { BootedDocument } from './document-boot.ts';
import { bootDocument } from './document-boot.ts';

/** What persistence needs from the live drawing; `DrawingSession` satisfies it. */
export interface PersistenceScene {
  readonly store: SceneStore;
  readonly styles: StyleTable;
  /** Queues the tiles a loaded document occupies. */
  invalidateWorld(rect: WorldRect): void;
}

/** Renders the current scene as the preview data URL stored in the catalog. */
export type PreviewRenderer = (scene: PersistenceScene) => string;

/** What the app can ask of persistence. */
export interface DrawingPersistenceHandle {
  /** Called once per frame; starts a debounced write when one is due. */
  poll(): number;
  /**
   * Flushes the journal and stores a fresh gallery preview.
   *
   * @returns False when the journal could not be saved; the preview is
   *   best-effort either way.
   */
  prepareForGallery(): Promise<boolean>;
  /** Flushes once and detaches. */
  dispose(): void;
}

/** The live session and the route's document selection. */
export interface AttachDrawingPersistenceOptions {
  readonly drawing: PersistenceScene;
  /** Anything that can wake the frame loop; the app passes its scheduler. */
  readonly scheduler: Pick<FrameScheduler, 'requestFrame'>;
  readonly requestedDocumentId?: string;
  readonly createNew?: boolean;
  /** Overrides the worker; a test passes a memory client. */
  readonly io?: IoClient;
  /** Overrides canvas rendering; a node test has no 2D context. */
  readonly renderPreview?: PreviewRenderer;
  /** Monotonic clock for the persistence debounce; not a date. */
  readonly now?: () => number;
  /** Wall-clock epoch milliseconds for catalog dates. */
  readonly wallClock?: () => number;
}

/**
 * Opens the selected document and wires autosave, off the boot path.
 *
 * Boot must not await storage: the canvas is interactive immediately and
 * persistence attaches when the worker and the file are ready. A failed boot (no
 * worker, blocked OPFS, corrupt file) leaves the session running without
 * autosave, which is a capability gap rather than a crash.
 *
 * @param options - The live drawing, the route's selection, and optional seams.
 * @returns The app-facing persistence handle.
 */
export function attachDrawingPersistence(
  options: AttachDrawingPersistenceOptions,
): DrawingPersistenceHandle {
  const { drawing, scheduler } = options;
  const renderPreview = options.renderPreview ?? renderThumbnailPreview;
  let booted: BootedDocument | undefined;
  let disposed = false;

  const bootPromise = startBoot(
    options,
    () => disposed,
    (result) => {
      booted = result;
      // The first edit after a load is where the journal resumes; ask for a
      // frame so anything queued by the load is drained even if nothing else
      // woke the loop.
      scheduler.requestFrame();
    },
  );

  const flushQuietly = (): void => {
    // The service records the failure for the save indicator; this lifecycle
    // path has no caller to return a rejection to, and an unhandled rejection in
    // `pagehide` would only abort the page's teardown.
    void bootPromise.then((result) => result?.persistence.flush()).catch(() => undefined);
  };
  const detachLifecycle = attachLifecycleFlush(flushQuietly);

  return {
    poll: () => booted?.persistence.poll() ?? 0,
    prepareForGallery: async () => {
      const result = await bootPromise;
      if (result === undefined) {
        return true;
      }
      try {
        await result.persistence.flush();
      } catch {
        return false;
      }
      // The service records a failed append instead of rejecting it (the save
      // indicator reads the same value), so a resolved flush is not proof of a
      // durable journal.
      if (result.persistence.lastError() !== undefined) {
        return false;
      }
      await storePreview(result, drawing, renderPreview);
      return true;
    },
    dispose: () => {
      disposed = true;
      detachLifecycle();
      flushQuietly();
      booted?.dispose();
    },
  };
}

/**
 * Registers the mobile-safe save points and returns their remover.
 *
 * This composition module is also exercised from the `node` test environment,
 * where the page lifecycle objects do not exist. Production always has them.
 */
function attachLifecycleFlush(flush: () => void): () => void {
  const doc = typeof document === 'undefined' ? undefined : document;
  const win = typeof window === 'undefined' ? undefined : window;
  const onVisibility = (): void => {
    if (doc?.visibilityState === 'hidden') {
      flush();
    }
  };
  doc?.addEventListener('visibilitychange', onVisibility);
  win?.addEventListener('pagehide', flush);
  return () => {
    doc?.removeEventListener('visibilitychange', onVisibility);
    win?.removeEventListener('pagehide', flush);
  };
}

/** Starts the background open and normalizes every failure into "no storage". */
function startBoot(
  options: AttachDrawingPersistenceOptions,
  isDisposed: () => boolean,
  onReady: (booted: BootedDocument) => void,
): Promise<BootedDocument | undefined> {
  const { drawing } = options;
  return bootDocument({
    store: drawing.store,
    styles: drawing.styles,
    now: options.now ?? (() => performance.now()),
    wallClock: options.wallClock ?? (() => Date.now()),
    ...(options.requestedDocumentId === undefined
      ? {}
      : { requestedId: options.requestedDocumentId }),
    ...(options.createNew === true ? { createNew: true } : {}),
    ...(options.io === undefined ? {} : { io: options.io }),
    onLoaded: (_objects, dirtyWorld) => {
      // Loaded strokes are new scene content the commit path never saw: queue the
      // tiles they occupy (and the ancestors a fallback may composite), or the
      // screen stays blank despite a populated store.
      drawing.invalidateWorld(dirtyWorld);
    },
  })
    .then((result) => {
      if (isDisposed()) {
        result?.dispose();
        return undefined;
      }
      if (result !== undefined) {
        onReady(result);
      }
      return result;
    })
    .catch(() => {
      // Storage is unavailable or the file is unreadable. The session keeps
      // working unsaved; `prepareForGallery` then has nothing to flush and the
      // gallery reports its own storage state.
      return undefined;
    });
}

/** The production preview renderer: the scene fitted onto a small JPEG. */
function renderThumbnailPreview(scene: PersistenceScene): string {
  return renderThumbnail({
    objects: scene.store.allObjects(),
    styleOf: (styleId) => scene.styles.get(styleId),
    bounds: scene.store.contentBounds(),
  });
}

/**
 * Renders the current scene and writes it to the catalog.
 *
 * Failures are deliberately contained: the preview is a gallery convenience, and
 * losing it must not turn a successful save into an error the user sees.
 *
 * @param booted - The open document and its catalog.
 * @param scene - The live scene to capture.
 * @param renderPreview - The renderer seam, injectable in a test.
 */
async function storePreview(
  booted: BootedDocument,
  scene: PersistenceScene,
  renderPreview: PreviewRenderer,
): Promise<void> {
  try {
    await booted.catalog.setPreview(booted.entry.id, renderPreview(scene));
  } catch {
    // A full disk, blocked storage, or a missing canvas context leaves the
    // previous preview; the document itself is already flushed.
  }
}
