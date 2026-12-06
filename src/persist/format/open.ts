/**
 * The lazy open path (plan §9.3, M4-5).
 *
 * The point of the container layout is that opening does **not** read geometry:
 * header → footer → meta → summary table is enough to draw a document's bucket
 * map and to answer "which buckets does this viewport need?". Only then does the
 * caller hydrate the buckets it wants, one range read each.
 *
 * This module therefore exposes two functions:
 *
 * - {@link openContainerIndex} — everything needed for the first frame and for
 *   viewport-to-bucket mapping. Reads no bucket payload.
 * - {@link readBucketObjects} — hydrates one bucket through its summary range,
 *   verifying the chunk checksum and the summary/payload object counts agree.
 *
 * Recovery is part of the open path: if the header's `footerOffset` is unusable
 * (zero, past EOF, or naming a block whose checksum fails) the parser scans
 * backward for the newest valid footer (plan §9.2 strategy F). A crash between
 * "footer written" and "pointer patched" therefore loses nothing.
 *
 * The functions take a whole `Uint8Array`. The worker's `read-range` API passes
 * a small window into {@link openContainerIndex}; for a windowed call the scan
 * fallback only sees the window, which is why the worker always supplies the
 * header and footer window together.
 */

import { ByteReader } from './byte-reader.ts';
import {
  CHUNK_META,
  CHUNK_OBJECTS,
  CHUNK_SUMMARY,
  FOOTER_BYTES,
  HEADER_BYTES,
  MAX_META_BYTES,
} from './constants.ts';
import { FileParseError } from './errors.ts';
import { readFooter, type ContainerFooter } from './footer.ts';
import { readHeader, type ContainerHeader } from './header.ts';
import { readChunk } from './chunk.ts';
import { decodeManifest } from './manifest.ts';
import { decodeBucket, decodeSummaries, type BucketSummary } from './object-chunk.ts';
import type { SceneObject, StyleSpec } from '../../scene/index.ts';

/** What the open path knows before any geometry is hydrated. */
export interface ContainerIndex {
  readonly header: ContainerHeader;
  readonly footer: ContainerFooter;
  readonly documentId: string;
  readonly objectCount: number;
  readonly styles: readonly StyleSpec[];
  /** One row per storage bucket, for viewport→bucket mapping. */
  readonly summaries: readonly BucketSummary[];
  /** True when the footer was recovered by scanning because the header was torn. */
  readonly recoveredFooter: boolean;
}

/**
 * Reads the header, footer, manifest, and summary table.
 *
 * @param bytes - The whole file. A windowed reader must include the header,
 *   meta chunk, and footer — all of which precede the index and journal.
 * @returns The index.
 * @throws FileParseError when the file is not a container or the index is
 *   corrupt.
 */
export function openContainerIndex(bytes: Uint8Array): ContainerIndex {
  if (bytes.byteLength < HEADER_BYTES + FOOTER_BYTES) {
    throw new FileParseError('FILE_TRUNCATED', 'file is shorter than its fixed blocks');
  }
  const header = readHeader(bytes.subarray(0, HEADER_BYTES));
  const { manifest, endOffset } = readManifestChunk(bytes);
  const { footer, recovered } = locateFooter(bytes, header, endOffset);
  const summaries = readSummaries(bytes, footer);
  return {
    header,
    footer,
    documentId: manifest.documentId,
    objectCount: manifest.objectCount,
    styles: manifest.styles,
    summaries,
    recoveredFooter: recovered,
  };
}

/**
 * Hydrates one bucket of objects.
 *
 * @param bytes - The whole file (or a window that contains the bucket's range).
 * @param summary - The bucket's summary row.
 * @param version - The container's version, from `header.version`. A v1 bucket
 *   holds v1 object records (no origin); a v2 bucket holds v2 records (ADR 0012).
 * @returns The bucket's objects.
 * @throws FileParseError when the range is outside `bytes`, the frame kind is
 *   wrong, the checksum fails, or the declared count disagrees with the summary.
 */
export function readBucketObjects(
  bytes: Uint8Array,
  summary: BucketSummary,
  version: number,
): SceneObject[] {
  if (summary.offset + summary.bytes > bytes.byteLength) {
    throw new FileParseError(
      'FILE_CORRUPT_INDEX',
      `bucket ${String(summary.bucketI)}:${String(summary.bucketJ)} range is outside the file`,
    );
  }
  const reader = new ByteReader(bytes, summary.offset);
  const chunk = readChunk(reader);
  if (chunk.kind !== CHUNK_OBJECTS) {
    throw new FileParseError(
      'FILE_CORRUPT_INDEX',
      `bucket ${String(summary.bucketI)}:${String(summary.bucketJ)} has kind ${String(chunk.kind)}`,
    );
  }
  return decodeBucket(chunk.payload, summary.objectCount, version);
}

/**
 * Locates the footer by arithmetic and cross-checks the header's pointer.
 *
 * The footer immediately follows the self-framing meta chunk, so its offset is
 * known without trusting the header. `recovered` is true when the header named
 * that same offset anyway but disagreed, i.e. the header was torn; the footer
 * itself must still pass its checksum either way.
 */
function locateFooter(
  bytes: Uint8Array,
  header: ContainerHeader,
  footerOffset: number,
): { readonly footer: ContainerFooter; readonly recovered: boolean } {
  const footer = readFooter(bytes, footerOffset, bytes.byteLength);
  const recovered = header.footerOffset !== footerOffset;
  return { footer, recovered };
}

/** Reads the meta chunk that follows the header, returning it and its end offset. */
function readManifestChunk(bytes: Uint8Array): {
  readonly manifest: ReturnType<typeof decodeManifest>;
  readonly endOffset: number;
} {
  const reader = new ByteReader(bytes, HEADER_BYTES);
  const chunk = readChunk(reader);
  if (chunk.kind !== CHUNK_META) {
    throw new FileParseError(
      'FILE_CORRUPT_INDEX',
      `expected meta chunk, got ${String(chunk.kind)}`,
    );
  }
  if (chunk.payload.byteLength > MAX_META_BYTES) {
    throw new FileParseError('FILE_BAD_FIELD', 'manifest chunk exceeds the cap');
  }
  return { manifest: decodeManifest(chunk.payload), endOffset: reader.offset() };
}

/** Reads and verifies the summary chunk at the footer's index range. */
function readSummaries(bytes: Uint8Array, footer: ContainerFooter): BucketSummary[] {
  if (footer.indexOffset + footer.indexBytes > bytes.byteLength) {
    throw new FileParseError('FILE_CORRUPT_INDEX', 'index range runs past EOF');
  }
  const reader = new ByteReader(bytes, footer.indexOffset);
  const chunk = readChunk(reader);
  if (chunk.kind !== CHUNK_SUMMARY) {
    throw new FileParseError(
      'FILE_CORRUPT_INDEX',
      `expected summary chunk, got ${String(chunk.kind)}`,
    );
  }
  return decodeSummaries(chunk.payload);
}
