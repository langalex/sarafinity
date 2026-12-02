/**
 * Tile invalidation for undo and redo (plan §6.5, ADR 0004; M2-1, M2-8).
 *
 * Extracted from `drawing.ts` to keep that file inside the AGENTS.md §6 size
 * limit, and because the ordering rule here is subtle enough to deserve a name.
 * `RENDERING.md` states it as two paths that consume the store's dirty rect, and
 * both must read it in the same order:
 *
 * 1. **Commit / erase** — the tool reports the stroke bbox.
 * 2. **Undo / redo** — discard the stored rect *first*, then apply the op, then
 *    read the rect the op produced.
 *
 * Reading before the mutation invalidates the *previous* edit's tiles. That was
 * a real bug: two undos with no frame in between re-rasterized the wrong
 * region, and `drawing-undo-invalidation.test.ts` now pins the order.
 */

import { idealLod, type TileKey } from '../render/index.ts';
import type { CameraState } from '../camera/index.ts';
import type { ToolInputRouter } from '../input/index.ts';
import type { SceneStore, UndoStack } from '../scene/index.ts';
import type { WorldRect } from '../shared/index.ts';
import type { DirtyTileQueue } from './dirty-tile-queue.ts';

/** What an undo or redo needs to invalidate what it changed. */
export interface UndoInvalidationDeps {
  readonly undo: UndoStack;
  readonly store: SceneStore;
  readonly queue: DirtyTileQueue;
  readonly camera: CameraState;
  /**
   * Empties the tile cache, for a history entry whose union rect is unusable.
   *
   * A bulk entry (a whole-drawing clear) covers an unbounded region; its union
   * rect would enumerate millions of tiles, so the cache is flushed instead and
   * the frame body re-rasterizes what is visible (ADR 0011). Absent for a
   * caller that never records a bulk entry.
   */
  readonly invalidateAllTiles?: () => void;
}

/**
 * Reverses one edit, dirtying the tiles its object occupied.
 *
 * @param deps - The history, the scene, the tile queue, and the current camera.
 * @returns True when an edit was reversed; false when there was none.
 */
export function undoEdit(deps: UndoInvalidationDeps): boolean {
  const { undo, store } = deps;
  // Discard the rect accumulated by earlier edits first. The store unions every
  // edit's bbox into one rect that a *frame* consumes; when no frame has run
  // between two undos, that rect still holds the previous edit's bbox, and
  // reading after the undo would invalidate the wrong tiles.
  store.takeDirty();
  const opCount = undo.undoOpCount();
  if (!undo.undo(store)) {
    return false;
  }
  // Read the rect the undo itself produced, which is what changed on screen.
  invalidateEntry(deps, opCount, store.takeDirty());
  return true;
}

/**
 * Re-applies one undone edit, dirtying the tiles its object occupied.
 *
 * @param deps - The history, the scene, the tile queue, and the current camera.
 * @returns True when an edit was re-applied; false when there was none.
 */
export function redoEdit(deps: UndoInvalidationDeps): boolean {
  const { undo, store } = deps;
  store.takeDirty();
  const opCount = undo.redoOpCount();
  if (!undo.redo(store)) {
    return false;
  }
  invalidateEntry(deps, opCount, store.takeDirty());
  return true;
}

/**
 * Invalidates the tiles a history entry changed.
 *
 * A single-op entry is an ordinary stroke edit and keeps ADR 0004's rule: the
 * ideal LOD plus its cached ancestors. A group entry has no usable union rect —
 * a whole-drawing clear spans the world bound — so the cache is flushed and the
 * visible tiles are re-rasterized from the scene. `invalidateAllTiles` is
 * optional so a caller (a unit test, a future headless use) that never records a
 * bulk entry does not have to supply one; if a group somehow reaches one, the
 * rect path is the fallback and remains correct, just potentially wide.
 */
function invalidateEntry(deps: UndoInvalidationDeps, opCount: number, dirtyWorld: WorldRect): void {
  const { queue, camera } = deps;
  if (opCount > 1 && deps.invalidateAllTiles !== undefined) {
    // Same reasoning as `eraseAll`: the queued rects predate a cache flush.
    queue.clear();
    deps.invalidateAllTiles();
    return;
  }
  const lod = idealLod(camera);
  queue.pushRect(dirtyWorld, lod);
}

/** The session's undo and redo entry points, guarded and loop-waking. */
export interface HistoryCommands {
  undo(camera: CameraState): boolean;
  redo(camera: CameraState): boolean;
}

/** Everything {@link createHistoryCommands} needs. */
export interface HistoryCommandDeps {
  readonly undo: UndoStack;
  readonly store: SceneStore;
  readonly queue: DirtyTileQueue;
  readonly router: ToolInputRouter;
  readonly requestFrame: () => void;
  /** Empties the cache for a bulk entry; see {@link UndoInvalidationDeps}. */
  readonly invalidateAllTiles?: () => void;
}

/**
 * Builds the undo/redo commands both the keyboard path and the buttons use.
 *
 * Two rules live here rather than at either call site:
 *
 * - **A gesture in progress refuses history operations.** Plan §6.5: "no undo
 *   *during* an active stroke; finish stroke first." The router knows whether a
 *   pointer claimed the canvas; that covers a pen stroke and an eraser drag
 *   alike, since both apply ops through the same pointer arbitration. Undo is
 *   refused rather than deferred — a queued undo would fire after a commit the
 *   user did not ask to be undone.
 * - **A history operation that changed the scene wakes the frame loop.** The
 *   tile queue only queues; it never schedules. The keyboard path already wakes
 *   the loop (`input/attach.ts`), and the buttons go through this same command,
 *   so neither can leave undone ink on screen waiting for unrelated input.
 *
 * @param deps - The history, the scene, the queue, the router, and the wake.
 * @returns The pair of commands.
 */
export function createHistoryCommands(deps: HistoryCommandDeps): HistoryCommands {
  const { undo, store, queue, router, requestFrame, invalidateAllTiles } = deps;
  const invalidate = invalidateAllTiles === undefined ? {} : { invalidateAllTiles };
  return {
    undo: (camera: CameraState): boolean => {
      if (router.activePointer() !== null) {
        return false;
      }
      const changed = undoEdit({ undo, store, queue, camera, ...invalidate });
      if (changed) {
        requestFrame();
      }
      return changed;
    },
    redo: (camera: CameraState): boolean => {
      if (router.activePointer() !== null) {
        return false;
      }
      const changed = redoEdit({ undo, store, queue, camera, ...invalidate });
      if (changed) {
        requestFrame();
      }
      return changed;
    },
  };
}

/** Re-exported so `drawing.ts` keeps one import for the tile-key type. */
export type { TileKey };
