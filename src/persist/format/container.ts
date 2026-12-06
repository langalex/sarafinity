/**
 * The `.srfn` container: build it from a snapshot, parse it back (plan §9.2,
 * M4-2/M4-3).
 *
 * ```
 * [header 64]
 * [meta chunk]           manifest: document id, bucket span, styles
 * [footer 64]            ranges, LSNs, checksum
 * [index region]         summary chunk, then one chunk per bucket
 * [journal region]       framed records, appended to EOF
 * ```
 *
 * **The footer is fixed and the journal appends to EOF.** That is the one
 * departure from the plan's "append a new footer after each flush" sketch (§9.2
 * strategy F), and it is deliberate: a flush becomes a pure append that touches
 * neither the header nor the footer, so there is no pointer to patch and nothing
 * in the middle of the file to rewrite. A crash mid-append leaves a torn tail,
 * which the journal's per-record framing and checksum detect and stop at; the
 * intact prefix replays. The atomic checkpoint (temp file + replace) is what
 * truncates the journal.
 *
 * The footer sits immediately after the meta chunk, which makes its offset
 * *derivable* — `64 + metaChunkLength` — rather than only discoverable through
 * the header. The header's `footerOffset` is then redundant validation, and a
 * torn header still recovers: read the self-framing meta chunk at 64, compute
 * the footer offset, verify the footer's checksum. This replaces the plan's
 * backward scan, which cannot work once the journal grows past the scan window.
 *
 * The index region is addressed by the footer, not by the meta chunk, so the
 * open path is header → meta → footer → index → summaries and never inflates
 * the object bytes it does not need (plan §9.3).
 *
 * **Parse is all-or-nothing for a checkpoint, tolerant for a journal.** A
 * corrupt index makes the document unopenable — geometry with no directory is
 * not artwork — and is reported as such. A torn *journal* is the expected
 * crash-recovery case and yields the intact prefix, never an error.
 */

import type { SceneObject, StyleSpec } from '../../scene/index.ts';
import { ByteReader } from './byte-reader.ts';
import { buildFooter, readFooter, type ContainerFooter } from './footer.ts';
import { buildHeader, readHeader, type ContainerHeader } from './header.ts';
import { DEFAULT_CHUNK_SPAN_WORLD, FORMAT_VERSION, HEADER_BYTES } from './constants.ts';
import { decodeJournal, encodeJournalRecords, type JournalRecord } from './journal.ts';
import { decodeManifest, encodeManifest } from './manifest.ts';
import { encodeChunk, readChunk } from './chunk.ts';
import { CHUNK_META, CHUNK_OBJECTS, CHUNK_SUMMARY, FOOTER_BYTES } from './constants.ts';
import { FileParseError } from './errors.ts';
import {
  decodeBucket,
  decodeSummaries,
  encodeObjectBlock,
  type BucketSummary,
} from './object-chunk.ts';

/** A checkpoint snapshot: everything needed to write a fresh container body. */
export interface ContainerInput {
  readonly documentId: string;
  readonly styles: readonly StyleSpec[];
  readonly objects: readonly SceneObject[];
  /** Journal records to append after the checkpoint; usually empty. */
  readonly records?: readonly JournalRecord[];
  /** Highest journal LSN; defaults to the last record's sequence or 0. */
  readonly journalLsn?: number;
  /** LSN the checkpoint reflects; defaults to 0. */
  readonly checkpointLsn?: number;
  /** Bucket grid edge in world units; defaults to 4096. */
  readonly chunkSpanWorld?: number;
}

/** Everything a parsed container yields. */
export interface ParsedContainer {
  readonly header: ContainerHeader;
  readonly documentId: string;
  readonly styles: readonly StyleSpec[];
  /** Bucket summaries, for the lazy open path. */
  readonly summaries: readonly BucketSummary[];
  /** Every object in the checkpoint. */
  readonly objects: readonly SceneObject[];
  /** Intact journal records after the checkpoint, in sequence order. */
  readonly records: readonly JournalRecord[];
  readonly journalLsn: number;
  readonly checkpointLsn: number;
  /** Absolute offset of the first journal byte. */
  readonly journalStart: number;
  /** Absolute offset of the journal region's end (the file's end). */
  readonly journalEnd: number;
  /**
   * Absolute offset where the intact journal's last record ends.
   *
   * Equals `journalEnd` for a clean file; smaller after a torn tail, which is
   * exactly the offset a recovery truncate must cut back to.
   */
  readonly journalIntactEnd: number;
}

/**
 * Builds a complete container.
 *
 * @param input - The checkpoint snapshot.
 * @returns The file bytes.
 * @throws RangeError when the snapshot is not representable.
 */
export function buildContainer(input: ContainerInput): Uint8Array {
  const parts = assembleContainer(input);
  const total =
    parts.header.byteLength +
    parts.metaChunk.byteLength +
    parts.block.summaryChunk.byteLength +
    sumBytes(parts.block.bucketChunks) +
    parts.journalBytes.byteLength +
    parts.footerBytes.byteLength;
  const out = new Uint8Array(total);
  let cursor = 0;
  // File order: header, meta, footer, index, journal (see the layout note).
  for (const part of [
    parts.header,
    parts.metaChunk,
    parts.footerBytes,
    parts.block.summaryChunk,
    ...parts.block.bucketChunks,
    parts.journalBytes,
  ]) {
    out.set(part, cursor);
    cursor += part.byteLength;
  }
  return out;
}

/** The pieces of a container, in file order, each already encoded. */
interface ContainerParts {
  readonly header: Uint8Array;
  readonly metaChunk: Uint8Array;
  readonly block: {
    readonly summaryChunk: Uint8Array;
    readonly bucketChunks: readonly Uint8Array[];
  };
  readonly journalBytes: Uint8Array;
  readonly footerBytes: Uint8Array;
}

/**
 * Encodes every part and resolves the offsets that depend on each other.
 *
 * Split from {@link buildContainer} for the AGENTS.md §6 function-size limit,
 * and because "lay out the file" and "concatenate the bytes" are separate ideas
 * — the layout is where the offset arithmetic lives and is worth reading alone.
 */
function assembleContainer(input: ContainerInput): ContainerParts {
  const chunkSpanWorld = input.chunkSpanWorld ?? DEFAULT_CHUNK_SPAN_WORLD;
  const records = input.records ?? [];
  const journalLsn =
    input.journalLsn ?? (records.length === 0 ? 0 : (records[records.length - 1]?.sequence ?? 0));
  const metaChunk = encodeChunk(
    CHUNK_META,
    encodeManifest({
      documentId: input.documentId,
      chunkSpanWorld,
      objectCount: input.objects.length,
      styles: input.styles,
    }),
  );

  // Footer first, so its offset is derivable from the self-framing meta chunk.
  const footerOffset = HEADER_BYTES + metaChunk.byteLength;
  const indexOffset = footerOffset + FOOTER_BYTES;
  const block = encodeObjectBlock(input.objects, chunkSpanWorld, indexOffset);
  const indexBytes = block.summaryChunk.byteLength + sumBytes(block.bucketChunks);
  const journalBytes = encodeJournalBlock(records);
  const journalStart = indexOffset + indexBytes;
  const fileLength = journalStart + journalBytes.byteLength;
  const footer: ContainerFooter = {
    version: FORMAT_VERSION,
    indexOffset,
    indexBytes,
    journalStart,
    // At build time the region's end is the file's end; later appends grow past
    // it and the reader decodes to EOF (see the layout note above).
    journalEnd: fileLength,
    journalLsn,
    checkpointLsn: input.checkpointLsn ?? 0,
  };
  const header = buildHeader({
    version: FORMAT_VERSION,
    flags: 0,
    chunkSpanWorld,
    footerOffset,
  });
  return {
    header,
    metaChunk,
    block,
    journalBytes,
    footerBytes: buildFooter(footer, fileLength),
  };
}

/**
 * Parses a whole container.
 *
 * @param bytes - The file.
 * @returns The header, manifest, summaries, objects, and journal records.
 * @throws FileParseError when the header, index, or a bucket is corrupt. A torn
 *   journal is *not* an error; its intact prefix is returned.
 */
export function parseContainer(bytes: Uint8Array): ParsedContainer {
  const front = readFront(bytes);
  const summaries = readSummaryTable(bytes, front.footer.indexOffset);
  const objects = readAllBuckets(bytes, summaries, front.header.version);
  // The journal runs from its start to EOF: appends grow the file past the
  // footer's build-time `journalEnd`, so EOF, not that stale bound, is the end.
  const journalBytes = bytes.subarray(front.footer.journalStart);
  const decoded = decodeJournal(journalBytes, front.header.version);
  return {
    header: front.header,
    documentId: front.manifest.documentId,
    styles: front.manifest.styles,
    summaries,
    objects,
    records: decoded.records,
    journalLsn: front.footer.journalLsn,
    checkpointLsn: front.footer.checkpointLsn,
    journalStart: front.footer.journalStart,
    journalEnd: bytes.byteLength,
    journalIntactEnd: front.footer.journalStart + decoded.consumedBytes,
  };
}

/** The header, manifest, and footer, cross-checked against each other. */
interface ContainerFront {
  readonly header: ContainerHeader;
  readonly manifest: ReturnType<typeof decodeManifest>;
  readonly footer: ContainerFooter;
}

/** Reads the fixed blocks at the front of the file. */
function readFront(bytes: Uint8Array): ContainerFront {
  const header = readHeader(bytes.subarray(0, HEADER_BYTES));
  if (header.footerOffset === 0) {
    throw new FileParseError('FILE_CORRUPT_HEADER', 'no footer pointer');
  }
  // Meta chunk immediately follows the header; reading it first lets the footer
  // be located by arithmetic rather than by the header pointer (see layout note).
  const metaReader = new ByteReader(bytes, HEADER_BYTES);
  const meta = readChunk(metaReader);
  if (meta.kind !== CHUNK_META) {
    throw new FileParseError('FILE_CORRUPT_INDEX', `expected meta chunk, got ${String(meta.kind)}`);
  }
  const manifest = decodeManifest(meta.payload);
  const footer = readFooter(bytes, metaReader.offset(), bytes.byteLength);
  // The header version is the one object records are decoded with; a footer
  // claiming a different one is an inconsistent file (ADR 0012 migration).
  if (footer.version !== header.version) {
    throw new FileParseError(
      'FILE_CORRUPT_FOOTER',
      `footer version ${String(footer.version)} disagrees with header ${String(header.version)}`,
    );
  }
  return { header, manifest, footer };
}

/** Reads the summary chunk at an offset. */
function readSummaryTable(bytes: Uint8Array, indexOffset: number): BucketSummary[] {
  const summaryChunk = readChunk(new ByteReader(bytes, indexOffset));
  if (summaryChunk.kind !== CHUNK_SUMMARY) {
    throw new FileParseError(
      'FILE_CORRUPT_INDEX',
      `expected summary chunk, got ${String(summaryChunk.kind)}`,
    );
  }
  return decodeSummaries(summaryChunk.payload);
}

/** Decodes every bucket in summary order. */
function readAllBuckets(
  bytes: Uint8Array,
  summaries: readonly BucketSummary[],
  version: number,
): SceneObject[] {
  const objects: SceneObject[] = [];
  for (const summary of summaries) {
    const bucketChunk = readChunk(new ByteReader(bytes, summary.offset));
    if (bucketChunk.kind !== CHUNK_OBJECTS) {
      throw new FileParseError(
        'FILE_CORRUPT_INDEX',
        `bucket ${String(summary.bucketI)}:${String(summary.bucketJ)} has kind ${String(bucketChunk.kind)}`,
      );
    }
    objects.push(...decodeBucket(bucketChunk.payload, summary.objectCount, version));
  }
  return objects;
}

/** Sums chunk lengths. */
function sumBytes(chunks: readonly Uint8Array[]): number {
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  return total;
}

/** Encodes the journal region; no records means an empty region, not a chunk. */
function encodeJournalBlock(records: readonly JournalRecord[]): Uint8Array {
  return records.length === 0 ? new Uint8Array(0) : encodeJournalRecords(records);
}
