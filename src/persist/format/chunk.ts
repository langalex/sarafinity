/**
 * Chunk framing for the container body (plan §9.2, M4-2).
 *
 * ```
 * [kind u8][flags u8][reserved u16][payloadBytes u32][payload][crc32 u32]
 * ```
 *
 * Every chunk carries its kind, its length, and a checksum over its payload.
 * An unknown kind is skippable (a newer minor writer may add one), but a
 * *known* kind with a bad checksum is a corrupt document: the index cannot be
 * rebuilt around a chunk whose bytes are wrong, so the parser reports it.
 *
 * The reserved field is written as zero and ignored on read. It exists so a
 * future flag (compression, as plan §9.2 anticipates) can be added without
 * changing the frame layout.
 */

import type { ByteReader } from './byte-reader.ts';
import { ByteWriter } from './byte-writer.ts';
import { crc32 } from './crc32.ts';
import { MAX_CHUNK_BYTES } from './constants.ts';
import { FileParseError } from './errors.ts';

/** Header bytes before a chunk's payload: kind(1) + flags(1) + reserved(2) + len(4). */
export const CHUNK_HEADER_BYTES = 8;

/** One framed chunk. */
export interface Chunk {
  readonly kind: number;
  readonly flags: number;
  readonly payload: Uint8Array;
}

/**
 * Frames a payload as a chunk.
 *
 * @param kind - The chunk kind tag.
 * @param payload - The payload bytes.
 * @param flags - Reserved flags; defaults to 0.
 * @returns The framed bytes.
 * @throws RangeError when the payload is larger than the cap.
 */
export function encodeChunk(kind: number, payload: Uint8Array, flags = 0): Uint8Array {
  if (payload.byteLength > MAX_CHUNK_BYTES) {
    throw new RangeError(`chunk of ${String(payload.byteLength)} bytes exceeds the cap`);
  }
  const writer = new ByteWriter(CHUNK_HEADER_BYTES + payload.byteLength + 4);
  writer.u8(kind);
  writer.u8(flags);
  writer.u16(0);
  writer.u32(payload.byteLength);
  writer.bytes(payload);
  writer.u32(crc32(payload));
  return writer.toBytes().slice();
}

/**
 * Reads one chunk at the reader's cursor.
 *
 * @param reader - Positioned at a chunk header.
 * @returns The chunk.
 * @throws FileParseError when the frame is truncated, the length is absurd, or
 *   the checksum fails.
 */
export function readChunk(reader: ByteReader): Chunk {
  const kind = reader.u8();
  const flags = reader.u8();
  reader.u16();
  const payloadBytes = reader.u32();
  if (payloadBytes > MAX_CHUNK_BYTES) {
    throw new FileParseError('FILE_BAD_FIELD', `chunk length ${String(payloadBytes)} is absurd`);
  }
  const payload = reader.bytes(payloadBytes);
  const storedCrc = reader.u32();
  if (storedCrc !== crc32(payload)) {
    throw new FileParseError('FILE_CORRUPT_INDEX', `chunk ${String(kind)} checksum mismatch`);
  }
  return { kind, flags, payload };
}

/**
 * Reads chunks until the reader is exhausted.
 *
 * A chunk of an unknown kind is retained rather than rejected, so a minor
 * version's additions do not prevent an older reader from opening the document
 * (plan §9.7 "accept minor versions with unknown chunks ignored").
 *
 * @param reader - Positioned at the first chunk.
 * @returns Every chunk, in file order.
 * @throws FileParseError on a truncated or corrupt known chunk.
 */
export function readAllChunks(reader: ByteReader): Chunk[] {
  const chunks: Chunk[] = [];
  while (reader.remaining() > 0) {
    chunks.push(readChunk(reader));
  }
  return chunks;
}
