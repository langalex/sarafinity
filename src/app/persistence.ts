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

import type { SceneOp, SceneStore, StyleTable } from '../scene/index.ts';
import {
  JournalBuffer,
  PersistenceService,
  manifestStyleCountOf,
  needsStyleCheckpoint,
  type DocumentStore,
  type PersistenceSink,
  type SaveFailure,
  type SinkWrite,
} from '../persist/index.ts';

/** What the wiring needs from the app. */
export interface CreatePersistenceOptions {
  readonly document: DocumentStore;
  readonly store: SceneStore;
  /**
   * The document's style table.
   *
   * Needed because a journal `add` names a `styleId` but carries no style row;
   * the app must checkpoint before journaling a stroke whose row the manifest
   * does not hold yet (see `persist/style-guard.ts`). Absent only for a test
   * that journals ops whose styles the checkpoint already has.
   */
  readonly styles?: StyleTable;
  /**
   * Rows the persisted file's manifest holds.
   *
   * Not `styles.size()`: boot interns a style for the active tool before the
   * document opens, so the live table can already hold a row the file does not.
   * A row interned after the file was written is exactly what the next journal
   * append cannot describe. Defaults to the live table's size for a test or a
   * caller whose table and file agree.
   */
  readonly manifestStyleCount?: number;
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
  /**
   * Why the last autosave did not reach disk, or `undefined` when it did.
   *
   * A save failure is user-visible: the drawing route's banner reads this, so a
   * writer learns immediately that their work is no longer being stored.
   */
  lastFailure(): SaveFailure | undefined;
  /**
   * Subscribes to save failures and their recovery.
   *
   * @param listener - Called with the failure, or `undefined` when a save lands.
   * @returns A function that stops the subscription.
   */
  subscribeSaveFailures(listener: (failure: SaveFailure | undefined) => void): () => void;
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
  const { document, store, styles, now, recoveredEdits = 0, debounceMs } = options;
  const journal = new JournalBuffer(document.persistedLsn());
  // Rows the checkpoint's manifest holds. A journal `add` naming a row beyond
  // this index cannot be resolved on the next open, so the append is preceded
  // by a checkpoint that rewrites the manifest from the live table.
  let manifestStyles = options.manifestStyleCount ?? styles?.size() ?? 0;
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
  // Ops the current checkpoint cannot describe on its own: an `add` naming a
  // style row the manifest does not hold. Journaled, they would leave a file
  // referencing a row it cannot resolve, so they are withheld until a
  // checkpoint has written the wider manifest, and they reach disk through that
  // checkpoint instead of the journal.
  const pendingStyles: SceneOp[] = [];
  const checkpoint = createStyleCheckpoint({
    document,
    store,
    styles,
    service,
    pendingStyles,
    getManifestStyles: () => manifestStyles,
    setManifestStyles: (count) => {
      manifestStyles = count;
    },
  });
  const detach = store.observeEdits((op) => {
    if (styles !== undefined && needsStyleCheckpoint(op, manifestStyles)) {
      pendingStyles.push(op);
      // Start the same debounce window a journaled edit would, or the checkpoint
      // that is the only way this edit reaches disk would never be seen as due.
      service.noteUnjournaledEdit();
      return;
    }
    service.record(op);
  });

  return assemblePersistence({ service, checkpoint, pendingStyles, detach });
}

/** The pieces {@link assemblePersistence} exposes as the app-facing handle. */
interface PersistencePieces {
  readonly service: PersistenceService;
  readonly checkpoint: StyleCheckpoint;
  readonly pendingStyles: readonly SceneOp[];
  readonly detach: () => void;
}

/**
 * Builds the handle from the journal service and the checkpoint lane.
 *
 * Split from {@link createPersistence} for the AGENTS.md §6 function-size
 * limit; the split is also the real seam: everything above decides *what* is
 * journaled, and this decides what the app can *ask for*.
 */
function assemblePersistence(pieces: PersistencePieces): Persistence {
  const { service, checkpoint, pendingStyles, detach } = pieces;
  return {
    poll: () => {
      // A withheld op is an edit the journal cannot hold. Once the same debounce
      // the journal uses has elapsed, the checkpoint is how it reaches disk. It
      // is started here, not awaited, because the frame body never blocks on I/O
      // (AGENTS.md §10), and it waits for the debounce so a colour change does
      // not force a full compaction on the frame it lands on (plan §9.5).
      const checkpointDue =
        pendingStyles.length > 0 &&
        !service.isWriting() &&
        checkpoint.inFlight() === undefined &&
        service.isEditDebounceDue();
      if (checkpointDue) {
        // `poll` cannot await I/O; the failure is already recorded for the save
        // indicator and the ops are back in the queue, so it is swallowed here
        // rather than surfacing as an unhandled rejection.
        checkpoint.run().catch((error: unknown) => {
          service.noteCheckpointFailure(error);
        });
        return 1;
      }
      return service.poll();
    },
    flush: async () => {
      await checkpoint.runIfNeeded();
      await service.flush();
    },
    whenIdle: async () => {
      // `poll` starts writes without returning them; this awaits both the
      // journal append and any checkpoint it started, so a teardown or a test
      // can wait for the exact work that is in flight.
      //
      // A failed checkpoint is already recorded for the save banner (and
      // restores its withheld ops), so waiting for idle must not rethrow it: the
      // callers are teardown paths that still have to close files and navigate.
      try {
        await checkpoint.inFlight();
      } catch (error) {
        error;
      }
      // Flushing rather than awaiting only the current write covers an edit
      // recorded while a write was running; a failure is reported through
      // `lastError`, not a rejection.
      await service.flush();
    },
    isWriting: () => service.isWriting() || checkpoint.inFlight() !== undefined,
    persistedLsn: () => service.persistedLsn(),
    lastFailure: () => service.lastFailure(),
    subscribeSaveFailures: (listener) => service.subscribeSaveFailures(listener),
    takeRecoveryNotice: () => service.takeRecoveryNotice(),
    dispose: () => {
      detach();
    },
  };
}

/** The collaborators a style checkpoint needs. */
interface StyleCheckpointOptions {
  readonly document: DocumentStore;
  readonly store: SceneStore;
  readonly styles: StyleTable | undefined;
  readonly service: PersistenceService;
  readonly pendingStyles: SceneOp[];
  readonly getManifestStyles: () => number;
  readonly setManifestStyles: (count: number) => void;
}

/** A checkpoint that absorbs style-bearing ops the journal cannot hold. */
interface StyleCheckpoint {
  /** Starts one, reusing the in-flight checkpoint if there is one. */
  run(): Promise<void>;
  /** Starts one only when there is something to absorb. */
  runIfNeeded(): Promise<void>;
  /** The checkpoint currently running, for a caller that must wait for it. */
  inFlight(): Promise<void> | undefined;
}

/**
 * Builds the checkpoint lane for ops the manifest cannot describe.
 *
 * The checkpoint replaces the whole file, so it must not race an append: the
 * pending journal is flushed and reflected in the LSN first. Withheld ops are
 * not journaled afterwards — the checkpoint's manifest and object block already
 * contain them — but their sequence numbers are spent so the next record sorts
 * after them. At most one runs at a time; a second request joins the first.
 *
 * @param options - The document, the scene, the style table, and the journal.
 * @returns The checkpoint lane.
 */
function createStyleCheckpoint(options: StyleCheckpointOptions): StyleCheckpoint {
  const { document, store, styles, service, pendingStyles } = options;
  let running: Promise<void> | undefined;

  const write = async (): Promise<void> => {
    await service.flush();
    const absorbed = pendingStyles.splice(0);
    try {
      await document.checkpoint({
        store,
        styles: requireStyles(styles),
        checkpointLsn: service.persistedLsn() + absorbed.length,
      });
    } catch (error) {
      // A failed checkpoint wrote nothing: the target file is untouched, so the
      // withheld ops are still the only record of edits the journal never saw.
      // Put them back under the manifest's old row count and let the next due
      // poll retry, rather than losing them to a transient storage failure.
      pendingStyles.unshift(...absorbed);
      // The save banner reads this failure, so it is recorded here rather than
      // only at the call sites; `flush` still rethrows for a caller that awaits.
      service.noteCheckpointFailure(error);
      throw error;
    }
    options.setManifestStyles(manifestStyleCountOf(requireStyles(styles)));
    service.markAbsorbed(absorbed.length);
  };

  const run = (): Promise<void> => {
    running ??= write().finally(() => {
      running = undefined;
    });
    return running;
  };

  return {
    run,
    runIfNeeded: () => (pendingStyles.length > 0 ? run() : Promise.resolve()),
    // A caller that reads this after `write` resolved sees no in-flight work,
    // which is exactly what "idle" means.
    inFlight: () => running,
  };
}

/**
 * Narrowing for the optional table.
 *
 * @throws Error when persistence was wired without a style table, which is a
 *   configuration bug rather than a user-recoverable condition.
 */
function requireStyles(styles: StyleTable | undefined): StyleTable {
  if (styles === undefined) {
    throw new Error('persistence: checkpointing a new style needs the document style table');
  }
  return styles;
}
