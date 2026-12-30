/**
 * The autosave policy (plan §9.4, M4-6).
 *
 * This is deliberately *policy only*: it owns the debounce, the retry-on-failure
 * buffer, the checkpoint trigger, and the recovered-edits counter. It does not
 * own storage, bytes, or a worker — it hands a sink a description of what to
 * write and lets that sink do the I/O. That split is what lets the policy be
 * tested on a fake clock with no browser, and lets the app swap a worker sink
 * for an in-memory one.
 *
 * The rules, all from the plan:
 *
 * - **Debounce 250–500 ms after the last edit.** A pending edit means a later
 *   edit resets the timer, so a continuous stroke produces one append at the
 *   end of the burst rather than one per sample.
 * - **Never block the frame.** `record` only appends to a buffer; `poll` is
 *   called from the frame body and starts a write when the window has elapsed.
 * - **A failed write loses nothing.** The records go back into the buffer, so
 *   the next flush retries them and the persisted LSN does not advance.
 * - **Compaction is idle-triggered.** `needsCheckpoint` answers "is the journal
 *   large enough or long enough to warrant a checkpoint?"; the caller decides
 *   when the app is idle enough to run it.
 */

import type { SceneOp } from '../scene/index.ts';
import { toSaveFailure, type SaveFailure } from './format/errors.ts';
import type { JournalBuffer } from './journal/journal-buffer.ts';

/** What the sink is asked to write. */
export interface SinkWrite {
  readonly kind: 'append-journal';
  /** Framed journal records. */
  readonly bytes: Uint8Array;
  /** The LSN of the last record in `bytes`, for the new footer. */
  readonly journalLsn: number;
}

/** The I/O the service drives; the app supplies a worker-backed one. */
export interface PersistenceSink {
  /**
   * Appends journal bytes and rewrites the footer/pointer.
   *
   * @returns A promise that resolves when the bytes are durable, or rejects on a
   *   storage failure.
   */
  write(write: SinkWrite): Promise<void>;
}

export interface PersistenceServiceOptions {
  readonly sink: PersistenceSink;
  readonly journal: JournalBuffer;
  /** Injected clock (AGENTS.md §6); the frame timestamp or `performance.now`. */
  readonly now: () => number;
  /** Edit-to-persist window; plan §9.4 says 250–500 ms. Defaults to 400. */
  readonly debounceMs?: number;
}

/** Default debounce, in the middle of the plan's 250–500 ms window. */
const DEFAULT_DEBOUNCE_MS = 400;

/**
 * The autosave controller.
 *
 * One instance per open document. `record` is called from the store's edit
 * observer, `poll` from the frame body (and from lifecycle hooks), and nothing
 * here touches a canvas or a scene.
 */
export class PersistenceService {
  private readonly sink: PersistenceSink;
  private readonly journal: JournalBuffer;
  private readonly now: () => number;
  private readonly debounceMs: number;
  private lastEditAtMs: number | undefined;
  private durableLsn: number;
  private inFlight = false;
  /** The write currently running, for a caller that wants to await it. */
  private inFlightPromise: Promise<void> | undefined;
  private lastFailureValue: SaveFailure | undefined;
  /**
   * True once an edit was dropped because the codec could not represent it.
   *
   * That loss is permanent, so it outlives the next successful write: a clean
   * append must not hide the fact that something the user drew never reached
   * disk. Only a reload clears it, by starting a new service.
   */
  private lostEdits = false;
  /**
   * True when the last *append* failed, as opposed to an edit being dropped.
   *
   * `flush` stops looping on a failed write (a retry would spin on a full disk),
   * but a dropped edit is not a failed write: the bytes that could be encoded
   * did reach disk, and the edits recorded during them still have to follow.
   */
  private writeFailed = false;
  private readonly saveListeners = new Set<(failure: SaveFailure | undefined) => void>();
  private recoveredEdits = 0;

  constructor(options: PersistenceServiceOptions) {
    this.sink = options.sink;
    this.journal = options.journal;
    this.now = options.now;
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS;
    this.durableLsn = options.journal.highestLsn();
  }

  /**
   * Queues an edit for the next flush.
   *
   * Allocation is one small object per edit, which is acceptable on the commit
   * path (not the per-frame path); the frame body only calls {@link poll}.
   *
   * @param op - The mutation the store just accepted.
   * @returns The LSN assigned to the record.
   */
  record(op: SceneOp): number {
    const sequence = this.journal.append(op);
    this.lastEditAtMs = this.now();
    return sequence;
  }

  /**
   * Starts a write if the debounce has elapsed. Called once per frame.
   *
   * @returns The number of writes started: 0 or 1.
   */
  poll(): number {
    if (
      this.inFlightPromise !== undefined ||
      this.journal.isEmpty() ||
      this.lastEditAtMs === undefined
    ) {
      return 0;
    }
    if (this.now() - this.lastEditAtMs < this.debounceMs) {
      return 0;
    }
    // `poll` cannot await I/O without blocking the frame; the write records its
    // own failure on the save status for the banner and the next flush.
    void this.beginWrite();
    return 1;
  }

  /**
   * Notes an edit that is not journaled, so the debounce clock covers it.
   *
   * The checkpoint lane withholds an `add` whose style row the manifest lacks;
   * the edit is real and must start the same debounce window a journaled edit
   * would, or {@link isEditDebounceDue} would never see it as due.
   */
  noteUnjournaledEdit(): void {
    this.lastEditAtMs = this.now();
  }

  /**
   * True when the edit debounce has elapsed since the last edit.
   *
   * The checkpoint lane needs this on its own: its edits are *withheld* from the
   * journal, so {@link poll} would see an empty buffer and never consider them
   * due. Waiting the same window is what keeps a checkpoint out of the frame a
   * colour change lands on (plan §9.5: checkpoints are idle work).
   *
   * @returns True when an edit happened and its debounce window has passed.
   */
  isEditDebounceDue(): boolean {
    if (this.lastEditAtMs === undefined) {
      return false;
    }
    return this.now() - this.lastEditAtMs >= this.debounceMs;
  }

  /**
   * The write `poll` most recently started, so a caller can await it.
   *
   * `poll` cannot return a promise without putting the I/O in the frame body's
   * path; this exposes the same work for a teardown or a test to await instead.
   *
   * @returns The current write, or `undefined` when none is in flight.
   */
  currentWrite(): Promise<void> | undefined {
    return this.inFlightPromise;
  }

  /**
   * Writes everything buffered, ignoring the debounce.
   *
   * Used on `visibilitychange → hidden` and `pagehide` (plan §9.8), by the
   * gallery hand-off, and by a test. A call that arrives while a write is
   * already running waits for that write rather than returning: the journal is
   * drained by the snapshot, so returning early would claim durability the file
   * does not have yet. Edits recorded during that write are flushed next, so a
   * resolved promise means the buffer was empty when it was last checked. A
   * failed write stops the loop after restoring its records; the error is on
   * {@link lastFailure} for the banner, and the next flush or debounced
   * poll is the retry.
   *
   * @returns A promise that settles when the buffered writes are done or one has
   *   failed.
   */
  async flush(): Promise<void> {
    for (;;) {
      const running = this.inFlightPromise;
      if (running !== undefined) {
        await running;
      } else {
        if (this.journal.isEmpty()) {
          return;
        }
        await this.beginWrite();
      }
      // A failed write has already restored its records to the buffer. Retrying
      // here would spin on a full disk; the next flush or debounced poll is the
      // retry.
      if (this.writeFailed) {
        return;
      }
    }
  }

  /** True while a write is outstanding; the frame body can skip polling. */
  isWriting(): boolean {
    return this.inFlight;
  }

  /**
   * Consumes LSNs for edits a checkpoint absorbed instead of journaling.
   *
   * The journal is the source of truth for sequence order; when an op reaches
   * disk through a checkpoint rather than an append, its sequence still has to
   * be spent, or the next record would reuse a number the checkpoint now covers.
   * The checkpoint is durable by the time this is called, so the persisted LSN
   * advances with it.
   *
   * @param count - How many edits the checkpoint absorbed.
   */
  markAbsorbed(count: number): void {
    if (!Number.isInteger(count) || count <= 0) {
      return;
    }
    this.journal.reserve(count);
    this.durableLsn = Math.max(this.durableLsn, this.journal.highestLsn());
  }

  /** The highest LSN known to be durable. */
  persistedLsn(): number {
    return this.durableLsn;
  }

  /**
   * Why the last autosave did not reach disk, or `undefined` when it did.
   *
   * This is what the app's save banner reads: a failed save must be visible the
   * moment it happens, not only in the console an iPad does not have.
   */
  lastFailure(): SaveFailure | undefined {
    return this.lastFailureValue;
  }

  /**
   * Subscribes to save failures and their recovery.
   *
   * Listeners see every change of {@link lastFailure} — a new failure, and
   * `undefined` when a later write lands cleanly. Not called per frame: an
   * autosave writes at most once per debounce window.
   *
   * @param listener - Called with the current failure, or `undefined` on recovery.
   * @returns A function that stops the subscription.
   */
  subscribeSaveFailures(listener: (failure: SaveFailure | undefined) => void): () => void {
    this.saveListeners.add(listener);
    return () => {
      this.saveListeners.delete(listener);
    };
  }

  /**
   * Records a failed checkpoint for the same banner a failed append reports to.
   *
   * The checkpoint lane is part of autosave's durability story, so a failure
   * there must reach the user through one vocabulary rather than disappearing
   * into an unhandled rejection.
   *
   * @param error - The failure the checkpoint sink rejected with.
   */
  noteCheckpointFailure(error: unknown): void {
    this.fail(toSaveFailure(error));
  }

  /**
   * Records a failure and tells the subscribers, when it is news.
   *
   * Deduplicated by value: a full disk fails every retry, and re-rendering the
   * banner with the same sentence would be churn on a frame budget.
   */
  private fail(failure: SaveFailure): void {
    if (failure.code === 'PERSIST_ENCODE_FAILED') {
      this.lostEdits = true;
    }
    this.setFailure(failure);
  }

  /** Reports the recovery of a write that landed cleanly, unless edits were lost. */
  private settle(): void {
    if (this.lostEdits) {
      return;
    }
    this.setFailure(undefined);
  }

  private setFailure(failure: SaveFailure | undefined): void {
    const changed =
      this.lastFailureValue?.code !== failure?.code ||
      this.lastFailureValue?.detail !== failure?.detail;
    this.lastFailureValue = failure;
    if (!changed) {
      return;
    }
    for (const listener of this.saveListeners) {
      listener(failure);
    }
  }

  /**
   * Whether the journal has grown enough to warrant a checkpoint.
   *
   * Both bounds from the plan §9.5: journal bytes, and record count. Either
   * tripping is enough; the caller runs the checkpoint when the app is idle.
   *
   * @param maxBytes - Byte budget for the journal region.
   * @param maxRecords - Record budget; defaults to plan §9.5's 10 000.
   * @returns True when a checkpoint should run.
   */
  needsCheckpoint(maxBytes: number, maxRecords = 10_000): boolean {
    if (this.journal.isEmpty()) {
      return false;
    }
    return this.journal.appendedBytes >= maxBytes || this.journal.pendingCount() >= maxRecords;
  }

  /**
   * Notes edits recovered on open, for a one-time notice (plan §9.8).
   *
   * @param count - Records replayed from the journal.
   */
  noteRecovered(count: number): void {
    this.recoveredEdits += count;
  }

  /**
   * Returns and clears the recovered-edit count.
   *
   * @returns The number of replayed edits since the last call; 0 when none, so
   *   the caller shows the notice once.
   */
  takeRecoveryNotice(): number {
    const count = this.recoveredEdits;
    this.recoveredEdits = 0;
    return count;
  }

  /**
   * Starts one write and publishes it as the current in-flight work.
   *
   * Every write goes through here so `poll` and `flush` share one promise: a
   * second caller joins the running write instead of taking a fresh snapshot of
   * a drained buffer. The outer `finally` clears the pointer only when it still
   * refers to this write, so a later write can never be hidden by an earlier
   * one finishing.
   */
  private beginWrite(): Promise<void> {
    const running = this.inFlightPromise;
    if (running !== undefined) {
      return running;
    }
    const write = this.startWrite().finally(() => {
      if (this.inFlightPromise === write) {
        this.inFlightPromise = undefined;
      }
    });
    this.inFlightPromise = write;
    return write;
  }

  /**
   * Takes the pending bytes and writes them.
   *
   * On failure the records are put back, so nothing is lost; the persisted LSN
   * does not advance until the sink resolves. `take()` clears the buffer, so a
   * re-append must not double-count: the restored bytes are re-framed from the
   * same ops, which is why the buffer exposes `restore` rather than a raw
   * byte append.
   */
  private async startWrite(): Promise<void> {
    const snapshot = this.journal.take();
    if (snapshot.rejected.length > 0) {
      // This build cannot encode the edit, so writing it again can never
      // succeed. Report it and keep going with the rest of the burst: a record
      // that fails to encode used to stop every later edit from being saved.
      this.fail({
        code: 'PERSIST_ENCODE_FAILED',
        detail: `journal record ${String(snapshot.rejected[0]?.sequence)} could not be encoded`,
      });
    }
    if (snapshot.bytes.byteLength === 0) {
      this.writeFailed = false;
      return;
    }
    this.inFlight = true;
    try {
      await this.sink.write({
        kind: 'append-journal',
        bytes: snapshot.bytes,
        journalLsn: snapshot.journalLsn,
      });
      this.durableLsn = snapshot.journalLsn;
      // Only this write's edits are durable. If another edit arrived while the
      // sink was pending, the buffer is non-empty and its timestamp must stay,
      // or `poll` would never see it as due.
      if (this.journal.isEmpty()) {
        this.lastEditAtMs = undefined;
      }
      this.writeFailed = false;
      this.settle();
    } catch (error) {
      // The buffer was drained by `take`; put the same records back so the next
      // flush retries them under their original LSNs.
      this.journal.restore(snapshot.records);
      this.writeFailed = true;
      this.fail(toSaveFailure(error));
    } finally {
      this.inFlight = false;
    }
  }
}
