/**
 * Journal record framing (plan §9.2, §9.4; M4-6).
 *
 * The journal is an append-only run of framed records after the checkpointed
 * body of a container:
 *
 * ```
 * [len u32][type u8][seq u64][payload …][crc32 u32]
 * ```
 *
 * `len` is the **body** length: everything from `type` through the payload,
 * excluding the length prefix and the trailing checksum. That makes the frame's
 * total size exactly `len + 8`, so a torn tail is detected two ways: a length
 * that runs past the bytes we have, or a checksum mismatch. Either way the
 * decoder stops and reports how many bytes were intact, and the caller replays
 * that prefix. **A partial record is never applied.** Applying half a stroke is
 * worse than losing one edit.
 *
 * The checksum covers the body (type + seq + payload) but **not** the length
 * prefix. That lets the decoder locate the payload without trusting `len` for a
 * read, then verify it: the length is used only to find the record boundary, and
 * the CRC decides whether the bytes are the record the writer intended.
 *
 * `seq` is the LSN. It is per-record and monotonic; replay applies records with
 * `seq > checkpointLsn` in order and ignores the rest, so replay is idempotent
 * per seq (plan §9.4).
 *
 * **Records are decoded with the container's version.** A v1 file's journal holds
 * v1 object records (absolute coordinates, no origin); a v2 file's holds v2
 * records (ADR 0012). The version is a property of the file, not of an individual
 * record: a v1 journal cannot follow a v2 checkpoint, because a checkpoint
 * rewrites the whole file and truncates the journal.
 */

import { objectId, type SceneOp } from '../../scene/index.ts';
import { ByteReader } from './byte-reader.ts';
import { ByteWriter } from './byte-writer.ts';
import { crc32 } from './crc32.ts';
import { FileParseError } from './errors.ts';
import { readSceneObject, writeSceneObject } from './object-codec.ts';
import { FORMAT_VERSION } from './constants.ts';

/** Record kinds. `op` is a scene mutation; the others are reserved markers. */
export const RECORD_OP = 1;

/** Header bytes before a record's payload: len(4) + type(1) + seq(8). */
const HEADER_BYTES = 13;
/** Trailing checksum bytes. */
const CRC_BYTES = 4;
/** A record this large is corruption, not an edit; refuse before allocating. */
const MAX_RECORD_BYTES = 16 * 1024 * 1024;

/** One journal record: a sequence number and the mutation it carries. */
export interface JournalRecord {
  /** Monotonic log sequence number (LSN). */
  readonly sequence: number;
  readonly op: SceneOp;
}

/** What a journal range decoded to. */
export interface JournalDecodeResult {
  /** Records that passed framing and checksums, in file order. */
  readonly records: readonly JournalRecord[];
  /** Bytes consumed by intact records; a torn tail starts here. */
  readonly consumedBytes: number;
  /** True when decoding stopped early because the tail was torn or corrupt. */
  readonly truncated: boolean;
}

/**
 * Encodes one record.
 *
 * @param record - The sequence number and op.
 * @returns The framed bytes.
 * @throws RangeError when the op cannot be represented.
 */
export function encodeJournalRecord(record: JournalRecord): Uint8Array {
  const body = new ByteWriter(64);
  body.u8(RECORD_OP);
  body.u64(record.sequence);
  writeSceneOp(body, record.op);
  const bodyBytes = body.toBytes();

  const framed = new ByteWriter(bodyBytes.byteLength + HEADER_BYTES + CRC_BYTES);
  framed.u32(bodyBytes.byteLength);
  framed.bytes(bodyBytes);
  framed.u32(crc32(bodyBytes));
  return framed.toBytes().slice();
}

/**
 * Encodes several records into one appendable block.
 *
 * One write per flush rather than one per record: the plan's debounce batches
 * edits, and a single append keeps a burst of strokes to one storage call.
 *
 * @param records - Records in sequence order.
 * @returns The concatenated framed bytes.
 */
export function encodeJournalRecords(records: readonly JournalRecord[]): Uint8Array {
  const chunks = records.map((record) => encodeJournalRecord(record));
  let total = 0;
  for (const chunk of chunks) {
    total += chunk.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Decodes a journal range, stopping at the first torn or corrupt record.
 *
 * Never throws for truncation or a bad checksum: both mean "the tail was not
 * fully written", which is the normal crash-recovery case and must not fail the
 * open. It throws only when an intact frame carries a payload that is not a
 * valid op, which is a writer bug or a checksum collision — rare enough that
 * refusing loudly is the right call.
 *
 * @param bytes - The journal region, from `checkpointEnd` to `journalEnd`.
 * @returns The intact records and the byte count they occupied.
 * @throws FileParseError when an intact record's payload is not decodable.
 */
export function decodeJournal(bytes: Uint8Array, version = FORMAT_VERSION): JournalDecodeResult {
  const records: JournalRecord[] = [];
  const reader = new ByteReader(bytes);
  while (reader.remaining() > 0) {
    // A tail shorter than a header is a torn write, not an error.
    if (reader.remaining() < HEADER_BYTES) {
      return { records, consumedBytes: reader.offset(), truncated: true };
    }
    const start = reader.offset();
    const bodyLength = reader.u32();
    if (bodyLength < 9 || bodyLength > MAX_RECORD_BYTES || bodyLength > reader.remaining()) {
      return { records, consumedBytes: start, truncated: true };
    }
    const body = bytes.subarray(start + 4, start + 4 + bodyLength);
    const storedCrc = readU32At(bytes, start + 4 + bodyLength);
    if (storedCrc !== crc32(body)) {
      return { records, consumedBytes: start, truncated: true };
    }
    reader.seek(start + 4 + bodyLength + CRC_BYTES);
    const record = decodeBody(body, start, version);
    records.push(record);
  }
  return { records, consumedBytes: reader.offset(), truncated: false };
}

/** Decodes a verified record body, throwing a typed error on a bad payload. */
function decodeBody(body: Uint8Array, start: number, version: number): JournalRecord {
  const reader = new ByteReader(body);
  const type = reader.u8();
  const sequence = reader.u64();
  if (type !== RECORD_OP) {
    throw new FileParseError('FILE_BAD_FIELD', `unknown journal record type ${String(type)}`);
  }
  try {
    return { sequence, op: readSceneOp(reader, version) };
  } catch (error) {
    if (error instanceof FileParseError) {
      throw new FileParseError(error.code, `record at ${String(start)}: ${error.detail}`);
    }
    throw error;
  }
}

/** Reads a little-endian u32 at an absolute offset. */
function readU32At(bytes: Uint8Array, offset: number): number {
  return new ByteReader(bytes, offset).u32();
}

/**
 * Writes a scene op.
 *
 * Ops reference whole objects (scene/ops.ts), so the payload is the kind tag and
 * the object or id. Unknown op kinds are a format error on read, by design: a
 * file from a newer writer must fail loudly rather than apply half an edit.
 */
export function writeSceneOp(writer: ByteWriter, op: SceneOp): void {
  switch (op.kind) {
    case 'add':
      writer.u8(1);
      writeSceneObject(writer, op.object);
      return;
    case 'remove':
      writer.u8(2);
      writer.u16(new TextEncoder().encode(String(op.id)).byteLength);
      writer.utf8(String(op.id));
      return;
  }
}

/**
 * Reads a scene op.
 *
 * @throws FileParseError when the bytes are truncated or the kind is unknown.
 */
export function readSceneOp(reader: ByteReader, version = FORMAT_VERSION): SceneOp {
  const kind = reader.u8();
  if (kind === 1) {
    return { kind: 'add', object: readSceneObject(reader, version) };
  }
  if (kind === 2) {
    const byteLength = reader.u16();
    const text = reader.utf8(byteLength);
    if (text.length === 0) {
      throw new FileParseError('FILE_BAD_FIELD', 'remove op names an empty id');
    }
    return { kind: 'remove', id: objectId(text) };
  }
  throw new FileParseError('FILE_BAD_FIELD', `unknown scene op kind ${String(kind)}`);
}
