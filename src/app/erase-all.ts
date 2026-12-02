/**
 * Erasing the whole drawing, as one undoable action (the "Erase all" button).
 *
 * This is deliberately **not** the eraser tool run over every object. Three
 * things differ, and each is a rule rather than an optimisation:
 *
 * 1. **One history entry.** A clear is one user action, so a single undo must
 *    bring the whole drawing back. Every removal's inverse is recorded through
 *    `UndoStack.pushGroup`, never one `push` per stroke.
 * 2. **The tile cache is flushed, not re-rasterized by rect.** An edit's dirty
 *    rect is how ADR 0004 invalidates tiles, but the union of every stroke's
 *    bbox is a rectangle that can cover the whole world bound — at lod 0 that is
 *    millions of tiles, so `queue.pushRect` would enumerate them all. A clear
 *    changes every cached tile, so the honest invalidation is "the cache is
 *    empty": the frame body's pan fill re-rasterizes what is visible from the
 *    now-empty scene, while every other LOD is regenerated lazily as the camera
 *    reaches it (ADR 0011).
 * 3. **The store's dirty rect is consumed.** The removals union every stroke's
 *    bbox into the store's dirty rect. Nothing reads it for tiles (the cache was
 *    flushed), and leaving it would make the *next* edit inherit a rect that no
 *    longer corresponds to anything on screen.
 *
 * Like undo and redo, a clear is refused while a gesture is in progress: the
 * stroke under the pen is not in the scene yet, so the user would clear
 * everything except the line they are currently drawing.
 */

import type { ObjectId, SceneOp, SceneStore, UndoStack } from '../scene/index.ts';
import type { WorldRect } from '../shared/index.ts';
import type { ToolInputRouter } from '../input/index.ts';
import type { DirtyTileQueue } from './dirty-tile-queue.ts';

/** The world rect covering the document's bounded coordinate space (plan A5). */
const EVERYWHERE: WorldRect = {
  minXWorld: -1_000_000,
  minYWorld: -1_000_000,
  maxXWorld: 1_000_000,
  maxYWorld: 1_000_000,
};

/** Everything an erase-all needs. */
export interface EraseAllDeps {
  readonly store: SceneStore;
  readonly undo: UndoStack;
  readonly queue: DirtyTileQueue;
  readonly router: ToolInputRouter;
  /** Empties the tile cache; the caller repaints on the next frame. */
  readonly invalidateAllTiles: () => void;
  /** Wakes the frame loop after the scene changed. */
  readonly requestFrame: () => void;
}

/**
 * Removes every object in the scene as one undoable group.
 *
 * @param deps - The scene, history, tile queue, router, and frame wake.
 * @returns True when something was removed; false for an empty drawing or a
 *   gesture in progress.
 */
export function eraseAll(deps: EraseAllDeps): boolean {
  const { store, router } = deps;
  if (router.activePointer() !== null) {
    return false;
  }
  // Read the objects before mutating; the query is the one the renderer and the
  // snapshot already use, so there is no second definition of "the drawing".
  const objects = store.queryVisible(EVERYWHERE);
  if (objects.length === 0) {
    return false;
  }
  // Discard whatever earlier edits accumulated: the removals below are about to
  // produce their own rect, and only the post-removal rect is meaningful.
  store.takeDirty();
  deps.undo.pushGroup(removeAll(store, objects));
  // Consume the removals' rect so it cannot leak into a later erase.
  store.takeDirty();
  // Queued rects describe tiles that are about to be thrown away; dropping them
  // keeps `pendingTileCount` honest and spares the next frame a burst of
  // rasterization into a cache that has just been emptied.
  deps.queue.clear();
  deps.invalidateAllTiles();
  deps.requestFrame();
  return true;
}

/**
 * Removes each object and collects the inverses, in removal order.
 *
 * Each removal still goes through `store.apply`, so every accepted edit reaches
 * the store's edit observer — a clear is journaled exactly like any other edit
 * (plan §9.4), and a crash before the flush loses it like any other edit rather
 * than silently resurrecting the drawing.
 */
function removeAll(store: SceneStore, objects: readonly { readonly id: ObjectId }[]): SceneOp[] {
  const inverses: SceneOp[] = [];
  for (const object of objects) {
    inverses.push(store.apply({ kind: 'remove', id: object.id }));
  }
  return inverses;
}

/**
 * True when there is something to erase.
 *
 * @param store - The scene to inspect.
 * @returns Whether the scene holds at least one object.
 */
export function canEraseAll(store: SceneStore): boolean {
  return store.count() > 0;
}

/** Re-exported so the session keeps one import for the queue type. */
export type { DirtyTileQueue };
