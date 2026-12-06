/**
 * The drawing session as the app mounts it (plan M2-4…M2-8, M2-10, M2-11, M2-14).
 *
 * This is the composition root's view of drawing: it owns the scene, the style
 * table, the undo stack, the tool session, and the dirty-tile queue, and it
 * exposes the two things the rest of the app needs — a tool sink for input and a
 * `renderFrame`/`drawOverlay` pair for the frame body.
 *
 * Everything interesting lives in the modules it wires together; this file is
 * deliberately mechanical. What it does encode is the **ordering contract** that
 * no single module can state on its own:
 *
 * 1. Input appends samples and asks for a frame. It never rasterizes.
 * 2. The frame body first drains dirty tiles within a time budget, then
 *    composites, then draws the overlay.
 * 3. A commit enqueues its tiles and clears the overlay; the next frame
 *    rasterizes them.
 *
 * The policy that turns a tool's current settings into a style row lives in
 * `style-resolver.ts` — `scene` owns the deduplicated table, `tool-settings`
 * owns the user's choices, and neither may import the other (AGENTS.md §7). The
 * active tool and its switch rules live in `tool-selection.ts`, and the defaults
 * a headless session falls back to live in `drawing-defaults.ts`; this file
 * assembles them.
 *
 * The queue is keyed by tile and drained centre-out, so the tile under the
 * user's focus sharpens first when a zoom or a large edit dirties many tiles
 * (plan §5.6).
 */

import type { CameraState } from '../camera/index.ts';
import { idealLod, type SceneRasterizer, type TileKey } from '../render/index.ts';
import { SceneStore, StyleTable, UndoStack, layerId, type StyleSpec } from '../scene/index.ts';
import {
  EraserTool,
  ToolSession,
  type PenSample,
  type ToolKind,
  type WorldPoint,
} from '../tools/index.ts';
import type { ToolSettingsStore } from '../tool-settings/index.ts';
import { ToolInputRouter } from '../input/index.ts';
import { DirtyTileQueue, type TileProducer } from './dirty-tile-queue.ts';
import { createHistoryCommands } from './undo-invalidation.ts';
import { createToolHost } from './tool-host.ts';
import { createEraserRadiusWorld } from './eraser-radius.ts';
import type { WorldRect } from '../shared/index.ts';
import { createObjectIdFactory } from './object-id-factory.ts';
import { canEraseAll as hasArtwork, eraseAll as eraseWholeDrawing } from './erase-all.ts';
import type { EraseAllDeps } from './erase-all.ts';
import { createDefaultRasterizer, createDefaultSettings } from './drawing-defaults.ts';
import { createStyleResolver } from './style-resolver.ts';
import { selectTool, type ToolSelection } from './tool-selection.ts';

/** One base layer until layers are user-visible (ADR 0006). */
const BASE_LAYER = layerId('base');

/**
 * What the frame body gets from the drawing session.
 *
 * The tile payload is typed `unknown` because the session never reads it: the
 * producer makes it and the sink disposes of it, so no cast is required on
 * either side and the queueing rules are testable under the `node` environment
 * where `ImageBitmap` cannot be constructed. Production passes `ImageBitmap`
 * through the same seam without this module knowing its type.
 */
export interface DrawingSession {
  /** The input router, wired to the pen tool. */
  readonly router: ToolInputRouter;
  /** The scene, for the renderer's object queries and the HUD's counts. */
  readonly store: SceneStore;
  /** The style table, for resolving a stroke to its style at raster time. */
  readonly styles: StyleTable;
  /** The undo stack, for the keyboard undo/redo path. */
  readonly undo: UndoStack;
  /** Rasterizes queued dirty tiles within the frame's time budget. */
  drainDirtyTiles(deadlineMs: number, nowMs: number): number;
  /** Marks every visible tile dirty, e.g. after a camera LOD change. */
  invalidateVisible(tiles: readonly TileKey[]): void;
  /**
   * Queues the tiles a world rect covers at the current LOD plus its ancestors.
   *
   * For content that enters the scene outside the commit path — a document load,
   * whose objects are applied before autosave attaches — so the loaded ink
   * rasterizes without waiting for an unrelated edit (ADR 0004's rule applied to
   * non-edit content).
   */
  invalidateWorld(rect: WorldRect): void;
  /** The in-progress stroke as flat world pairs, for the overlay. */
  previewPoints(): readonly number[];
  /**
   * The in-progress stroke's pressure channel, one value per preview point.
   *
   * `undefined` when the pointer reports no pressure. The overlay needs it to
   * rebuild the preset's real width while drawing, so the preview matches the
   * committed stroke (M2-5, M2-10).
   */
  previewPressures(): readonly number[] | undefined;
  /** The active style, for the overlay colour. */
  activeStyle(): StyleSpec;
  /** True while a stroke is being collected. */
  isDrawing(): boolean;
  /** Reverses one edit and dirties the tiles it touches. */
  undoOne(camera: CameraState): boolean;
  /** Re-applies one undone edit and dirties the tiles it touches. */
  redoOne(camera: CameraState): boolean;
  /** True when there is an edit to reverse; drives the undo button. */
  canUndo(): boolean;
  /** True when there is an undone edit to re-apply; drives the redo button. */
  canRedo(): boolean;
  /**
   * Subscribes to history-state changes.
   *
   * Chrome mirrors `canUndo`/`canRedo` and needs to update exactly when they
   * change — not per frame (AGENTS.md §10) and not through a framework
   * (AGENTS.md §7). Forwarded from the undo stack, so a commit, an erase, an
   * undo, and a redo all report.
   *
   * @param listener - Called after every state-changing history operation.
   * @returns An unsubscribe function.
   */
  subscribeHistory(listener: () => void): () => void;
  /** Number of tiles waiting to be rasterized. */
  pendingTileCount(): number;
  /** The tool the next pointer gesture feeds (plan §7, M2-9). */
  activeTool(): ToolKind;
  /** Switches tools; cancels any stroke in progress, since it belonged to the old tool. */
  setTool(tool: ToolKind): void;
  /** Eraser radius in world units, for sizing the overlay cursor. */
  eraserRadiusWorld(): number;
  /** Whether the eraser probe would remove something at this world point. */
  eraserOverInk(point: WorldPoint): boolean;
  /** Moves the eraser cursor, or hides it with `null`. Asks for a frame. */
  setEraserCursor(point: WorldPoint | null): void;
  /** The eraser cursor's world position, or `undefined` when hidden. */
  eraserCursor(): WorldPoint | undefined;
  /** The settings store the tray edits; the session re-reads it per commit. */
  settings(): ToolSettingsStore;
  /**
   * Removes every object in the drawing as one undoable action.
   *
   * The whole clear is one history entry (one undo brings it back) and the tile
   * cache is flushed rather than re-rasterized by rect — the union of every
   * stroke's bbox can span the world bound (ADR 0011). Refused while a gesture
   * is in progress, like undo and redo.
   *
   * @returns True when something was removed; false on an empty drawing.
   */
  eraseAll(): boolean;
  /** True when there is artwork to erase; drives the "Erase all" button. */
  canEraseAll(): boolean;
  /**
   * Subscribes to every accepted scene edit, including a document load.
   *
   * Chrome that mirrors "is the drawing empty?" needs this rather than
   * {@link subscribeHistory}: a load applies objects through `store.apply`
   * without touching the undo stack, so a reloaded drawing would otherwise leave
   * the erase button disabled. A commit, an erase, a clear, an undo, a redo, and
   * a load all report here.
   *
   * @param listener - Called after every accepted mutation.
   * @returns An unsubscribe function.
   */
  subscribeEdits(listener: () => void): () => void;
}

export interface DrawingSessionOptions {
  /** Reads the current camera; called at commit time for the LOD. */
  readonly camera: () => CameraState;
  /** The frame wake. Every input path calls it, never renders. */
  readonly requestFrame: () => void;
  /** Maps CSS pixels to a world sample, supplied by the app (camera projection). */
  readonly toWorld: (xPx: number, yPx: number, pressure: number | undefined) => PenSample;
  /**
   * Sink for each rasterized tile; production hands it to the tile cache.
   *
   * The payload is `unknown` rather than `ImageBitmap` because this module never
   * reads it — the producer makes it and the consumer stores it. That keeps the
   * queueing rules testable under `node`, where `ImageBitmap` cannot be built,
   * without a cast on either side of the seam.
   */
  readonly onTile: (tile: TileKey, bitmap: unknown) => void;
  /**
   * Called for an edit's rect at its ideal LOD so the sink can drop finer tiles.
   *
   * An edit made while zoomed out is rasterized into coarse tiles; any resident
   * finer tile of the same region still holds pre-edit content and would be
   * composited after zooming back in. The sink (the cache) drops them and the
   * next reveal rebuilds them from the current scene. Optional so a test with a
   * recording sink does not need a cache; the app always supplies it.
   */
  readonly onInvalidate?: (rect: WorldRect, lod: number) => void;
  /**
   * Overrides the tile producer.
   *
   * Defaults to the real offscreen rasterizer, which needs a canvas — unavailable
   * under the `node` test environment. A test passes its own producer so the
   * queueing and budget rules are testable without a canvas.
   */
  readonly rasterizer?: TileProducer;
  /**
   * The user's per-tool settings.
   *
   * Optional so a test that only cares about the commit path can omit it; the
   * session then builds one on in-memory storage, which behaves exactly like a
   * fresh install (black ink, ink preset). The app always supplies the real one.
   */
  readonly settings?: ToolSettingsStore;
  /**
   * Empties every cached tile, for a whole-drawing clear and its undo/redo.
   *
   * Production passes `cache.clear()`. A clear changes every tile, and the union
   * of every stroke's bbox is not a usable invalidation rect, so the cache is
   * flushed and the frame body re-rasterizes what is visible (ADR 0011). Absent
   * for a test or headless caller with no cache; the session then leaves tile
   * invalidation to its caller.
   */
  readonly invalidateAllTiles?: () => void;
}

/**
 * Builds the drawing session.
 *
 * @param options - Camera access, the frame wake, and the tile sink.
 * @returns The session, ready to be handed to input and the frame body.
 */
export function createDrawingSession(options: DrawingSessionOptions): DrawingSession {
  const { camera, requestFrame, toWorld, onTile } = options;
  const settings = options.settings ?? createDefaultSettings();
  const store = new SceneStore();
  const styles = new StyleTable();
  const undo = new UndoStack();
  const styleFor = createStyleResolver(styles, settings, camera);
  const toolState: ToolSelection = { current: settings.activeTool(), cursor: null };

  // The default rasterizer needs an offscreen canvas, absent under `node`; a
  // test injects a producer instead so the queueing rules stay testable.
  const rasterizer = options.rasterizer || createDefaultRasterizer(camera, styles, store);

  // The queue notifies the sink of every rect invalidation so resident finer
  // tiles of the same region are dropped rather than composited as stale ink
  // after the camera zooms back in (ADR 0011).
  const queue = new DirtyTileQueue(onTile, options.onInvalidate);
  const tools = buildGesturePath({
    store,
    styles,
    undo,
    queue,
    camera,
    requestFrame,
    toWorld,
    styleFor,
    toolState,
    settings,
  });
  return assembleSession({
    ...tools,
    store,
    styles,
    undo,
    queue,
    rasterizer,
    settings,
    toolState,
    camera,
    requestFrame,
    ...(options.invalidateAllTiles === undefined
      ? {}
      : { invalidateAllTiles: options.invalidateAllTiles }),
  });
}

/**
 * Builds the input-facing half of a session: the tool session, the eraser, its
 * live radius, and the router that arbitrates between them.
 *
 * Extracted from {@link createDrawingSession} for the AGENTS.md §6 size limit;
 * the split is also the real seam: everything here exists to turn a pointer
 * gesture into a scene edit, and it is the only part a non-drawing app would
 * replace.
 *
 * @param options - Scene, style table, undo, queue, camera, and settings.
 * @returns The tool session, eraser, router, and the eraser's radius reader.
 */
function buildGesturePath(options: {
  readonly store: SceneStore;
  readonly styles: StyleTable;
  readonly undo: UndoStack;
  readonly queue: DirtyTileQueue;
  readonly camera: () => CameraState;
  readonly requestFrame: () => void;
  readonly toWorld: DrawingSessionOptions['toWorld'];
  readonly styleFor: (tool: ToolKind) => number;
  readonly toolState: ToolSelection;
  readonly settings: ToolSettingsStore;
}): {
  readonly session: ToolSession;
  readonly eraser: EraserTool;
  readonly router: ToolInputRouter;
  readonly eraserRadiusWorld: () => number;
} {
  const { store, styles, undo, queue, camera, requestFrame, toWorld } = options;
  const { styleFor, toolState, settings } = options;
  const session = createToolSession({
    store,
    undo,
    styles,
    styleId: styleFor(settings.activeTool()),
    camera,
    styleFor,
    toolState,
  });
  const eraserRadiusWorld = createEraserRadiusWorld(
    () => settings.forTool('eraser').widthPx,
    camera,
  );
  const eraser = createEraser({
    store,
    undo,
    styles,
    queue,
    camera,
    requestFrame,
    radiusWorld: eraserRadiusWorld,
  });
  const router = new ToolInputRouter(
    createToolHost({ session, eraser, toolState, toWorld, requestFrame, queue, camera }),
  );
  return { session, eraser, router, eraserRadiusWorld };
}

/** Collaborators {@link createToolSession} closes over. */
interface ToolSessionPieces {
  readonly store: SceneStore;
  readonly undo: UndoStack;
  readonly styles: StyleTable;
  readonly styleId: number;
  readonly camera: () => CameraState;
  readonly styleFor: (tool: ToolKind) => number;
  readonly toolState: ToolSelection;
}

/**
 * Builds the pen session with a live style callback.
 *
 * Extracted from {@link createDrawingSession} for the AGENTS.md §6 function-size
 * limit. The callback is the whole point of this function: it is how the tray's
 * per-tool settings reach the tool session without `tools` importing
 * `tool-settings` (AGENTS.md §7). `ToolSession` reads it once per gesture and on
 * every `activeStyle`, so the overlay preview and the committed stroke always
 * agree.
 */
function createToolSession(pieces: ToolSessionPieces): ToolSession {
  const { store, undo, styles, styleId, camera, styleFor, toolState } = pieces;
  return new ToolSession({
    store,
    undo,
    styles,
    styleId,
    // The clock is read once per commit, for identity only; ids sort by the
    // gesture's millisecond, which is the renderer's tie-break for paint order.
    nextId: createObjectIdFactory({ clock: () => Date.now() }),
    layerId: BASE_LAYER,
    z: 0,
    camera,
    resolveStyleId: () => styleFor(toolState.current),
  });
}

/** Collaborators the eraser's invalidation path needs. */
interface EraserPieces {
  readonly store: SceneStore;
  readonly undo: UndoStack;
  readonly styles: StyleTable;
  readonly queue: DirtyTileQueue;
  readonly camera: () => CameraState;
  readonly requestFrame: () => void;
  /** The eraser's live world radius (see `eraser-radius.ts`). */
  readonly radiusWorld: () => number;
}

/**
 * Builds the whole-stroke eraser and its tile invalidation.
 *
 * The `onErase` callback is where an erase becomes visible. The removal already
 * went through `store.apply`, so the store's dirty rect holds the removed
 * strokes' bboxes; queuing them at the ideal LOD *and* their coarser ancestors
 * is ADR 0004's rule — a cached ancestor is composited as a fallback while the
 * ideal tile renders, so a stale one is visible content.
 */
function createEraser(pieces: EraserPieces): EraserTool {
  const { store, undo, styles, queue, camera, requestFrame, radiusWorld } = pieces;
  return new EraserTool({
    store,
    undo,
    styles,
    radiusWorld,
    onErase: () => {
      const dirty = store.takeDirty();
      const lod = idealLod(camera());
      // `pushRect` also notifies the sink, which drops the now-stale finer tiles
      // covering the same region (ADR 0011).
      queue.pushRect(dirty, lod);
      queue.pushAncestors(dirty, lod);
      requestFrame();
    },
  });
}

/** Everything {@link assembleSession} closes over. */
interface SessionPieces {
  readonly router: ToolInputRouter;
  readonly store: SceneStore;
  readonly styles: StyleTable;
  readonly undo: UndoStack;
  readonly queue: DirtyTileQueue;
  readonly rasterizer: TileProducer;
  readonly session: ToolSession;
  readonly eraser: EraserTool;
  readonly settings: ToolSettingsStore;
  readonly toolState: ToolSelection;
  readonly camera: () => CameraState;
  readonly requestFrame: () => void;
  /** The eraser's live world radius, shared with the overlay cursor. */
  readonly eraserRadiusWorld: () => number;
  /** Empties the cache for a bulk clear; see {@link DrawingSessionOptions}. */
  readonly invalidateAllTiles?: () => void;
}

/**
 * Builds the public session object from its collaborators.
 *
 * Split from {@link createDrawingSession} for the AGENTS.md §6 size limit, and
 * because "construct the parts" and "expose the operations" are two ideas. The
 * tool selection mutates `toolState`, which the host also reads, so both see one
 * source of truth rather than two copies that can disagree.
 */
function assembleSession(pieces: SessionPieces): DrawingSession {
  return {
    ...assembleSceneView(pieces),
    ...assembleGestureView(pieces),
  };
}

/** The scene/history half of the session's public surface. */
type SceneView = Pick<
  DrawingSession,
  | 'router'
  | 'store'
  | 'styles'
  | 'undo'
  | 'drainDirtyTiles'
  | 'invalidateVisible'
  | 'invalidateWorld'
  | 'undoOne'
  | 'redoOne'
  | 'canUndo'
  | 'canRedo'
  | 'subscribeHistory'
  | 'subscribeEdits'
  | 'pendingTileCount'
>;

/** The overlay/tool/erase half of the session's public surface. */
type GestureView = Pick<
  DrawingSession,
  | 'previewPoints'
  | 'previewPressures'
  | 'activeStyle'
  | 'isDrawing'
  | 'activeTool'
  | 'setTool'
  | 'eraserRadiusWorld'
  | 'eraserOverInk'
  | 'setEraserCursor'
  | 'eraserCursor'
  | 'settings'
  | 'eraseAll'
  | 'canEraseAll'
>;

/**
 * Builds the scene and history operations: what the frame body and the history
 * buttons read.
 *
 * Split from {@link assembleGestureView} for the AGENTS.md §6 size limit; the
 * seam is real, since these are the operations that touch tiles and history
 * while the gesture half only touches the overlay and the active tool.
 */
function assembleSceneView(pieces: SessionPieces): SceneView {
  const { router, store, styles, undo, queue, rasterizer } = pieces;
  const { camera, requestFrame, invalidateAllTiles } = pieces;
  const invalidate = invalidateAllTiles === undefined ? {} : { invalidateAllTiles };
  const history = createHistoryCommands({
    undo,
    store,
    queue,
    router,
    requestFrame,
    ...invalidate,
  });
  return {
    router,
    store,
    styles,
    undo,
    drainDirtyTiles: (deadlineMs: number, nowMs: number): number =>
      queue.drain(deadlineMs, nowMs, rasterizer),
    invalidateVisible: (tiles: readonly TileKey[]): void => {
      queue.pushAll(tiles);
    },
    invalidateWorld: (rect: WorldRect): void => {
      const lod = idealLod(camera());
      queue.pushRect(rect, lod);
      queue.pushAncestors(rect, lod);
      requestFrame();
    },
    undoOne: (current: CameraState): boolean => history.undo(current),
    redoOne: (current: CameraState): boolean => history.redo(current),
    canUndo: () => undo.canUndo(),
    canRedo: () => undo.canRedo(),
    subscribeHistory: (listener: () => void): (() => void) => undo.subscribe(listener),
    subscribeEdits: (listener: () => void): (() => void) => store.observeEdits(listener),
    pendingTileCount: () => queue.size(),
  };
}

/** Builds the tool, overlay, and erase-all operations. */
function assembleGestureView(pieces: SessionPieces): GestureView {
  const { store, undo, queue, router, session, eraser } = pieces;
  const { settings, toolState, requestFrame, eraserRadiusWorld } = pieces;
  const eraseDeps: EraseAllDeps = {
    store,
    undo,
    queue,
    router,
    requestFrame,
    invalidateAllTiles: pieces.invalidateAllTiles ?? noop,
  };
  return {
    previewPoints: () => session.previewPoints(),
    previewPressures: () => session.previewPressures(),
    activeStyle: () => session.activeStyle(),
    isDrawing: () => session.isDrawing(),
    activeTool: () => toolState.current,
    setTool: (tool: ToolKind): void => {
      selectTool({ session, toolState, settings, requestFrame }, tool);
    },
    eraserRadiusWorld: () => eraserRadiusWorld(),
    eraserOverInk: (point: WorldPoint): boolean => eraser.wouldEraseAt(point),
    setEraserCursor: (point: WorldPoint | null): void => {
      toolState.cursor = point;
      requestFrame();
    },
    eraserCursor: () => toolState.cursor ?? undefined,
    settings: () => settings,
    eraseAll: () => eraseWholeDrawing(eraseDeps),
    canEraseAll: () => hasArtwork(store),
  };
}

/** A no-op used when a headless session supplies no cache flush. */
function noop(): void {
  // Intentionally empty: the caller owns tile invalidation in this configuration.
}

/** Re-exported for the frame body, which needs the style lookup type. */
export type { SceneRasterizer };
export type { StyleSpec };
