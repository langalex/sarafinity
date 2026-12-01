/**
 * The whole-stroke eraser (plan §7.3, M2-9).
 *
 * v1's eraser removes an entire stroke rather than splitting it, which is the
 * plan's deliberate choice: it is deterministic, cheap, tile-friendly, and
 * undoable as one op. Segment erasure needs geometry surgery and file-format
 * rewrites and is on the M6 backlog.
 *
 * The tool is a thin orchestration layer over two modules that each own a rule:
 *
 * 1. **`SceneStore.queryVisible`** does the cheap pass — every object whose bbox
 *    touches the probe's reach. That filter is necessary and not sufficient: a
 *    diagonal stroke's bbox holds a large empty triangle.
 * 2. **`hitTestCandidates`** (`scene/hit-test.ts`) does the exact pass, measuring
 *    against the stroke's centreline and its pressure-tapered width, so what the
 *    user sees under the eraser cursor is what leaves the document.
 *
 * Every removal goes through `store.apply` + `undo.push`, the same atomic pair
 * the pen's commit uses. That is what makes an erase undoable without the eraser
 * knowing anything about the undo stack's bounds or the op vocabulary.
 *
 * The tool never touches a canvas or the tile queue: it reports the ids it
 * removed and lets the caller invalidate tiles (AGENTS.md §7).
 */

import type { SceneStore, StyleTable, UndoStack } from '../scene/index.ts';
import { hitTestCandidates, probeQueryRect, type EraseProbe } from '../scene/index.ts';
import type { ObjectId } from '../scene/index.ts';

/** A point in world units; the cursor position for a probe. */
export interface WorldPoint {
  readonly xWorld: number;
  readonly yWorld: number;
}

export interface EraserToolOptions {
  readonly store: SceneStore;
  readonly undo: UndoStack;
  readonly styles: StyleTable;
  /**
   * Eraser radius in world units, as a live value (plan §7.5; M2-14).
   *
   * A callback rather than a number because the radius now follows the eraser's
   * own screen-space size setting and the camera zoom (ADR 0008 applied to the
   * eraser): it must be re-read per probe, not captured at construction. A plain
   * number remains legal for a test or a caller with a fixed probe, so the
   * component stays usable without a settings store.
   */
  readonly radiusWorld: number | (() => number);
  /** Called once per `eraseAt` that removed at least one object. */
  readonly onErase: (removed: readonly ObjectId[]) => void;
}

/**
 * Removes whole strokes under a circular eraser probe.
 *
 * Stateless between calls on purpose: each `eraseAt` is one sample of a drag,
 * and the only "state" that matters is what is still in the store. That is why a
 * drag over an already-erased stroke costs one bbox query and no undo entry —
 * the stroke is simply no longer a candidate.
 */
export class EraserTool {
  private readonly options: EraserToolOptions;

  constructor(options: EraserToolOptions) {
    // Validate the fixed form eagerly; a callback is validated per probe, where
    // its value actually exists. A callback that can never be finite would be a
    // wiring bug, but checking it here would mean calling it before the store
    // and camera it closes over are ready.
    if (typeof options.radiusWorld === 'number') {
      assertRadius(options.radiusWorld);
    }
    this.options = options;
  }

  /**
   * Erases every stroke the probe touches.
   *
   * @param point - The probe centre in world units.
   * @returns The ids removed, in candidate order; empty when the probe hit
   *   nothing, in which case no undo entry is recorded.
   * @throws RangeError when the point is not finite. A silently missed erase
   *   reads as a broken eraser, which is worse than a refused sample.
   */
  eraseAt(point: WorldPoint): readonly ObjectId[] {
    const hits = this.hitsAt(point);
    if (hits.length === 0) {
      return [];
    }
    const removed: ObjectId[] = [];
    for (const stroke of hits) {
      // `apply` + `push` is the same atomic pair the pen's commit uses, so an
      // erase is undoable through exactly one code path (store.ts, undo.ts).
      const inverse = this.options.store.apply({ kind: 'remove', id: stroke.id });
      this.options.undo.push(inverse);
      removed.push(stroke.id);
    }
    this.options.onErase(removed);
    return removed;
  }

  /**
   * Reports whether a probe would erase anything, without mutating the scene.
   *
   * The overlay uses this to show an active-state eraser cursor: a cursor that
   * looks the same over empty canvas and over ink gives the user no feedback that
   * the next touch will delete something.
   *
   * @param point - The probe centre in world units.
   * @returns True when at least one stroke is under the probe.
   * @throws RangeError when the point is not finite.
   */
  wouldEraseAt(point: WorldPoint): boolean {
    return this.hitsAt(point).length > 0;
  }

  /** The current probe radius: a fixed number or the live callback's value. */
  private radiusWorld(): number {
    const radius =
      typeof this.options.radiusWorld === 'number'
        ? this.options.radiusWorld
        : this.options.radiusWorld();
    assertRadius(radius);
    return radius;
  }

  /** The strokes under a probe, via the bbox pass and then the exact pass. */
  private hitsAt(point: WorldPoint) {
    const probe: EraseProbe = {
      xWorld: point.xWorld,
      yWorld: point.yWorld,
      radiusWorld: this.radiusWorld(),
    };
    const reach = probeQueryRect(probe, this.options.styles.maxWidthWorld() / 2);
    const candidates = this.options.store.queryVisible(reach);
    return hitTestCandidates(
      candidates,
      (object) => this.options.styles.get(object.styleId)?.widthWorld ?? 0,
      probe,
    );
  }
}

/**
 * Validates a probe radius.
 *
 * A zero or negative radius silently erases nothing, and a `NaN` poisons the
 * query rect so the spatial index returns everything or nothing depending on the
 * implementation — both read as a broken eraser. Failing here makes the cause a
 * stack trace instead.
 *
 * @param radius - The candidate radius in world units.
 * @throws RangeError when it is not a positive finite number.
 */
function assertRadius(radius: number): void {
  if (!Number.isFinite(radius) || radius <= 0) {
    throw new RangeError(`eraser radius must be positive, got ${String(radius)}`);
  }
}
