/**
 * The R-tree spatial index over object bboxes (plan §6.3, M2-2).
 *
 * Wraps `rbush` rather than exposing it, for three reasons the wrapper earns:
 *
 * 1. **Our rect type is `WorldRect`, rbush's is `{minX…}`.** A wrapper converts
 *    in one place instead of at every call site, so a rename of the field suffix
 *    does not leak third-party API into the scene module.
 * 2. **Validation happens once, at insertion.** A `NaN` bbox inserted into an
 *    R-tree destroys the tree's invariants: every later query silently misses
 *    arbitrary subtrees. Rejecting at the boundary is the only cheap fix.
 * 3. **The dependency stays swappable.** `SceneStore.queryVisible` is the only
 *    consumer, so replacing rbush with a bucket-grid or a custom tree touches
 *    this file alone.
 *
 * Touching rects intersect, matching `worldRectIntersects` (§6 of
 * docs/ARCHITECTURE.md): an object ending exactly on a tile boundary must be
 * found by that tile's query or a seam appears.
 */

import RBush, { type BBox } from 'rbush';
import { isEmptyWorldRect, type WorldRect } from '../../shared/geometry.ts';
import type { SceneObject } from '../types.ts';

/** An object in rbush's own bbox shape, tagged with the object it indexes. */
interface IndexedObject {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly object: SceneObject;
}

/** rbush's default node size; 9 is its documented sweet spot for mixed read/write. */
const DEFAULT_MAX_ENTRIES = 9;

/**
 * Converts a world rect into the shape rbush indexes and queries with.
 *
 * @param rect - The world rect.
 * @returns The same rectangle under rbush's field names.
 */
function toBBox(rect: WorldRect): BBox {
  return {
    minX: rect.minXWorld,
    minY: rect.minYWorld,
    maxX: rect.maxXWorld,
    maxY: rect.maxYWorld,
  };
}

/**
 * Throws unless a rect is indexable.
 *
 * A non-finite bound makes the tree's node bboxes non-finite, which breaks
 * pruning for everything above it. An inverted rect (`min > max`) is not caught
 * by rbush and is never returned by any query, so an object with one would be
 * present but invisible — a silent data-loss shape the store must not allow.
 *
 * @param rect - The rect to validate.
 * @throws RangeError when a bound is not finite or the rect is inverted.
 */
function assertIndexable(rect: WorldRect): void {
  const finite =
    Number.isFinite(rect.minXWorld) &&
    Number.isFinite(rect.minYWorld) &&
    Number.isFinite(rect.maxXWorld) &&
    Number.isFinite(rect.maxYWorld);
  if (!finite) {
    throw new RangeError(
      `spatial index: bbox must be finite, got [${String(rect.minXWorld)}, ${String(rect.minYWorld)}, ${String(rect.maxXWorld)}, ${String(rect.maxYWorld)}]`,
    );
  }
  if (isEmptyWorldRect(rect)) {
    throw new RangeError('spatial index: bbox is inverted and would never be found by a query');
  }
}

/** Bbox intersection for objects that are already indexed. */
function toIndexed(object: SceneObject): IndexedObject {
  return {
    minX: object.bbox.minXWorld,
    minY: object.bbox.minYWorld,
    maxX: object.bbox.maxXWorld,
    maxY: object.bbox.maxYWorld,
    object,
  };
}

/**
 * A spatial index of scene-object bboxes.
 *
 * Holds no references the store does not already hold: the tree wraps the same
 * immutable object references, so indexing a document doubles the bbox
 * bookkeeping but not the geometry.
 */
export class SpatialIndex {
  private readonly tree: RBush<IndexedObject>;

  constructor(maxEntries = DEFAULT_MAX_ENTRIES) {
    this.tree = new RBush<IndexedObject>(maxEntries);
  }

  /**
   * Indexes one object.
   *
   * @param object - The object to index; its `bbox` supplies the entry.
   * @throws RangeError when the bbox is non-finite or inverted.
   */
  insert(object: SceneObject): void {
    assertIndexable(object.bbox);
    this.tree.insert(toIndexed(object));
  }

  /**
   * Indexes many objects at once. Bulk loading is ~2–3× faster than inserting
   * one at a time, and plan §6.3 calls for it on document open.
   *
   * @param objects - The objects to index.
   * @throws RangeError when any bbox is non-finite or inverted.
   */
  load(objects: readonly SceneObject[]): void {
    for (const object of objects) {
      assertIndexable(object.bbox);
    }
    this.tree.load(objects.map(toIndexed));
  }

  /**
   * Removes an object previously inserted or loaded.
   *
   * @param object - The exact object reference that was indexed.
   * @returns True when an entry was removed.
   */
  remove(object: SceneObject): boolean {
    const before = this.tree.all().length;
    this.tree.remove(toIndexed(object), sameObject);
    return this.tree.all().length < before;
  }

  /**
   * Objects whose bbox intersects `rect`.
   *
   * @param rect - The query rect, typically a tile or the viewport.
   * @returns Intersecting objects, in rbush's traversal order.
   */
  search(rect: WorldRect): SceneObject[] {
    const hits = this.tree.search(toBBox(rect));
    const result: SceneObject[] = [];
    for (const hit of hits) {
      result.push(hit.object);
    }
    return result;
  }

  /** Number of indexed objects. */
  size(): number {
    return this.tree.all().length;
  }

  /** Removes every entry. */
  clear(): void {
    this.tree.clear();
  }
}

/**
 * Equality for `remove`: rbush compares by reference by default, but the wrapper
 * creates a fresh bbox object per call, so identity is on the wrapped object.
 */
function sameObject(a: IndexedObject, b: IndexedObject): boolean {
  return a.object === b.object;
}
