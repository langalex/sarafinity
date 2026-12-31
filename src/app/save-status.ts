/**
 * The app's one answer to "is my drawing being saved?" (ADR 0025).
 *
 * Autosave failures used to live only on the service's `lastError` string, which
 * precisely one caller read: the gallery hand-off. A writer whose append started
 * failing kept drawing into a document that was no longer being stored, and the
 * only trace was a hidden debug panel. This is the state the drawing route
 * watches: one value, one subscription, updated the moment a save fails and
 * cleared the moment a later save lands again.
 *
 * It is deliberately separate from {@link Persistence}: a session can fail
 * *before* there is a service at all — storage unavailable, the file locked by
 * the previous page, the document corrupt — and that is the case where silently
 * running unsaved costs the most work. The boot path reports into the same
 * object, so the banner has one source of truth for both.
 */

import type { SaveFailure } from '../persist/index.ts';

/** The read side of the save state, which is all a banner needs. */
export interface SaveFailureSource {
  /** The current failure, or `undefined` while saves are landing. */
  current(): SaveFailure | undefined;
  /**
   * Subscribes to changes.
   *
   * Does not replay the current value: the caller paints from {@link current}
   * first, so the banner does not flash empty between mount and subscription.
   *
   * @param listener - Called with the new failure, or `undefined` on recovery.
   * @returns A function that stops the subscription.
   */
  subscribe(listener: (failure: SaveFailure | undefined) => void): () => void;
}

/** The write side, owned by the persistence wiring. */
export interface SaveStatus extends SaveFailureSource {
  /** Records a failure; a repeat of the current one is ignored. */
  report(failure: SaveFailure): void;
  /** Records that saving works again. */
  clear(): void;
}

/**
 * Creates the save state.
 *
 * @returns A fresh, healthy status.
 */
export function createSaveStatus(): SaveStatus {
  const listeners = new Set<(failure: SaveFailure | undefined) => void>();
  let current: SaveFailure | undefined;

  const set = (failure: SaveFailure | undefined): void => {
    // Compared by value, not by identity: a full disk fails every retry with the
    // same code, and re-painting the banner each time would be churn on a frame
    // budget for news the user already has.
    if (current?.code === failure?.code && current?.detail === failure?.detail) {
      return;
    }
    current = failure;
    for (const listener of listeners) {
      listener(failure);
    }
  };

  return {
    current: () => current,
    subscribe(listener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    report: (failure) => {
      set(failure);
    },
    clear: () => {
      set(undefined);
    },
  };
}
