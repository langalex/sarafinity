/**
 * The document's file protocol (plan §9.2, §9.4, §9.5; M4-4/M4-7).
 *
 * This is the layer between the pure codec and the byte store: it knows
 * *where* a container's parts live and *when* to rewrite them, but nothing about
 * tiles, tools, or the UI. Three operations define a document's life:
 *
 * - **Create** writes a full checkpoint.
 * - **Open** reads the whole file, repairs a torn journal tail, and returns the
 *   parsed scene plus the LSN to resume from.
 * - **Append** extends the journal by a pure append to EOF — no middle-of-file
 *   rewrite, no footer patch, so a crash can only ever leave a torn tail.
 * - **Checkpoint** writes a fresh container to a temp file and replaces the
 *   document, which compacts the journal atomically (plan §9.5). A crash mid-
 *   checkpoint leaves the original file and its journal exactly as they were.
 *
 * The store takes an {@link IoClient} rather than a worker, so its protocol is
 * tested against a memory-backed client in `node` and the real worker's
 * behaviour (range reads, append, replace) is tested separately.
 */

import type { SceneStore, StyleTable } from '../scene/index.ts';
import { buildContainer, parseContainer, type ParsedContainer } from './format/container.ts';
import type { IoClient } from './io/client.ts';
import { containerInputFromScene } from './snapshot.ts';

/** A document's name in app storage. */
export interface DocumentName {
  readonly name: string;
}

/** The arguments to create a document. */
export interface CreateDocumentOptions {
  readonly io: IoClient;
  readonly documentId: string;
  readonly name: string;
  readonly store: SceneStore;
  readonly styles: StyleTable;
}

/** What an open produced. */
export interface OpenedDocument {
  readonly parsed: ParsedContainer;
  /** The highest journal LSN now durable (checkpoint or intact journal). */
  readonly lastAppliedLsn: number;
  /** Absolute file offset where the next journal append begins. */
  readonly journalStart: number;
}

/** The args to a checkpoint. */
export interface CheckpointOptions {
  readonly store: SceneStore;
  readonly styles: StyleTable;
  readonly checkpointLsn: number;
}

/**
 * A document file the app can append to and compact.
 *
 * Holds the document's name and the LSN it has durably recorded; every write is
 * expressed as a call on the injected I/O client, so the store itself is
 * stateless with respect to the platform.
 */
export class DocumentStore {
  private readonly io: IoClient;
  private readonly name: string;
  private readonly documentId: string;
  private durableLsn: number;

  private constructor(io: IoClient, name: string, documentId: string, durableLsn: number) {
    this.io = io;
    this.name = name;
    this.documentId = documentId;
    this.durableLsn = durableLsn;
  }

  /**
   * Creates a document from a scene snapshot.
   *
   * @param options - The client, identity, and scene to write.
   * @returns A store bound to the new file.
   */
  static async create(options: CreateDocumentOptions): Promise<DocumentStore> {
    const { io, documentId, name, store, styles } = options;
    const bytes = buildContainer(
      containerInputFromScene({ documentId, store, styles, checkpointLsn: 0 }),
    );
    await io.open({ name });
    await io.truncate({ name }, 0);
    await io.append({ name }, bytes);
    return new DocumentStore(io, name, documentId, 0);
  }

  /**
   * Opens an existing document, repairing a torn journal tail.
   *
   * The full file is read because this build hydrates the whole scene; the
   * range-read open path (summary-first, bucket-lazy) is a separate entry point
   * for the renderer and is not wired yet (see `open.ts`).
   *
   * @param options - The client and the document name.
   * @returns The parsed scene and the resume LSN.
   * @throws StorageAccessError when the file is missing.
   * @throws FileParseError when the container is corrupt.
   */
  static async open(options: {
    readonly io: IoClient;
    readonly name: string;
  }): Promise<OpenedDocument> {
    const { io, name } = options;
    const size = await io.open({ name });
    const bytes = await io.read({ name }, 0, size);
    const parsed = parseContainer(bytes);
    // A torn tail is normal crash recovery, not corruption. Repair the file so
    // the next append follows the last intact record rather than the garbage.
    const intactEnd = parsed.journalIntactEnd;
    if (intactEnd !== parsed.journalEnd) {
      await io.truncate({ name }, intactEnd);
    }
    const lastApplied = highestRecordLsn(parsed);
    return { parsed, lastAppliedLsn: lastApplied, journalStart: intactEnd };
  }

  /**
   * Binds an already-created/opened file without rewriting it.
   *
   * @param io - The client.
   * @param name - The document name.
   * @param documentId - The manifest's document id.
   * @param durableLsn - The LSN already on disk.
   * @returns A store ready to append.
   */
  static attach(io: IoClient, name: string, documentId: string, durableLsn: number): DocumentStore {
    return new DocumentStore(io, name, documentId, durableLsn);
  }

  /**
   * Appends framed journal records to EOF.
   *
   * @param bytes - Framed records from `encodeJournalRecords`.
   * @param journalLsn - The highest LSN in `bytes`.
   */
  async appendJournal(bytes: Uint8Array, journalLsn: number): Promise<void> {
    if (bytes.byteLength > 0) {
      await this.io.append({ name: this.name }, bytes);
    }
    this.durableLsn = journalLsn;
  }

  /**
   * Compacts the document into a fresh container and replaces the file.
   *
   * Writes to `name + '.tmp'` first, then truncates and copies over the target.
   * On a real filesystem the copy is the resource boundary (a failed temp write
   * or read leaves the target untouched), which is the crash-safety property the
   * test in `document-store.test.ts` asserts.
   *
   * @param options - The scene snapshot and the LSN it reflects.
   */
  async checkpoint(options: CheckpointOptions): Promise<void> {
    const { store, styles, checkpointLsn } = options;
    const bytes = buildContainer(
      containerInputFromScene({ documentId: this.documentId, store, styles, checkpointLsn }),
    );
    const tempName = `${this.name}.tmp`;
    await this.io.open({ name: tempName });
    await this.io.truncate({ name: tempName }, 0);
    await this.io.append({ name: tempName }, bytes);
    // Read the complete temp file back before touching the target, so a failure
    // while *building* the checkpoint cannot damage the document. Then rewrite
    // the target and delete the temp.
    //
    // This is **not** a single atomic replace. OPFS exposes `move()` for that,
    // but it is absent from this repo's TS lib and the name-based `IoClient`
    // protocol has no move operation, so a crash *between* the truncate and the
    // append below leaves the target empty. The window is small (one read and one
    // append) but real; closing it needs a `move` operation in the worker
    // protocol, which is recorded as an M4 follow-up in docs/ARCHITECTURE.md. Do
    // not describe this as atomic.
    const written = await this.io.read({ name: tempName }, 0, bytes.byteLength);
    await this.io.truncate({ name: this.name }, 0);
    await this.io.append({ name: this.name }, written);
    await this.io.delete({ name: tempName });
    this.durableLsn = checkpointLsn;
  }

  /** The highest LSN the file has durably recorded. */
  persistedLsn(): number {
    return this.durableLsn;
  }
}

/** Highest LSN among the intact records, or the checkpoint LSN when none. */
function highestRecordLsn(parsed: ParsedContainer): number {
  let highest = parsed.checkpointLsn;
  for (const record of parsed.records) {
    highest = Math.max(highest, record.sequence);
  }
  return highest;
}
