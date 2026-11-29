/**
 * The drawing session as the app mounts it (plan M2-4…M2-8).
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
  type ObjectId,
  type StyleSpec,
} from '../scene/index.ts';
import { ToolSession, type PenSample } from '../tools/index.ts';
import { ToolInputRouter, type ToolHost } from '../input/index.ts';
import { DirtyTileQueue, type TileProducer } from './dirty-tile-queue.ts';
import type { WorldRect } from '../shared/index.ts';

/** The palette default from plan Appendix C: black ink on first launch. */
const DEFAULT_INK_HEX = '#1a1a1a';
/** Pen width in world units; plan §7.5 puts size in tool settings, defaulting small. */
const DEFAULT_PEN_WIDTH_WORLD = 3;
/** Palette default is black; one base layer until layers are user-visible (plan §14.1). */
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
  /** Number of tiles waiting to be rasterized. */
  pendingTileCount(): number;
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
}

/**
 * Builds the drawing session.
 *
 * @param options - Camera access, the frame wake, and the tile sink.
 * @returns The session, ready to be handed to input and the frame body.
 */
export function createDrawingSession(options: DrawingSessionOptions): DrawingSession {
  const { camera, requestFrame, toWorld, onTile } = options;
  const store = new SceneStore();
  const styles = new StyleTable();
  const undo = new UndoStack();
  const styleId = styles.intern({
    colorHex: DEFAULT_INK_HEX,
    opacity: 1,
    widthWorld: DEFAULT_PEN_WIDTH_WORLD,
    blend: 'source-over',
  });

  const rasterizer =
    options.rasterizer ??
    createSceneRasterizer({
      surface: createRasterSurface(camera()),
      styleOf: (id) => styles.get(id),
      objectsInTile: (tile) => store.queryVisible(tileRect(tile)),
    });

  const queue = new DirtyTileQueue(onTile);
  const session = new ToolSession({
    store,
    undo,
    styles,
    styleId,
    nextId: createIdFactory(),
    layerId: BASE_LAYER,
    z: 0,
    camera,
  });

  const router = new ToolInputRouter(
    createToolHost({ session, toWorld, requestFrame, queue, camera }),
  );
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
    previewPoints: () => session.previewPoints(),
    activeStyle: () => session.activeStyle(),
    isDrawing: () => session.isDrawing(),
    undoOne: (current: CameraState): boolean => undoEdit(undo, store, queue, current),
    redoOne: (current: CameraState): boolean => redoEdit(undo, store, queue, current),
    pendingTileCount: () => queue.size(),
  };
}

/** Collaborators the tool host needs; bundled to stay inside the §6 param limit. */
interface ToolHostDeps {
  readonly session: ToolSession;
  readonly toWorld: (xPx: number, yPx: number, pressure: number | undefined) => PenSample;
  readonly requestFrame: () => void;
  readonly queue: DirtyTileQueue;
  readonly camera: () => CameraState;
}

/**
 * Builds the tool host the router drives.
 *
 * Commit is the interesting case: it enqueues the reported tiles and asks for a
 * frame, so the ink appears in tiles on the next frame rather than synchronously
 * inside the input handler (plan §4.2 invariant 1).
 */
function createToolHost(deps: ToolHostDeps): ToolHost {
  const { session, toWorld, requestFrame, queue, camera } = deps;
  return {
    toWorld,
    begin: (sample) => {
      session.begin(sample);
    },
    update: (samples) => {
      session.update(samples);
    },
    end: (sample) => {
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
      session.cancel();
    },
    isDrawing: () => session.isDrawing(),
    requestFrame,
  };
}

/** Reverses one edit, dirtying the tiles its object occupied. */
function undoEdit(
  undo: UndoStack,
  store: SceneStore,
  queue: DirtyTileQueue,
  camera: CameraState,
): boolean {
  const dirty = store.takeDirty();
  if (!undo.undo(store)) {
    return false;
  }
  queue.pushRect(dirty, idealLod(camera));
  return true;
}

/** Re-applies one undone edit, dirtying the tiles its object occupies. */
function redoEdit(
  undo: UndoStack,
  store: SceneStore,
  queue: DirtyTileQueue,
  camera: CameraState,
): boolean {
  const dirty = store.takeDirty();
  if (!undo.redo(store)) {
    return false;
  }
  queue.pushRect(dirty, idealLod(camera));
  return true;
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
