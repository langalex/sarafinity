/**
 * The pending-journal buffer (plan §9.4, M4-6).
 *
 * The scene reports every accepted edit as an op; this holds them until the
 * autosave debounce fires and encodes them into one append. It owns nothing but
 * the queue and the LSN counter: the *policy* (when to flush, what to do with a
 * failed write) lives in the service, so both can be tested apart.
 *
 * Why buffer rather than encode on every edit: a stroke is one op but an eraser
 * sweep is many, and interning each into bytes on the input path would do work
 * in the handler (invariant 1) and produce one storage append per removed
 * stroke. Batching turns a sweep into one write.
 *
 * `appendedBytes` is an estimate for the checkpoint trigger — a rough count is
 * enough to answer "is the journal big enough to compact?", and computing the
 * exact encoded size would encode twice.
 */

import type { SceneOp } from '../../scene/index.ts';
import { encodeJournalRecord, type JournalRecord } from '../format/journal.ts';

/** Approximate framing cost per record: length(4) + crc(4). */
const FRAMING_BYTES = 8;

/** A sequence of ops waiting to be appended to the journal region. */
export class JournalBuffer {
  private readonly records: JournalRecord[] = [];
  private lsn: number;
  private bytes = 0;

  /**
   * @param lastPersistedLsn - The highest LSN already on disk (the footer's
   *   `journalLsn` on open, or 0 for a fresh document).
   */
  constructor(lastPersistedLsn: number) {
    this.lsn = lastPersistedLsn;
  }

  /** The LSN the next appended record will receive. */
  nextLsn(): number {
    return this.lsn + 1;
  }

  /** The highest LSN the buffer holds, or the initial LSN when empty. */
  highestLsn(): number {
    return this.lsn;
  }

  /** Rough bytes the pending records will occupy once framed. */
  get appendedBytes(): number {
    return this.bytes;
  }

  /** True when nothing has been appended since the last {@link take}. */
  isEmpty(): boolean {
    return this.records.length === 0;
  }

  /**
   * Queues an op.
   *
   * The estimate is deliberately cheap: a fixed frame cost plus a small guess
   * per op. It only feeds the "compact when the journal is large" trigger, which
   * does not need byte accuracy.
   *
   * @param op - The mutation that was committed to the scene.
   * @returns The sequence number assigned to it.
   */
  append(op: SceneOp): number {
    this.lsn += 1;
    this.records.push({ sequence: this.lsn, op });
    this.bytes += FRAMING_BYTES + estimateOpBytes(op);
    return this.lsn;
  }

  /**
   * Consumes sequence numbers for edits a checkpoint already reflects.
   *
   * The checkpoint path holds back ops it cannot journal safely — an `add` whose
   * style row the manifest lacks — and writes them into a new checkpoint
   * instead. They are not journal records, but they are edits, so they must
   * still advance the LSN: the next journal record has to sort after them or
   * replay would apply it out of order. Nothing is queued here; the checkpoint
   * is what makes these durable.
   *
   * @param count - How many sequence numbers to consume.
   * @returns The highest sequence number consumed; the buffer's LSN when 0.
   */
  reserve(count: number): number {
    if (!Number.isInteger(count) || count < 0) {
      throw new RangeError(`journal: reserve needs a non-negative integer, got ${String(count)}`);
    }
    this.lsn += count;
    return this.lsn;
  }

  /**
   * Encodes every pending record and clears the buffer.
   *
   * A record the codec refuses is not returned in `bytes` or in `records`: it is
   * reported in {@link JournalSnapshot.rejected} so the caller can tell the user.
   * Setting it aside instead of letting it throw is what keeps one
   * unrepresentable edit from stopping every edit after it — such a record used
   * to block the head of this queue for ever, and nothing drawn after it was
   * ever saved.
   *
   * @returns A snapshot: the framed bytes, the records they encode, the records
   *   that could not be encoded, and the LSN they hold.
   */
  take(): JournalSnapshot {
    if (this.records.length === 0) {
      return { bytes: new Uint8Array(0), records: [], rejected: [], journalLsn: this.lsn };
    }
    const { bytes, encoded, rejected } = encodeEncodable(this.records);
    const snapshot: JournalSnapshot = {
      bytes,
      records: encoded,
      rejected,
      journalLsn: this.lsn,
    };
    this.records.length = 0;
    this.bytes = 0;
    return snapshot;
  }

  /**
   * Returns a failed snapshot's records to the front of the queue.
   *
   * The LSN is not touched: these records already hold their sequence numbers,
   * and a retry must re-encode the same LSNs or replay would see a gap.
   *
   * @param records - The records from a {@link take} snapshot whose write failed.
   */
  restore(records: readonly JournalRecord[]): void {
    this.records.unshift(...records);
    for (const record of records) {
      this.bytes += FRAMING_BYTES + estimateOpBytes(record.op);
    }
  }

  /** Number of pending records, for tests and diagnostics. */
  pendingCount(): number {
    return this.records.length;
  }
}

/** The result of draining the buffer. */
export interface JournalSnapshot {
  readonly bytes: Uint8Array;
  /** The records `bytes` encodes, in the order they were appended. */
  readonly records: readonly JournalRecord[];
  /**
   * Records this build cannot encode, and which therefore did not reach disk.
   *
   * Empty in practice: the scene caps a stroke at the format's vertex limit.
   * Reported rather than thrown so the caller can surface them as a save
   * failure instead of retrying them — and failing — for ever.
   */
  readonly rejected: readonly JournalRecord[];
  /** The highest LSN in the buffer, including the rejected records. */
  readonly journalLsn: number;
}

/**
 * Frames the records it can and sets the rest aside.
 *
 * Concatenation happens here rather than through `encodeJournalRecords` because
 * each record has to be framed on its own: one unencodable op must not take the
 * whole burst down with it.
 *
 * @param records - The pending records, oldest first.
 * @returns The framed bytes, the records they encode, and the refused ones.
 */
function encodeEncodable(records: readonly JournalRecord[]): {
  readonly bytes: Uint8Array;
  readonly encoded: readonly JournalRecord[];
  readonly rejected: readonly JournalRecord[];
} {
  const chunks: Uint8Array[] = [];
  const encoded: JournalRecord[] = [];
  const rejected: JournalRecord[] = [];
  let total = 0;
  for (const record of records) {
    try {
      const framed = encodeJournalRecord(record);
      chunks.push(framed);
      encoded.push(record);
      total += framed.byteLength;
    } catch {
      // The op is not representable in this format version. It becomes a
      // reported failure, not a thrown one: see `JournalSnapshot.rejected`.
      rejected.push(record);
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { bytes, encoded, rejected };
}

/** A rough byte estimate for one op; see the class comment on accuracy. */
function estimateOpBytes(op: SceneOp): number {
  if (op.kind === 'remove') {
    return 16;
  }
  const { xs, ys, pressure } = op.object.geometry;
  // Metadata and ids are around 40 bytes for a short id; the SoA payload
  // dominates. The estimate errs low, which only delays compaction.
  return 40 + xs.byteLength + ys.byteLength + (pressure?.byteLength ?? 0);
}
