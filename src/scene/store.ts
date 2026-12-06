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
  private readonly editObservers = new Set<(op: SceneOp) => void>();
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
    this.notify({ kind: 'add', object });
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
      // Nothing changed, so there is nothing to journal either: reporting a
      // remove here would append a no-op record on every eraser sample that
      // misses, growing the journal for no user-visible effect.
      return undefined;
    }
    this.objects.delete(id);
    this.index.remove(existing);
    this.recordEdit(existing.bbox);
    this.notify({ kind: 'remove', id });
    return existing;
  }

  /**
   * Subscribes to accepted mutations.
   *
   * This is the one hook persistence needs: every edit — a commit, an erase,
   * an undo, a redo — reaches the scene through `add`/`remove`/`apply`, so a
   * journal fed from here cannot miss an edit or record one twice. Calls are
   * synchronous and allocation-light (one op value per edit), which is why the
   * hot path can afford it; the persistence service only *queues* the op and
   * does its work later.
   *
   * A direct `add`/`remove` is reported as the equivalent op, so the journal
   * vocabulary stays the two-op set `SceneOp` already defines.
   *
   * @param observer - Called after each accepted mutation.
   * @returns A detach function; detaching an unknown observer is a no-op.
   */
  observeEdits(observer: (op: SceneOp) => void): () => void {
    this.editObservers.add(observer);
    return () => {
      this.editObservers.delete(observer);
    };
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

  /**
   * Every object in the scene, in insertion order.
   *
   * A snapshot, for work that runs outside the frame loop — the gallery preview
   * is the caller today. Rendering, culling, and hit testing query the spatial
   * index instead; iterating the whole document on the frame path would defeat
   * the index (AGENTS.md §10).
   *
   * @returns A new array of every object.
   */
  allObjects(): readonly SceneObject[] {
    return [...this.objects.values()];
  }

  /**
   * The world rect that encloses every object, or `undefined` when empty.
   *
   * Bounds come from the stored outline-derived bboxes, not from the
   * centrelines, so a wide stroke's cap is inside the rect. Used to fit a
   * gallery preview; it is O(n) and deliberately not on the frame path.
   *
   * @returns The union of every bbox, or `undefined` when the scene is empty.
   */
  contentBounds(): WorldRect | undefined {
    let bounds = EMPTY_WORLD_RECT;
    for (const object of this.objects.values()) {
      bounds = worldRectUnion(bounds, object.bbox);
    }
    return isEmptyWorldRect(bounds) ? undefined : bounds;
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

  /**
   * Reports an accepted mutation to every observer.
   *
   * Iterating a copy would allocate per edit on the input path; observers are
   * added and removed at document open/close, never mid-frame, so iterating the
   * set directly is safe under the one-funnel rule.
   */
  private notify(op: SceneOp): void {
    for (const observer of this.editObservers) {
      observer(op);
    }
  }
}
