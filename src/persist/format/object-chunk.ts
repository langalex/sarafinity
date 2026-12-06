/**
 * The object block: bucket-grouped scene objects plus the bucket summary table
 * (plan §9.2, §9.3; M4-3).
 *
 * The plan's open-path trick is that opening reads *summaries*, not geometry.
 * The block therefore has two parts:
 *
 * 1. **The summary table.** One row per bucket: the bucket's world cell, its
 *    object count, and the absolute byte range of its payload. A reader decides
 *    which buckets a viewport needs without touching their geometry.
 * 2. **The bucket payloads.** Each bucket is its own framed, checksummed chunk.
 *    A corrupt bucket is skipped and reported; the rest of the document still
 *    opens (plan §9.2 "corrupt chunk = skip + report, never crash").
 *
 * Objects are grouped by their bbox **centre**, so a lazily hydrating reader
 * maps a viewport to a small set of buckets by direct arithmetic: storage
 * grouping is by position, not by identity. Buckets are emitted in a
 * deterministic cell order so the same document always encodes to the same
 * bytes (AGENTS.md §6).
 */

import type { SceneObject } from '../../scene/index.ts';
import { ByteReader } from './byte-reader.ts';
import { ByteWriter } from './byte-writer.ts';
import { encodeChunk } from './chunk.ts';
import { CHUNK_OBJECTS, CHUNK_SUMMARY, FORMAT_VERSION, SUMMARY_ROW_BYTES } from './constants.ts';
import { FileParseError } from './errors.ts';
import { readSceneObject, writeSceneObject } from './object-codec.ts';

/** A bucket's address: its grid cell and world bounds. */
export interface BucketCell {
  readonly bucketI: number;
  readonly bucketJ: number;
  readonly minXWorld: number;
  readonly minYWorld: number;
  readonly maxXWorld: number;
  readonly maxYWorld: number;
}

/** One bucket's summary row, as read lazily by the open path. */
export interface BucketSummary extends BucketCell {
  readonly objectCount: number;
  /** Absolute file offset of the bucket chunk frame. */
  readonly offset: number;
  /** Byte length of the bucket chunk frame, header and checksum included. */
  readonly bytes: number;
}

/** The encoded object block: summary chunk, bucket chunks, and the summaries. */
export interface EncodedObjects {
  readonly summaryChunk: Uint8Array;
  readonly bucketChunks: readonly Uint8Array[];
  readonly summaries: readonly BucketSummary[];
}

/** One bucket with the objects assigned to it. */
interface Bucket {
  readonly cell: BucketCell;
  readonly objects: SceneObject[];
}

/** Bytes before the summary chunk's rows: 8 frame + 4 count + 4 crc. */
const SUMMARY_OVERHEAD_BYTES = 16;

/**
 * Encodes every object into bucket-grouped chunks.
 *
 * `baseOffset` is where the object block will start in the final file, so the
 * summary's ranges are absolute and a reader can range-read one bucket without
 * re-deriving the layout.
 *
 * @param objects - Every object in the document.
 * @param chunkSpanWorld - The bucket grid edge, a positive integer.
 * @param baseOffset - Absolute file offset where this block starts.
 * @returns The summary chunk, the bucket chunks, and the summaries.
 * @throws RangeError when the chunk span is invalid.
 */
export function encodeObjectBlock(
  objects: readonly SceneObject[],
  chunkSpanWorld: number,
  baseOffset: number,
): EncodedObjects {
  if (!Number.isInteger(chunkSpanWorld) || chunkSpanWorld <= 0) {
    throw new RangeError(`chunk span must be a positive integer, got ${String(chunkSpanWorld)}`);
  }
  const buckets = groupByBucket(objects, chunkSpanWorld);
  const bucketChunks = buckets.map((bucket) =>
    encodeChunk(CHUNK_OBJECTS, encodeBucketBody(bucket)),
  );
  const summaries = summariseBuckets(buckets, bucketChunks, baseOffset);
  return {
    summaryChunk: encodeChunk(CHUNK_SUMMARY, encodeSummaryBody(summaries)),
    bucketChunks,
    summaries,
  };
}

/**
 * Decodes the summary table chunk's payload.
 *
 * @param payload - The summary chunk's payload.
 * @returns One row per bucket.
 * @throws FileParseError when a row is truncated or a rect is inverted.
 */
export function decodeSummaries(payload: Uint8Array): BucketSummary[] {
  const reader = new ByteReader(payload);
  const count = reader.u32();
  if (count > payload.byteLength / SUMMARY_ROW_BYTES) {
    throw new FileParseError('FILE_CORRUPT_INDEX', `summary count ${String(count)} is absurd`);
  }
  const summaries: BucketSummary[] = [];
  for (let index = 0; index < count; index += 1) {
    const bucketI = reader.i32();
    const bucketJ = reader.i32();
    const minXWorld = reader.f32();
    const minYWorld = reader.f32();
    const maxXWorld = reader.f32();
    const maxYWorld = reader.f32();
    const objectCount = reader.u32();
    const offset = reader.u64();
    const bytes = reader.u64();
    if (minXWorld > maxXWorld || minYWorld > maxYWorld) {
      throw new FileParseError('FILE_CORRUPT_INDEX', 'summary has an inverted bucket rect');
    }
    summaries.push({
      bucketI,
      bucketJ,
      minXWorld,
      minYWorld,
      maxXWorld,
      maxYWorld,
      objectCount,
      offset,
      bytes,
    });
  }
  return summaries;
}

/**
 * Decodes one bucket chunk payload.
 *
 * @param payload - The bucket chunk's payload.
 * @param expectedCount - The count from the summary. A mismatch means the
 *   summary and the payload disagree, which is corruption.
 * @param version - The container's format version, which the object decoder
 *   needs to know whether a pen stroke carries an origin. Defaults to the
 *   current version for a caller decoding bytes this build just wrote.
 * @returns The bucket's objects.
 * @throws FileParseError when the count disagrees or an object is invalid.
 */
export function decodeBucket(
  payload: Uint8Array,
  expectedCount: number,
  version = FORMAT_VERSION,
): SceneObject[] {
  const reader = new ByteReader(payload);
  const declaredCount = reader.u32();
  if (declaredCount !== expectedCount) {
    throw new FileParseError(
      'FILE_CORRUPT_INDEX',
      `bucket declares ${String(declaredCount)} objects, summary says ${String(expectedCount)}`,
    );
  }
  const objects: SceneObject[] = [];
  for (let index = 0; index < declaredCount; index += 1) {
    objects.push(readSceneObject(reader, version));
  }
  return objects;
}

/** Assigns objects to grid buckets by bbox centre, in deterministic cell order. */
function groupByBucket(objects: readonly SceneObject[], chunkSpanWorld: number): Bucket[] {
  const buckets = new Map<string, Bucket>();
  for (const object of objects) {
    const centreX = (object.bbox.minXWorld + object.bbox.maxXWorld) / 2;
    const centreY = (object.bbox.minYWorld + object.bbox.maxYWorld) / 2;
    const bucketI = Math.floor(centreX / chunkSpanWorld);
    const bucketJ = Math.floor(centreY / chunkSpanWorld);
    const key = `${String(bucketI)}:${String(bucketJ)}`;
    let bucket = buckets.get(key);
    if (bucket === undefined) {
      bucket = {
        cell: {
          bucketI,
          bucketJ,
          minXWorld: bucketI * chunkSpanWorld,
          minYWorld: bucketJ * chunkSpanWorld,
          maxXWorld: (bucketI + 1) * chunkSpanWorld,
          maxYWorld: (bucketJ + 1) * chunkSpanWorld,
        },
        objects: [],
      };
      buckets.set(key, bucket);
    }
    bucket.objects.push(object);
  }
  return Array.from(buckets.values()).sort((a, b) =>
    a.cell.bucketJ !== b.cell.bucketJ
      ? a.cell.bucketJ - b.cell.bucketJ
      : a.cell.bucketI - b.cell.bucketI,
  );
}

/** Encodes one bucket's payload: object count, then objects. */
function encodeBucketBody(bucket: Bucket): Uint8Array {
  const body = new ByteWriter(64);
  body.u32(bucket.objects.length);
  for (const object of bucket.objects) {
    writeSceneObject(body, object);
  }
  return body.toBytes().slice();
}

/**
 * Builds a summary row for each bucket.
 *
 * Offsets are computed from the fixed summary size and each chunk's actual
 * length, so the encoded ranges are exact by construction — the earlier version
 * of this function estimated them, which is how an index drifts from its body.
 */
function summariseBuckets(
  buckets: readonly Bucket[],
  bucketChunks: readonly Uint8Array[],
  baseOffset: number,
): BucketSummary[] {
  let offset = baseOffset + SUMMARY_OVERHEAD_BYTES + buckets.length * SUMMARY_ROW_BYTES;
  const summaries: BucketSummary[] = [];
  for (let index = 0; index < buckets.length; index += 1) {
    const bucket = buckets[index];
    const chunk = bucketChunks[index];
    if (bucket === undefined || chunk === undefined) {
      continue;
    }
    summaries.push({
      ...bucket.cell,
      objectCount: bucket.objects.length,
      offset,
      bytes: chunk.byteLength,
    });
    offset += chunk.byteLength;
  }
  return summaries;
}

/** Encodes the summary table payload: row count, then fixed-stride rows. */
function encodeSummaryBody(summaries: readonly BucketSummary[]): Uint8Array {
  const writer = new ByteWriter(summaries.length * SUMMARY_ROW_BYTES + 4);
  writer.u32(summaries.length);
  for (const summary of summaries) {
    writer.i32(summary.bucketI);
    writer.i32(summary.bucketJ);
    writer.f32(summary.minXWorld);
    writer.f32(summary.minYWorld);
    writer.f32(summary.maxXWorld);
    writer.f32(summary.maxYWorld);
    writer.u32(summary.objectCount);
    writer.u64(summary.offset);
    writer.u64(summary.bytes);
  }
  return writer.toBytes().slice();
}
