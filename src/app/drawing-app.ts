/**
 * The drawing app variant: the pen on an empty canvas (M2-4…M2-8).
 *
 * Extracted from `main.ts` to keep that file inside the AGENTS.md §6 size limit,
 * and because the drawing path is the product while `main.ts` is the seam that
 * chooses a variant. The dependency picture this file encodes:
 *
 * ```
 * input ──► ToolInputRouter ──► ToolSession ──► SceneStore + UndoStack
 *                                                   │ dirty bbox
 *                                                   ▼
 * frame ──► drainDirtyTiles ──► SceneRasterizer ──► TileCache
 *       ──► TileRenderer (composite) ──► scene canvas
 *       ──► drawOverlayStroke ──► overlay canvas
 * ```
 *
 * The tile cache is the one the bench also uses, so drawing and panning share a
 * memory budget and an eviction policy rather than growing a second.
 */

import type { WorldRect } from '../shared/index.ts';
import { formatSaveError, type SaveFailure } from '../persist/index.ts';
import { screenToWorld } from '../camera/index.ts';
import { attachInput, type ToolSink } from '../input/index.ts';
import { toolForShortcut } from '../tools/index.ts';
import {
  TOOL_SETTINGS_STORAGE_KEY,
  ToolSettingsStore,
  createLocalStorage,
  findLocalStorage,
} from '../tool-settings/index.ts';
import {
  mountColourControls,
  mountEraseAllButton,
  mountGalleryButton,
  mountHistoryBar,
  mountSaveErrorBanner,
  mountToolSettingsBar,
  type EraseAllControls,
  type HistoryControls,
  type SaveErrorStatusView,
} from '../ui/index.ts';
import {
  createRasterSurface,
  createSceneRasterizer,
  tileWorldRect,
  visibleTiles,
  type FrameScheduler,
  type TileCache,
  type TileKey,
} from '../render/index.ts';
import {
  createToWorld,
  createInputHost,
  listenForResize,
  resizeCanvasPair,
  type AppPieces,
  type AppState,
} from './app-boot.ts';
import { createDrawingSession, type DrawingSession } from './drawing.ts';
import {
  attachDrawingPersistence,
  type DrawingPersistenceHandle,
  type PersistenceScene,
} from './drawing-persistence.ts';
import { createFrameBody } from './frame.ts';
import { fitOpenView } from './open-view.ts';
import type { DebugChrome } from './debug-chrome.ts';
import type { App } from './main.ts';

/** Main-thread milliseconds per frame the pan fill may use (plan §5.4). */
const RASTER_BUDGET_MS = 4;

/** The route's choice of document, carried from `main.ts`. */
export interface DrawingRoute {
  readonly requestedDocumentId?: string;
  readonly createNew?: boolean;
}

/**
 * Builds the drawing app.
 *
 * @param pieces - Shared scaffolding: shell, contexts, camera, cache, renderer.
 * @param route - The `?doc=` selection, when the URL names one.
 * @returns The app, with input wired to the pen and the frame body to the scene.
 * @throws Error when the overlay context is unavailable.
 */
export function createDrawingApp(pieces: AppPieces, route: DrawingRoute = {}): App {
  const { shell, state, cache, renderer, hud, scheduler } = pieces;
  const overlayCtx = getOverlayContext(shell);
  const settings = createSettingsStore();
  const drawing = createSession({ state, cache, scheduler, settings });

  const input = attachInput(
    shell.container,
    createInputHost(state, scheduler),
    createToolSink(drawing, state),
  );
  const ensureVisibleTiles = createDrawingTileFiller({ state, cache, scheduler, drawing });
  const persistence = attachDrawingPersistence({
    drawing,
    scheduler,
    onLoaded: createOpenViewHook(state, drawing),
    ...(route.requestedDocumentId === undefined
      ? {}
      : { requestedDocumentId: route.requestedDocumentId }),
    ...(route.createNew === true ? { createNew: true } : {}),
  });
  const ui = mountDrawingUi({
    root: shell.root,
    drawing,
    settings,
    state,
    debugChrome: pieces.debugChrome,
    saves: createSaveErrorView(persistence),
    onOpenGallery: createGalleryOpener(persistence),
  });

  startFrameLoop({ pieces, drawing, overlayCtx, ensureVisibleTiles, persistence });

  return {
    scheduler,
    input,
    cache,
    hud,
    renderer,
    debugChrome: pieces.debugChrome,
    detachUi: () => {
      persistence.dispose();
      ui.dispose();
    },
    detachResize: listenForResize(() => {
      resizeCanvasPair(shell, state);
      // A dpr change moves the ideal LOD, so every visible tile is stale.
      scheduler.requestFrame();
    }, scheduler),
  };
}

/**
 * Frames an opened drawing in the viewport, the way the gallery preview does.
 *
 * Without this, an image made far from the origin opens on a blank canvas until
 * the user goes looking for it. A stroke already in progress owns the camera
 * until it lifts: moving it now would make the pen jump.
 *
 * @param state - The live app state whose camera is replaced.
 * @param drawing - The session, for its in-progress test and content bounds.
 * @returns A hook for the persistence load event.
 */
function createOpenViewHook(
  state: AppState,
  drawing: DrawingSession,
): (scene: PersistenceScene) => void {
  return (scene) => {
    if (drawing.isDrawing()) {
      return;
    }
    fitOpenView(state, scene.store.contentBounds());
  };
}

/** The collaborators the frame body needs from `createDrawingApp`. */
interface FrameWiring {
  readonly pieces: AppPieces;
  readonly drawing: DrawingSession;
  readonly overlayCtx: CanvasRenderingContext2D;
  readonly ensureVisibleTiles: () => void;
  readonly persistence: DrawingPersistenceHandle;
}

/** Installs the one rAF frame body (AGENTS.md §10). */
function startFrameLoop(wiring: FrameWiring): void {
  const { sceneCtx, state, cache, renderer, hud, scheduler } = wiring.pieces;
  scheduler.setFrameHandler(
    createFrameBody({
      state,
      cache,
      hud,
      renderer,
      sceneCtx,
      scheduler,
      ensureVisibleTiles: wiring.ensureVisibleTiles,
      drawing: wiring.drawing,
      overlayCtx: wiring.overlayCtx,
      // Autosave is polled at the end of the frame; a write it starts runs in the
      // worker and never blocks the frame (plan §9.4).
      pollPersistence: () => wiring.persistence.poll(),
    }),
  );
}

/**
 * Builds the Images handler, which starts the hand-off at most once.
 *
 * A second tap while the first flush is in flight must not start a competing
 * hand-off: both would flush the same journal and release the same files under
 * each other. The latch lives per app instance, so opening a document later
 * gets a fresh one.
 *
 * @param persistence - The live persistence handle.
 * @returns An idempotent click handler.
 */
function createGalleryOpener(persistence: DrawingPersistenceHandle): () => void {
  let opening = false;
  return () => {
    if (opening) {
      return;
    }
    opening = true;
    void navigateToGallery(persistence);
  };
}

/**
 * Flushes the drawing and navigates to the gallery.
 *
 * The save result chooses the URL: a failed save opens the gallery with a
 * warning, because the alternative — staying on the canvas silently — would hide
 * that the last edit may not reach disk. Navigation is unconditional even if
 * the hand-off throws: the gallery is the only way out of this route, and a
 * button that does nothing is worse than an unsaved-warning banner.
 *
 * @param persistence - The live persistence handle.
 */
async function navigateToGallery(persistence: DrawingPersistenceHandle): Promise<void> {
  let saved = false;
  try {
    saved = await persistence.prepareForGallery();
  } catch (error) {
    // `prepareForGallery` is failure-safe by contract; this guard exists so a
    // future regression cannot strand the user on the drawing route.
    error;
  }
  window.location.assign(saved ? '?view=gallery' : '?view=gallery&saveFailed=1');
}

/**
 * Turns the session's save failures into the sentence the banner shows.
 *
 * The mapping lives here, not in `ui`: the sentences belong to the error
 * vocabulary in `persist`, which `ui` may not import (AGENTS.md §7). `ui` gets a
 * string and paints it.
 *
 * @param persistence - The live persistence handle.
 * @returns The view the banner mounts with.
 */
function createSaveErrorView(persistence: DrawingPersistenceHandle): SaveErrorStatusView {
  const messageOf = (failure: SaveFailure | undefined): string | undefined =>
    failure === undefined ? undefined : formatSaveError(failure.code);
  return {
    current: () => messageOf(persistence.saves.current()),
    subscribe: (listener) => persistence.saves.subscribe((failure) => listener(messageOf(failure))),
  };
}

/** The chrome the drawing app mounts, bundled so teardown removes all of it. */
interface DrawingUi {
  dispose(): void;
}
/**
 * Mounts the drawing app's chrome: colour controls, tool settings, history, and
 * the "Erase all" button.
 *
 * Split from {@link createDrawingApp} for the AGENTS.md §6 size limit, and
 * because mounting and disposing are one concern: every handle returned here is
 * disposed in the same place, so none can be forgotten.
 *
 * The HUD and "Erase all" join one `DebugChrome`: they are both diagnostics,
 * both hidden until the triple-tap, and revealing one without the other would
 * make the gesture's meaning depend on which app variant booted. The HUD is
 * registered by the composition root; this function adds only the button it
 * mounts.
 */
function mountDrawingUi(options: {
  readonly root: HTMLElement;
  readonly drawing: DrawingSession;
  readonly settings: ToolSettingsStore;
  readonly state: AppState;
  readonly debugChrome: DebugChrome;
  readonly saves: SaveErrorStatusView;
  readonly onOpenGallery: () => void;
}): DrawingUi {
  const { root, drawing, settings, state, debugChrome } = options;
  const colourControls = mountColourControls({ parent: root, settings });
  const settingsBar = mountToolSettingsBar({ parent: root, settings });
  const history = mountHistoryBar({
    parent: root,
    history: createHistoryControls(drawing, state),
  });
  const eraseAll = mountEraseAllButton({
    parent: root,
    controls: createEraseAllControls(drawing),
  });
  const gallery = mountGalleryButton({ parent: root, onActivate: options.onOpenGallery });
  // The save banner is not debug chrome: it is on screen whenever saving fails.
  const saves = mountSaveErrorBanner({ parent: root, status: options.saves });
  debugChrome.register(eraseAll);
  return {
    dispose(): void {
      saves.dispose();
      gallery.dispose();
      eraseAll.dispose();
      history.dispose();
      settingsBar.dispose();
      colourControls.dispose();
    },
  };
}

/** Builds the drawing session, split out to keep `createDrawingApp` small. */
function createSession(options: {
  readonly state: AppState;
  readonly cache: TileCache;
  readonly scheduler: FrameScheduler;
  readonly settings: ReturnType<typeof createSettingsStore>;
}): DrawingSession {
  const { state, cache, scheduler, settings } = options;
  return createDrawingSession({
    camera: () => state.camera,
    requestFrame: () => {
      scheduler.requestFrame();
    },
    toWorld: createToWorld(() => state.camera),
    onTile: cacheTileInto(cache),
    // An edit at a coarse LOD makes every resident finer tile of its region
    // stale; drop them so a later zoom-in rebuilds them from the scene instead
    // of compositing pre-edit ink (ADR 0011).
    onInvalidate: (rect, lod) => {
      cache.dropFinerThan(rect, lod);
    },
    // A whole-drawing clear changes every cached tile, and its union rect is
    // unbounded; flushing the cache lets the frame body re-rasterize what is
    // visible from the now-empty scene (ADR 0011).
    invalidateAllTiles: () => {
      cache.clear();
    },
    settings,
  });
}

/**
 * Builds the "Erase all" button's view of the session.
 *
 * The button lives in `ui`, which may not import `scene` (AGENTS.md §7), so the
 * predicate and command arrive as callbacks. `subscribe` uses the **edit**
 * subscription, not the history one: every event that can change whether the
 * drawing is empty — a commit, an erase, an undo, a redo, a clear, and a
 * document load — reaches the store's edit observer. The history subscription
 * misses a load, which would leave the button disabled on a reloaded drawing.
 */
function createEraseAllControls(drawing: DrawingSession): EraseAllControls {
  return {
    canEraseAll: () => drawing.canEraseAll(),
    eraseAll: () => {
      drawing.eraseAll();
    },
    subscribe: (listener) => drawing.subscribeEdits(listener),
  };
}

/**
 * Builds the real, persisted settings store.
 *
 * `localStorage` is optional at runtime (private mode, a blocked context), so the
 * adapter folds a missing store into in-memory behaviour: the tray still works,
 * it just forgets across reloads.
 */
function createSettingsStore(): ToolSettingsStore {
  return new ToolSettingsStore(
    createLocalStorage(TOOL_SETTINGS_STORAGE_KEY, findLocalStorage() ?? null),
  );
}

/**
 * Builds the callbacks input needs from the drawing session.
 *
 * Split from {@link createDrawingApp} for the AGENTS.md §6 size limit, and
 * because this is the one place the input layer's *vocabulary* (keys, CSS
 * pixels) is translated into the session's (tools, world points). Input still
 * never draws: the cursor is a stored position the frame body renders later.
 */
function createToolSink(drawing: DrawingSession, state: AppState): ToolSink {
  return {
    router: drawing.router,
    undo: () => drawing.undoOne(state.camera),
    redo: () => drawing.redoOne(state.camera),
    selectTool: (key: string): boolean => {
      const tool = toolForShortcut(key);
      if (tool === undefined) {
        return false;
      }
      drawing.setTool(tool);
      return true;
    },
    trackEraser: (xPx: number, yPx: number): void => {
      // Only the eraser shows a cursor; forwarding for the pen would put a ring
      // around the pointer while drawing, which is not ink feedback.
      if (drawing.activeTool() !== 'eraser') {
        return;
      }
      // Project here, outside the frame loop, and hand the session a world point
      // as data — the input handler still does no drawing.
      drawing.setEraserCursor(screenToWorld(state.camera, xPx, yPx));
    },
  };
}

/**
 * Builds the history buttons' view of the session.
 *
 * The buttons live in `ui`, which may not import `scene` or `app`
 * (AGENTS.md §7), so the session's methods are passed as plain callbacks. Undo
 * and redo go through `undoOne`/`redoOne` — the same calls ctrl+z makes — so
 * the button and the shortcut cannot diverge, and both dirty the tiles the
 * reversed object occupied.
 */
function createHistoryControls(drawing: DrawingSession, state: AppState): HistoryControls {
  return {
    canUndo: () => drawing.canUndo(),
    canRedo: () => drawing.canRedo(),
    undo: () => {
      drawing.undoOne(state.camera);
    },
    redo: () => {
      drawing.redoOne(state.camera);
    },
    subscribe: (listener) => drawing.subscribeHistory(listener),
  };
}

/**
 * Builds the tile sink the drawing session writes into.
 *
 * The session's sink is typed `unknown` so it stays testable without a canvas.
 * Production's rasterizer always produces an `ImageBitmap`, so a non-bitmap here
 * is a wiring bug and must not be cached silently: the cache would then evict a
 * sentinel and crash later, far from the cause.
 */
function cacheTileInto(cache: TileCache): (tile: TileKey, bitmap: unknown) => void {
  return (tile, bitmap) => {
    if (!(bitmap instanceof ImageBitmap)) {
      throw new TypeError('drawing: tile sink received a non-ImageBitmap payload');
    }
    cache.set(tile, bitmap);
  };
}

/**
 * The overlay's 2D context.
 *
 * @throws Error when the context is unavailable; the shell cannot draw an
 *   overlay without it, and silently drawing no preview is worse than failing at
 *   boot where the message is actionable.
 */
function getOverlayContext(shell: AppPieces['shell']): CanvasRenderingContext2D {
  const ctx = shell.overlayCanvas.getContext('2d');
  if (ctx === null) {
    throw new Error('bootstrap: overlay 2d context unavailable');
  }
  return ctx;
}

/**
 * Rasterizes visible tiles that are not resident yet, within the frame budget.
 *
 * This is the *pan* fill: a tile revealed by a pan has never been drawn, so it is
 * not dirty — it is simply absent. Tiles made dirty by an edit are drained
 * earlier in the frame body, so edited ink takes precedence and a pan never
 * shows stale content in a region that was just edited.
 */
function createDrawingTileFiller(deps: DrawingTileFillerDeps): () => void {
  const { state, cache, scheduler, drawing } = deps;
  // One surface for the whole app: creating an OffscreenCanvas per tile would
  // allocate 512² buffers on every pan step (AGENTS.md §10).
  const rasterizer = createSceneRasterizer({
    surface: createRasterSurface(state.camera),
    styleOf: (id) => drawing.styles.get(id),
    objectsInTile: (tile) => drawing.store.queryVisible(tileWorldRectOf(tile)),
  });
  return (): void => {
    const deadline = performance.now() + RASTER_BUDGET_MS;
    for (const tile of visibleTiles(state.camera) as readonly TileKey[]) {
      if (cache.has(tile)) {
        continue;
      }
      if (performance.now() >= deadline) {
        scheduler.requestFrame();
        return;
      }
      cache.set(tile, rasterizer.rasterize(tile));
    }
  };
}

/** What the pan filler needs: the scene to query, plus the loop and cache. */
interface DrawingTileFillerDeps {
  readonly state: AppState;
  readonly cache: TileCache;
  readonly scheduler: FrameScheduler;
  readonly drawing: DrawingSession;
}

/** The world rect a tile covers, for the scene query. */
function tileWorldRectOf(tile: TileKey): WorldRect {
  return tileWorldRect(tile);
}
