/**
 * Undo/redo over inverse ops (plan §6.5, M2-1).
 *
 * The stack holds **inverse** ops, not the ops that were applied. `push(inverse)`
 * therefore means "here is how to undo"; `undo` applies it and pushes *its*
 * inverse onto the redo stack. Because `SceneStore.apply` computes every inverse
 * from pre-edit state, both directions are the same code path and cannot drift.
 *
 * Two bounds, whichever trips first (plan §6.5):
 *
 * - **200 entries.** Caps the memory of bookkeeping itself.
 * - **32 MB of retained geometry.** Caps the memory of objects that only the
 *   undo stack still references.
 *
 * Eviction drops the oldest entry, keeping recent history usable rather than
 * discarding all of it.
 */

import type { SceneOp } from './ops.ts';
import { retainedBytes } from './ops.ts';
import type { SceneStore } from './store.ts';

/** Plan §6.5: 200 entries. */
const DEFAULT_MAX_ENTRIES = 200;
/** Plan §6.5: 32 MB of retained geometry. */
const DEFAULT_MAX_RETAINED_BYTES = 32 * 1024 * 1024;

export interface UndoStackOptions {
  readonly maxEntries?: number;
  readonly maxRetainedBytes?: number;
}

interface Entry {
  readonly op: SceneOp;
  readonly bytes: number;
}

/**
 * A bounded two-stack undo history.
 *
 * Deliberately not coupled to the store: it takes the store as an argument to
 * `undo`/`redo` rather than holding one, so a stack can be inspected, reset, or
 * discarded without the store existing.
 */
export class UndoStack {
  private readonly maxEntries: number;
  private readonly maxRetainedBytes: number;
  private readonly undoEntries: Entry[] = [];
  private readonly redoEntries: Entry[] = [];
  private retained = 0;

  constructor(options: UndoStackOptions = {}) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxRetainedBytes = options.maxRetainedBytes ?? DEFAULT_MAX_RETAINED_BYTES;
    if (!Number.isInteger(this.maxEntries) || this.maxEntries < 1) {
      throw new RangeError(
        `undo maxEntries must be a positive integer, got ${String(this.maxEntries)}`,
      );
    }
    if (!Number.isFinite(this.maxRetainedBytes) || this.maxRetainedBytes < 0) {
      throw new RangeError(
        `undo maxRetainedBytes must be non-negative, got ${String(this.maxRetainedBytes)}`,
      );
    }
  }

  /**
   * Records an inverse op.
   *
   * Clears the redo branch: once a new edit lands, the future that redo would
   * have restored no longer follows from the present state.
   *
   * @param inverse - The op that reverses an edit just applied.
   */
  push(inverse: SceneOp): void {
    this.clearRedo();
    const bytes = retainedBytes(inverse);
    this.undoEntries.push({ op: inverse, bytes });
    this.retained += bytes;
    this.evict();
  }

  /**
   * Reverses the most recent edit.
   *
   * @param store - The store to mutate.
   * @returns True when an edit was reversed; false when the history is empty.
   */
  undo(store: SceneStore): boolean {
    const entry = this.undoEntries.pop();
    if (entry === undefined) {
      return false;
    }
    this.retained -= entry.bytes;
    const inverse = store.apply(entry.op);
    this.redoEntries.push({ op: inverse, bytes: retainedBytes(inverse) });
    return true;
  }

  /**
   * Re-applies the most recently undone edit.
   *
   * @param store - The store to mutate.
   * @returns True when an edit was re-applied; false when there is no redo.
   */
  redo(store: SceneStore): boolean {
    const entry = this.redoEntries.pop();
    if (entry === undefined) {
      return false;
    }
    const inverse = store.apply(entry.op);
    const bytes = retainedBytes(inverse);
    this.undoEntries.push({ op: inverse, bytes });
    this.retained += bytes;
    this.evict();
    return true;
  }

  /** True when there is an edit to reverse. */
  canUndo(): boolean {
    return this.undoEntries.length > 0;
  }

  /** True when there is an undone edit to re-apply. */
  canRedo(): boolean {
    return this.redoEntries.length > 0;
  }

  /** Number of undo entries currently held. */
  depth(): number {
    return this.undoEntries.length;
  }

  /** Bytes of geometry the undo stack keeps alive. */
  retainedBytes(): number {
    return this.retained;
  }

  /** Discards both directions. Called when a document closes. */
  reset(): void {
    this.undoEntries.length = 0;
    this.clearRedo();
    this.retained = 0;
  }

  private clearRedo(): void {
    this.redoEntries.length = 0;
  }

  /**
   * Drops oldest entries until both bounds hold.
   *
   * The newest entry is always kept, even if it alone exceeds the byte budget:
   * pushing an op and immediately making it un-undoable would be a worse
   * surprise than temporarily exceeding the budget.
   */
  private evict(): void {
    while (
      this.undoEntries.length > 1 &&
      (this.undoEntries.length > this.maxEntries || this.retained > this.maxRetainedBytes)
    ) {
      const dropped = this.undoEntries.shift();
      if (dropped === undefined) {
        return;
      }
      this.retained -= dropped.bytes;
    }
  }
}
