/**
 * The scene store: the single owner of object state (plan §6.2, M2-1).
 *
 * Everything that mutates artwork goes through here and every accepted mutation
 * bumps a monotonic revision and unions a dirty bbox. That one funnel is what
 * makes three otherwise-easy-to-forget rules true everywhere:
 *
 * 1. **Every edit is undoable.** `apply` returns the inverse op; a caller cannot
 *    opt out of it.
 * 2. **Every edit invalidates exactly the tiles it touched.** The dirty bbox is
 *    derived from the objects involved, not reported by the caller, so a caller
 *    cannot forget (plan §4.2 invariant 4).
 * 3. **Revision is the cache-invalidation key** (plan §6.2's `edit(bbox,
 *    revision)` signal, without the event bus: consumers poll `takeDirty()` once
 *    per frame, which cannot allocate per emit and cannot leak a listener).
 *
 * Queries go through an R-tree ({@link SpatialIndex}) that the same funnel keeps
 * in sync, so it cannot drift from the object map: an insert path that forgot
 * the index would make an object invisible to the renderer while `get` still
 * returned it — the worst kind of bug, because it looks like a rendering fault.
 */

import {
  EMPTY_WORLD_RECT,
  isEmptyWorldRect,
  worldRectUnion,
  type WorldRect,
} from '../shared/geometry.ts';
import { SpatialIndex } from './index/spatial-index.ts';
import { retainedBytes, type SceneOp } from './ops.ts';
import type { ObjectId, SceneObject } from './types.ts';

/**
 * The document's objects plus the derived state an edit invalidates.
 *
 * Not a Svelte store and not observable: UI mirrors a read-only projection
 * (AGENTS.md §7). Nothing here is on the frame path except `takeDirty` and
 * `queryVisible`.
 */
export class SceneStore {
  private readonly objects = new Map<ObjectId, SceneObject>();
  private readonly index = new SpatialIndex();
  private currentRevision = 0;
  private dirty: WorldRect = EMPTY_WORLD_RECT;

  /**
   * Inserts an object.
   *
   * @param object - The object to store.
   * @returns The same object, for call-site convenience.
   * @throws Error when the id is already present.
   */
  add(object: SceneObject): SceneObject {
    if (this.objects.has(object.id)) {
      throw new Error(`scene: object ${object.id} already exists`);
    }
    this.objects.set(object.id, object);
    this.index.insert(object);
    this.recordEdit(object.bbox);
    return object;
  }

  /**
   * Removes an object.
   *
   * @param id - The object to remove.
   * @returns The removed object, or `undefined` when it was not present.
   */
  remove(id: ObjectId): SceneObject | undefined {
    const existing = this.objects.get(id);
    if (existing === undefined) {
      return undefined;
    }
    this.objects.delete(id);
    this.index.remove(existing);
    this.recordEdit(existing.bbox);
    return existing;
  }

  /**
   * Applies an op and returns the op that reverses it.
   *
   * The inverse is computed from the state *before* the mutation, which is why
   * the remove path reads the object first. `UndoStack.applyOp` refuses to drop
   * the returned inverse; this method has no such protection and is for callers
   * that genuinely want a non-undoable edit (document load, undo replay).
   *
   * @param op - The mutation to perform.
   * @returns The inverse op, ready to push onto the undo stack.
   * @throws Error when an add op names an id that already exists.
   */
  apply(op: SceneOp): SceneOp {
    if (op.kind === 'add') {
      this.add(op.object);
      return { kind: 'remove', id: op.object.id };
    }
    const removed = this.remove(op.id);
    if (removed === undefined) {
      // A remove of an absent id changes nothing, so its inverse must also
      // change nothing: repeating the same remove is the honest inverse.
      return { kind: 'remove', id: op.id };
    }
    return { kind: 'add', object: removed };
  }

  /**
   * Looks up an object.
   *
   * @param id - The object id.
   * @returns The object, or `undefined`.
   */
  get(id: ObjectId): SceneObject | undefined {
    return this.objects.get(id);
  }

  /** Number of objects in the scene. */
  count(): number {
    return this.objects.size;
  }

  /** Monotonic edit counter; a change in it is the cache-invalidation signal. */
  revision(): number {
    return this.currentRevision;
  }

  /**
   * Returns the dirty region accumulated since the last call and resets it.
   *
   * The renderer calls this once per frame. Returning an accumulated union rather
   * than emitting per edit is plan §6.2's "coalesce batched edits into one dirty
   * union": an eraser sweeping forty objects costs one invalidation pass.
   *
   * @returns The union of dirty rects, or the empty sentinel when nothing is dirty.
   */
  takeDirty(): WorldRect {
    const rect = this.dirty;
    this.dirty = EMPTY_WORLD_RECT;
    return rect;
  }

  /**
   * Objects whose bbox intersects a world rect.
   *
   * The M2-2 spatial index replaces the linear scan behind this signature; every
   * caller already treats it as an index query, so the swap is invisible.
   *
   * @param rect - The query rect, typically a tile or the viewport.
   * @returns Objects intersecting it, in unspecified order.
   */
  queryVisible(rect: WorldRect): SceneObject[] {
    return this.index.search(rect);
  }

  /** Bytes a set of ops keeps alive; the undo stack's byte budget uses this. */
  static retainedBytes(op: SceneOp): number {
    return retainedBytes(op);
  }

  /**
   * Records one edit: union the bbox, bump the revision.
   *
   * Both effects live together on purpose. An edit that bumps the revision but
   * forgets the bbox leaves a stale tile on screen, and one that marks dirty
   * without bumping the revision lets a cached tile survive an invalidation.
   */
  private recordEdit(rect: WorldRect): void {
    if (!isEmptyWorldRect(rect)) {
      this.dirty = worldRectUnion(this.dirty, rect);
    }
    this.currentRevision += 1;
  }
}
