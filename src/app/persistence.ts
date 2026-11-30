/**
 * The app's persistence wiring (plan §9.4, §9.8; M4-6).
 *
 * This is the seam where the drawing session meets the file. It does three
 * mechanical things and no more:
 *
 * 1. **Observes the store.** Every accepted edit — a commit, an erase, an undo,
 *    a redo — is queued into the journal buffer through `SceneStore.observeEdits`.
 *    The observer is attached *after* the document is created or loaded, so a
 *    load or a create never journals its own geometry.
 * 2. **Polls on the frame.** `poll` starts a debounced write; the frame body
 *    calls it, so no I/O happens in an input handler (invariant 1).
 * 3. **Flushes on demand.** The lifecycle path calls `flush` on
 *    `visibilitychange → hidden` and `pagehide` (plan §9.8), which is where a
 *    mobile tab's last edit survives.
 *
 * It deliberately does not own the document file or the I/O client: those are
 * passed in, so the wiring is testable with a memory client and the app can
 * swap the worker for a fake in a test.
 */

import type { SceneStore } from '../scene/index.ts';
import {
  JournalBuffer,
  PersistenceService,
  type DocumentStore,
  type PersistenceSink,
  type SinkWrite,
} from '../persist/index.ts';

/** What the wiring needs from the app. */
export interface CreatePersistenceOptions {
  readonly document: DocumentStore;
  readonly store: SceneStore;
  /** Injected clock; the frame timestamp or `performance.now` (AGENTS.md §6). */
  readonly now: () => number;
  /** Edits recovered on open, surfaced once by {@link Persistence.takeRecoveryNotice}. */
  readonly recoveredEdits?: number;
  /** Edit-to-persist window; defaults to the service's 400 ms. */
  readonly debounceMs?: number;
}

/** The app-facing persistence handle. */
export interface Persistence {
  /** Called once per frame; starts a debounced write when one is due. */
  poll(): number;
  /** Writes pending edits immediately (lifecycle save). */
  flush(): Promise<void>;
  /** Resolves when no write is outstanding; a test hook and a teardown wait. */
  whenIdle(): Promise<void>;
  /** True while a write is outstanding. */
  isWriting(): boolean;
  /** The highest LSN known durable. */
  persistedLsn(): number;
  /** The last failure's message, for the save indicator; `undefined` when healthy. */
  lastError(): string | undefined;
  /** Returns and clears the recovered-edit count. */
  takeRecoveryNotice(): number;
  /** Detaches the store observer and fails nothing in flight. */
  dispose(): void;
}

/**
 * Wires the store to the document's journal.
 *
 * @param options - The document, the store, and the clock.
 * @returns The persistence handle.
 */
export function createPersistence(options: CreatePersistenceOptions): Persistence {
  const { document, store, now, recoveredEdits = 0, debounceMs } = options;
  const journal = new JournalBuffer(document.persistedLsn());
  const sink: PersistenceSink = {
    write: async (write: SinkWrite): Promise<void> => {
      await document.appendJournal(write.bytes, write.journalLsn);
    },
  };
  const service = new PersistenceService({
    sink,
    journal,
    now,
    ...(debounceMs === undefined ? {} : { debounceMs }),
  });
  if (recoveredEdits > 0) {
    service.noteRecovered(recoveredEdits);
  }
  const detach = store.observeEdits((op) => {
    service.record(op);
  });

  return {
    poll: () => service.poll(),
    flush: async () => {
      await service.flush();
    },
    whenIdle: async () => {
      // `poll` starts a write without returning it; the service exposes that
      // promise so a teardown or a test can await the exact work it started.
      await service.currentWrite();
    },
    isWriting: () => service.isWriting(),
    persistedLsn: () => service.persistedLsn(),
    lastError: () => service.lastError(),
    takeRecoveryNotice: () => service.takeRecoveryNotice(),
    dispose: () => {
      detach();
    },
  };
}
