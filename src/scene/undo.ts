/**
 * Undo/redo over inverse ops (plan §6.5, M2-1).
 *
 * The stack holds **inverse** ops, not the ops that were applied. `push(inverse)`
 * therefore means "here is how to undo"; `undo` applies it and pushes *its*
 * inverse onto the redo stack. Because `SceneStore.apply` computes every inverse
 * from pre-edit state, both directions are the same code path and cannot drift.
 *
 * An entry may hold **several** inverse ops, which is how "erase the whole
 * drawing" is one undo rather than one per stroke. The ops in an entry are
 * applied **newest-first** (reverse array order) on both undo and redo, and the
 * ops those applications return are collected in application order to become the
 * entry on the opposite stack. That rule is symmetric: a group undone and redone
 * rebuilds the original edits in their original order.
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
  /** The inverse ops, in the order they must be applied to reverse the edit. */
  readonly ops: readonly SceneOp[];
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
  private readonly listeners = new Set<() => void>();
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
    this.pushGroup([inverse]);
  }

  /**
   * Records a group of inverse ops as **one** history entry.
   *
   * A bulk edit (erasing the whole drawing) is many store ops but one user
   * action; giving it one entry makes a single undo restore the whole thing.
   * The ops must be in the order they must be applied to reverse the edit; an
   * empty group records nothing, because it changed nothing.
   *
   * Clears the redo branch for the same reason {@link push} does.
   *
   * @param inverses - The ops that reverse one bulk edit, in application order.
   */
  pushGroup(inverses: readonly SceneOp[]): void {
    if (inverses.length === 0) {
      return;
    }
    this.clearRedo();
    this.undoEntries.push(createEntry(inverses));
    this.retained += totalBytes(inverses);
    this.evict();
    this.notify();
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
    this.redoEntries.push(applyAndCollect(store, entry.ops));
    this.notify();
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
    const redoEntry = applyAndCollect(store, entry.ops);
    this.undoEntries.push(redoEntry);
    this.retained += redoEntry.bytes;
    this.evict();
    this.notify();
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

  /**
   * The number of store ops the next undo would apply.
   *
   * `depth` counts user actions; this counts the work behind the newest one, so
   * a caller deciding how to invalidate tiles knows whether an undo is one
   * stroke (a small rect) or a bulk clear (whose union rect is unusable).
   *
   * @returns The op count of the newest undo entry, or 0 when there is none.
   */
  undoOpCount(): number {
    return this.undoEntries.at(-1)?.ops.length ?? 0;
  }

  /**
   * The number of store ops the next redo would apply.
   *
   * @returns The op count of the newest redo entry, or 0 when there is none.
   */
  redoOpCount(): number {
    return this.redoEntries.at(-1)?.ops.length ?? 0;
  }

  /** Bytes of geometry the undo stack keeps alive. */
  retainedBytes(): number {
    return this.retained;
  }

  /**
   * Subscribes to changes in history state.
   *
   * Chrome that mirrors `canUndo`/`canRedo` (the history bar's buttons) needs to
   * know when they change without polling per frame: the scene lives outside any
   * framework's reactivity (AGENTS.md §7), so a push, undo, redo, or reset is the
   * only signal there is. Notifications are synchronous and allocation-light,
   * and an operation that changes nothing — an undo on an empty history — stays
   * silent, so the button writes no redundant DOM.
   *
   * @param listener - Called after every state-changing operation.
   * @returns An unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Discards both directions. Called when a document closes.
   *
   * Silent when there was nothing to discard: a fresh document reset during boot
   * must not wake chrome that is about to render its initial state anyway.
   */
  reset(): void {
    const hadHistory = this.undoEntries.length > 0 || this.redoEntries.length > 0;
    this.undoEntries.length = 0;
    this.clearRedo();
    this.retained = 0;
    if (hadHistory) {
      this.notify();
    }
  }

  private clearRedo(): void {
    this.redoEntries.length = 0;
  }

  /**
   * Reports a state change to subscribers.
   *
   * No copy of the listener set is taken: subscriptions are added at mount and
   * removed at teardown, never from inside a notification, so the one-funnel
   * iteration is safe (the same rule `SceneStore.notify` documents).
   */
  private notify(): void {
    for (const listener of this.listeners) {
      listener();
    }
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

/** Builds an entry from a sequence of inverse ops. */
function createEntry(ops: readonly SceneOp[]): Entry {
  return { ops, bytes: totalBytes(ops) };
}

/** Retained bytes across a group; the undo budget counts the whole entry. */
function totalBytes(ops: readonly SceneOp[]): number {
  let bytes = 0;
  for (const op of ops) {
    bytes += retainedBytes(op);
  }
  return bytes;
}

/**
 * Applies an entry's ops newest-first and collects their inverses.
 *
 * Reversing the array is what makes a group's undo the exact inverse of the edit
 * it records: the last op the edit applied is the first the undo must reverse.
 * The collected inverses come back in application order, which is the order the
 * opposite stack must later apply them — so undo and redo cannot drift.
 */
function applyAndCollect(store: SceneStore, ops: readonly SceneOp[]): Entry {
  const inverses: SceneOp[] = [];
  for (let index = ops.length - 1; index >= 0; index -= 1) {
    const op = ops[index];
    if (op !== undefined) {
      inverses.push(store.apply(op));
    }
  }
  return createEntry(inverses);
}
