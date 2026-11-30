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
import type { DirtyTileQueue } from './dirty-tile-queue.ts';

/** What an undo or redo needs to invalidate what it changed. */
export interface UndoInvalidationDeps {
  readonly undo: UndoStack;
  readonly store: SceneStore;
  readonly queue: DirtyTileQueue;
  readonly camera: CameraState;
}

/**
 * Reverses one edit, dirtying the tiles its object occupied.
 *
 * @param deps - The history, the scene, the tile queue, and the current camera.
 * @returns True when an edit was reversed; false when there was none.
 */
export function undoEdit(deps: UndoInvalidationDeps): boolean {
  const { undo, store, queue, camera } = deps;
  // Discard the rect accumulated by earlier edits first. The store unions every
  // edit's bbox into one rect that a *frame* consumes; when no frame has run
  // between two undos, that rect still holds the previous edit's bbox, and
  // reading after the undo would invalidate the wrong tiles.
  store.takeDirty();
  if (!undo.undo(store)) {
    return false;
  }
  // Read the rect the undo itself produced, which is what changed on screen.
  queue.pushRect(store.takeDirty(), idealLod(camera));
  return true;
}

/**
 * Re-applies one undone edit, dirtying the tiles its object occupied.
 *
 * @param deps - The history, the scene, the tile queue, and the current camera.
 * @returns True when an edit was re-applied; false when there was none.
 */
export function redoEdit(deps: UndoInvalidationDeps): boolean {
  const { undo, store, queue, camera } = deps;
  store.takeDirty();
  if (!undo.redo(store)) {
    return false;
  }
  queue.pushRect(store.takeDirty(), idealLod(camera));
  return true;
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
  const { undo, store, queue, router, requestFrame } = deps;
  return {
    undo: (camera: CameraState): boolean => {
      if (router.activePointer() !== null) {
        return false;
      }
      const changed = undoEdit({ undo, store, queue, camera });
      if (changed) {
        requestFrame();
      }
      return changed;
    },
    redo: (camera: CameraState): boolean => {
      if (router.activePointer() !== null) {
        return false;
      }
      const changed = redoEdit({ undo, store, queue, camera });
      if (changed) {
        requestFrame();
      }
      return changed;
    },
  };
}

/** Re-exported so `drawing.ts` keeps one import for the tile-key type. */
export type { TileKey };
