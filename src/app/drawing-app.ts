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
import { screenToWorld } from '../camera/index.ts';
import { attachInput, type ToolSink } from '../input/index.ts';
import { toolForShortcut } from '../tools/index.ts';
import {
  TOOL_SETTINGS_STORAGE_KEY,
  ToolSettingsStore,
  createLocalStorage,
  findLocalStorage,
} from '../tool-settings/index.ts';
import { mountPaletteTray } from '../ui/index.ts';
import {
  createRasterSurface,
  createSceneRasterizer,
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
import { createFrameBody } from './frame.ts';
import type { App } from './main.ts';

/** Main-thread milliseconds per frame the pan fill may use (plan §5.4). */
const RASTER_BUDGET_MS = 4;

/**
 * Builds the drawing app.
 *
 * @param pieces - Shared scaffolding: shell, contexts, camera, cache, renderer.
 * @returns The app, with input wired to the pen and the frame body to the scene.
 * @throws Error when the overlay context is unavailable.
 */
export function createDrawingApp(pieces: AppPieces): App {
  const { shell, sceneCtx, state, cache, renderer, hud, scheduler } = pieces;
  const overlayCtx = getOverlayContext(shell);
  const settings = createSettingsStore();
  const drawing = createDrawingSession({
    camera: () => state.camera,
    requestFrame: () => {
      scheduler.requestFrame();
    },
    toWorld: createToWorld(() => state.camera),
    onTile: cacheTileInto(cache),
    settings,
  });

  const input = attachInput(
    shell.container,
    createInputHost(state, scheduler),
    createToolSink(drawing, state),
  );
  const ensureVisibleTiles = createDrawingTileFiller({ state, cache, scheduler, drawing });
  const tray = mountPaletteTray({ parent: shell.root, settings });
  scheduler.setFrameHandler(
    createFrameBody({
      state,
      cache,
      hud,
      renderer,
      sceneCtx,
      scheduler,
      ensureVisibleTiles,
      drawing,
      overlayCtx,
    }),
  );

  return {
    scheduler,
    input,
    cache,
    hud,
    renderer,
    detachUi: () => tray.dispose(),
    detachResize: listenForResize(() => {
      resizeCanvasPair(shell, state);
      // A dpr change moves the ideal LOD, so every visible tile is stale.
      scheduler.requestFrame();
    }, scheduler),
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
  const span = 512 / 2 ** tile.lod;
  return {
    minXWorld: tile.i * span,
    minYWorld: tile.j * span,
    maxXWorld: (tile.i + 1) * span,
    maxYWorld: (tile.j + 1) * span,
  };
}
