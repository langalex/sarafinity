/**
 * The `localStorage` adapter for tool settings (plan §7.6, M2-14).
 *
 * `Storage` is a browser API that throws on access in private modes and on a
 * blocked third-party context, and it can be absent entirely (older builds, a
 * test). None of that should cost the user their tray: the settings store already
 * treats a write failure as non-fatal, so the only job here is to fold the
 * *read* failures into `null` and to keep the shape the store expects.
 *
 * Kept apart from `tool-settings.ts` so that module stays free of DOM globals and
 * remains testable under the `node` environment (AGENTS.md §8.1).
 */

import type { SettingsStorage } from './tool-settings.ts';

/** The `localStorage` surface this adapter uses; narrowed so a fake is legal. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Storage operations that fail are reported, never thrown at the caller. */
export interface StorageFailureSink {
  /** Called once per failed operation, with a stable reason tag. */
  (reason: 'read' | 'write'): void;
}

/**
 * Wraps a `Storage`-like object, or nothing.
 *
 * @param key - The storage key to read and write.
 * @param storage - The backing store, or `null` when the platform has none.
 * @param onFailure - Optional observer for diagnostics; the app logs through it.
 * @returns A storage adapter that never throws.
 */
export function createLocalStorage(
  key: string,
  storage: StorageLike | null,
  onFailure?: StorageFailureSink,
): SettingsStorage {
  return {
    read(): string | null {
      if (storage === null) {
        return null;
      }
      try {
        return storage.getItem(key);
      } catch (error) {
        // Private mode and blocked-context reads throw; defaults are the
        // correct recovery, and the user loses only their last session's tray.
        void error;
        onFailure?.('read');
        return null;
      }
    },
    write(serialised: string): void {
      if (storage === null) {
        return;
      }
      try {
        storage.setItem(key, serialised);
      } catch (error) {
        // Quota exceeded or blocked: the settings store keeps the in-memory
        // value, so this is a persistence failure rather than a data loss.
        void error;
        onFailure?.('write');
      }
    },
  };
}

/**
 * Finds the platform's `localStorage`, or `undefined` when it is unusable.
 *
 * Accessing the property itself throws in some blocked contexts, so the lookup
 * is inside the guard rather than at the call site.
 *
 * @returns The store, or `undefined`.
 */
export function findLocalStorage(): StorageLike | undefined {
  try {
    return globalThis.localStorage;
  } catch (error) {
    void error;
    return undefined;
  }
}
