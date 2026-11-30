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
 * The one piece of policy here is **how a tool's settings become a style row**.
 * `scene` owns the deduplicated table; `tool-settings` owns the user's choices;
 * neither may import the other (AGENTS.md §7 — settings are app state, `scene` is
 * a leaf). This file is the seam: it interns a `StyleSpec` from the active tool's
 * settings and hands the resulting id to `ToolSession`. Because interning is
 * value-deduplicated, drawing the same colour twice reuses one row, and a colour
 * change touches no existing stroke (plan §7.6).
 *
 * The queue is keyed by tile and drained centre-out, so the tile under the
 * user's focus sharpens first when a zoom or a large edit dirties many tiles
 * (plan §5.6).
 */

import type { CameraState } from '../camera/index.ts';
import {
  createRasterSurface,
  createSceneRasterizer,
  idealLod,
  type SceneRasterizer,
  type TileKey,
} from '../render/index.ts';
import {
  SceneStore,
  StyleTable,
  UndoStack,
  layerId,
  objectId,
  penPreset,
  type ObjectId,
  type StyleSpec,
} from '../scene/index.ts';
import {
  EraserTool,
  ToolSession,
  type PenSample,
  type ToolKind,
  type WorldPoint,
} from '../tools/index.ts';
import {
  InMemorySettingsStorage,
  ToolSettingsStore,
  type ToolSettings,
} from '../tool-settings/index.ts';
import { ToolInputRouter, type ToolHost } from '../input/index.ts';
import { DirtyTileQueue, type TileProducer } from './dirty-tile-queue.ts';
import { createHistoryCommands } from './undo-invalidation.ts';
import type { WorldRect } from '../shared/index.ts';

/**
 * Eraser radius in world units, about three pen widths.
 *
 * Plan §7.3 gives no number; the constraint is that it must be comfortably wider
 * than the pen's ink so a user can erase a stroke without pixel-hunting, and the
 * cursor must be visible at zoom 1. Twelve world units is a 24-unit circle at
 * 100% — roughly a fingertip at typical tablet dpi.
 */
const DEFAULT_ERASER_RADIUS_WORLD = 12;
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
  const styleId = styleFor(settings.activeTool());
  const toolState: ToolSelection = { current: settings.activeTool(), cursor: null };

  // The default rasterizer needs an offscreen canvas, absent under `node`; a
  // test injects a producer instead so the queueing rules stay testable.
  const rasterizer = options.rasterizer || createDefaultRasterizer(camera, styles, store);

  const queue = new DirtyTileQueue(onTile);
  const session = createToolSession({
    store,
    undo,
    styles,
    styleId,
    camera,
    styleFor,
    toolState,
  });
  const eraser = createEraser({ store, undo, styles, queue, camera, requestFrame });
  const router = new ToolInputRouter(
    createToolHost({ session, eraser, toolState, toWorld, requestFrame, queue, camera }),
  );
  return assembleSession({
    router,
    store,
    styles,
    undo,
    queue,
    rasterizer,
    session,
    eraser,
    settings,
    toolState,
    camera,
    requestFrame,
  });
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
    nextId: createIdFactory(),
    layerId: BASE_LAYER,
    z: 0,
    camera,
    resolveStyleId: () => styleFor(toolState.current),
  });
}

/**
 * Interns a tool's current settings into the style table.
 *
 * This is the seam described at the top of the file. Four rules it encodes:
 *
 * - **Blend is implied by the preset, not chosen freely.** The user picks a
 *   preset (ink/pencil/marker) and that preset owns the blend mode: a marker is
 *   always `multiply`. Letting blend float independently would let the UI build a
 *   "pencil that multiplies", which is not a thing the plan defines.
 * - **The width is converted from screen pixels to world units at this zoom**
 *   (ADR 0008). The setting is what the user should see under the pen, so it is
 *   divided by the camera zoom before it reaches the style table: at 4× zoom an
 *   8 px setting stores 2 world units, and the committed stroke looks the same
 *   thickness as one drawn at 1×. `scene` only ever knows world widths, so the
 *   conversion lives here, at the seam that has both the settings and the camera.
 * - **Interning is value-deduplicated**, so the table stays small and a commit
 *   costs a `Map` lookup in the common case.
 * - **Nothing is mutated.** An existing stroke holds its own style id; interning
 *   a new row cannot reach it (plan §7.6), and the same zoom therefore does not
 *   rewrite previously committed ink.
 *
 * @param styles - The document's style table.
 * @param settings - The user's per-tool settings.
 * @param camera - Reads the current camera; its zoom converts the width.
 * @returns A resolver from tool kind to an interned style id.
 */
function createStyleResolver(
  styles: StyleTable,
  settings: ToolSettingsStore,
  camera: () => CameraState,
): (tool: ToolKind) => number {
  return (tool: ToolKind): number => {
    const values: ToolSettings = settings.forTool(tool);
    const preset = penPreset(values.preset);
    // `screen = world × zoom`, so the on-screen setting divided by zoom is the
    // world width that renders at that thickness (ADR 0008). The camera clamps
    // zoom to [0.02, 256]; guarding here keeps a mis-wired camera callback from
    // handing `NaN` to the style table, which would reject the commit.
    const zoom = camera().zoom;
    const widthWorld = values.widthPx / (Number.isFinite(zoom) && zoom > 0 ? zoom : 1);
    return styles.intern({
      colorHex: values.colorHex,
      opacity: values.opacity,
      widthWorld,
      blend: preset.blend,
      preset: preset.id,
    });
  };
}

/**
 * Builds the settings a session uses when the app supplies none.
 *
 * In-memory storage means "a fresh install that does not remember": black ink on
 * the pen, exactly as the real store's defaults. Only a test or a headless caller
 * takes this path; the app passes the `localStorage`-backed store.
 */
function createDefaultSettings(): ToolSettingsStore {
  return new ToolSettingsStore(new InMemorySettingsStorage());
}

/** Collaborators the eraser's invalidation path needs. */
interface EraserPieces {
  readonly store: SceneStore;
  readonly undo: UndoStack;
  readonly styles: StyleTable;
  readonly queue: DirtyTileQueue;
  readonly camera: () => CameraState;
  readonly requestFrame: () => void;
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
  const { store, undo, styles, queue, camera, requestFrame } = pieces;
  return new EraserTool({
    store,
    undo,
    styles,
    radiusWorld: DEFAULT_ERASER_RADIUS_WORLD,
    onErase: () => {
      const dirty = store.takeDirty();
      const lod = idealLod(camera());
      queue.pushRect(dirty, lod);
      queue.pushAncestors(dirty, lod);
      requestFrame();
    },
  });
}

/**
 * Builds the production tile rasterizer, the one that needs an offscreen canvas.
 *
 * Kept in its own function so `createDrawingSession` reads as a list of parts
 * rather than a nest of canvas setup, and so the canvas dependency is a single
 * line a `node` test can skip by injecting its own producer.
 */
function createDefaultRasterizer(
  camera: () => CameraState,
  styles: StyleTable,
  store: SceneStore,
): SceneRasterizer {
  return createSceneRasterizer({
    surface: createRasterSurface(camera()),
    styleOf: (id) => styles.get(id),
    objectsInTile: (tile) => store.queryVisible(tileRect(tile)),
  });
}

/** Mutable tool selection plus the eraser cursor position. */
interface ToolSelection {
  current: ToolKind;
  /** The eraser cursor's world position; `null` while hidden. */
  cursor: WorldPoint | null;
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
  const { router, store, styles, undo, queue, rasterizer, session, eraser } = pieces;
  const { settings, toolState, camera, requestFrame } = pieces;
  const history = createHistoryCommands({ undo, store, queue, router, requestFrame });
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
    previewPoints: () => session.previewPoints(),
    activeStyle: () => session.activeStyle(),
    isDrawing: () => session.isDrawing(),
    undoOne: (current: CameraState): boolean => history.undo(current),
    redoOne: (current: CameraState): boolean => history.redo(current),
    canUndo: () => undo.canUndo(),
    canRedo: () => undo.canRedo(),
    subscribeHistory: (listener: () => void): (() => void) => undo.subscribe(listener),
    pendingTileCount: () => queue.size(),
    activeTool: () => toolState.current,
    setTool: (tool: ToolKind): void => {
      selectTool({ session, toolState, settings, requestFrame }, tool);
    },
    eraserRadiusWorld: () => DEFAULT_ERASER_RADIUS_WORLD,
    eraserOverInk: (point: WorldPoint): boolean => eraser.wouldEraseAt(point),
    setEraserCursor: (point: WorldPoint | null): void => {
      toolState.cursor = point;
      requestFrame();
    },
    eraserCursor: () => toolState.cursor ?? undefined,
    settings: () => settings,
  };
}

/** Collaborators tool switching needs. */
interface ToolSelectionDeps {
  readonly session: ToolSession;
  readonly toolState: ToolSelection;
  readonly settings: ToolSettingsStore;
  readonly requestFrame: () => void;
}

/**
 * Switches the active tool.
 *
 * Three rules, in order:
 *
 * 1. **A stroke in progress belongs to the tool that started it.** Switching
 *    mid-gesture discards it rather than committing it as the new tool.
 * 2. **The settings store follows the tool**, because colour is per tool: the
 *    tray's highlight and the next stroke's colour must move together.
 * 3. **Leaving the eraser hides its cursor**, or the ring follows the pointer
 *    as stale chrome.
 *
 * @param deps - The tool session, selection, settings, and frame wake.
 * @param tool - The tool to select.
 */
function selectTool(deps: ToolSelectionDeps, tool: ToolKind): void {
  const { session, toolState, settings, requestFrame } = deps;
  if (toolState.current === tool) {
    return;
  }
  session.cancel();
  toolState.current = tool;
  settings.setActiveTool(tool);
  if (tool !== 'eraser') {
    toolState.cursor = null;
  }
  requestFrame();
}

/** Collaborators the tool host needs; bundled to stay inside the §6 param limit. */
interface ToolHostDeps {
  readonly session: ToolSession;
  readonly eraser: EraserTool;
  readonly toolState: { current: ToolKind };
  readonly toWorld: (xPx: number, yPx: number, pressure: number | undefined) => PenSample;
  readonly requestFrame: () => void;
  readonly queue: DirtyTileQueue;
  readonly camera: () => CameraState;
}

/**
 * Builds the tool host the router drives.
 *
 * The host switches on the active tool, so the router's arbitration (which
 * pointer draws, palm rejection, coalescing) is shared and only the *effect* of
 * a gesture differs. That keeps the eraser from needing its own input path.
 *
 * Commit is the interesting case: it enqueues the reported tiles and asks for a
 * frame, so the ink appears in tiles on the next frame rather than synchronously
 * inside the input handler (plan §4.2 invariant 1). The eraser's tile queueing
 * lives in its `onErase` callback for the same reason.
 */
function createToolHost(deps: ToolHostDeps): ToolHost {
  const { session, eraser, toolState, toWorld, requestFrame, queue, camera } = deps;
  /** The world point the current erase gesture last reported. */
  let erasePoint: WorldPoint | null = null;

  return {
    toWorld,
    begin: (sample) => {
      if (toolState.current === 'eraser') {
        erasePoint = { xWorld: sample.xWorld, yWorld: sample.yWorld };
        eraser.eraseAt(erasePoint);
        return;
      }
      session.begin(sample);
    },
    update: (samples) => {
      if (toolState.current === 'eraser') {
        // Every coalesced sample is one erase probe: a fast drag must not skip
        // over a stroke between frames, so the batch is applied in full rather
        // than only at its last position.
        for (const sample of samples) {
          erasePoint = { xWorld: sample.xWorld, yWorld: sample.yWorld };
          eraser.eraseAt(erasePoint);
        }
        return;
      }
      session.update(samples);
    },
    end: (sample) => {
      if (toolState.current === 'eraser') {
        erasePoint = null;
        // The last sample of a tap or a short drag; `begin` already handled the
        // pointer-down position, and re-erasing is a no-op.
        eraser.eraseAt({ xWorld: sample.xWorld, yWorld: sample.yWorld });
        requestFrame();
        return;
      }
      const result = session.end(sample);
      if (result.stroke !== undefined) {
        // The commit reports tiles at the commit-time LOD. Coarser LODs are
        // invalidated lazily by the renderer when the camera reaches them
        // (plan M2-8 note), so only the ideal LOD is queued here.
        queue.pushAll(result.dirtyTiles);
        // Also invalidate the ancestors that may be composited as a fallback
        // while the ideal tile renders: a stale ancestor is visible content.
        queue.pushAncestors(result.dirtyWorld, idealLod(camera()));
      }
      requestFrame();
    },
    cancel: () => {
      erasePoint = null;
      session.cancel();
    },
    isDrawing: () => (toolState.current === 'eraser' ? erasePoint !== null : session.isDrawing()),
    requestFrame,
  };
}

/** A deterministic id factory: sortable and stable, no clock (AGENTS.md §6). */
function createIdFactory(): () => ObjectId {
  let next = 0;
  return () => {
    next += 1;
    return objectId(`stroke-${String(next).padStart(8, '0')}`);
  };
}

/** The world rect a tile covers, re-derived here to avoid a render import cycle. */
function tileRect(tile: TileKey): WorldRect {
  const span = 512 / 2 ** tile.lod;
  return {
    minXWorld: tile.i * span,
    minYWorld: tile.j * span,
    maxXWorld: (tile.i + 1) * span,
    maxYWorld: (tile.j + 1) * span,
  };
}

/** Re-exported for the frame body, which needs the style lookup type. */
export type { SceneRasterizer };
export type { StyleSpec };
