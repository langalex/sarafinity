/**
 * The 64-byte container header (plan §9.2, M4-2).
 *
 * ```
 * offset size field
 * 0      4    magic "SRFN"
 * 4      2    version u16
 * 6      2    flags u16 (0; reserved)
 * 8      4    chunkSpanWorld u32 — the storage bucket grid in world units
 * 12     8    footerOffset u64 — offset of the newest valid footer, or 0
 * 20     4    headerBytes u32 — 64, so a future header can grow
 * 24     36   reserved zeros
 * 60     4    headerCRC32 over bytes [0, 60)
 * ```
 *
 * The checksum covers the version, flags, and the footer pointer, so a torn
 * write of the pointer is detected rather than followed into garbage. The
 * parser treats a bad header checksum as "scan for the last valid footer",
 * which is the plan's strategy F recovery.
 */

import { ByteReader } from './byte-reader.ts';
import { ByteWriter } from './byte-writer.ts';
import { crc32 } from './crc32.ts';
import {
  DEFAULT_CHUNK_SPAN_WORLD,
  FORMAT_VERSION,
  HEADER_BYTES,
  MAGIC,
  MIN_READABLE_VERSION,
} from './constants.ts';
import { FileParseError } from './errors.ts';

/** The values the header carries. */
export interface ContainerHeader {
  readonly version: number;
  readonly flags: number;
  /** Storage bucket grid edge in world units (plan §9.3 bucket summaries). */
  readonly chunkSpanWorld: number;
  /** Offset of the newest footer, or 0 when the file has none yet. */
  readonly footerOffset: number;
}

export { DEFAULT_CHUNK_SPAN_WORLD };

/**
 * Builds a complete 64-byte header.
 *
 * @param header - The values to store; `footerOffset` may be 0.
 * @returns Exactly {@link HEADER_BYTES} bytes.
 * @throws RangeError when a value does not fit its field.
 */
export function buildHeader(header: ContainerHeader): Uint8Array {
  if (header.version !== FORMAT_VERSION) {
    throw new RangeError(`unsupported format version ${String(header.version)}`);
  }
  if (
    !Number.isInteger(header.chunkSpanWorld) ||
    header.chunkSpanWorld <= 0 ||
    header.chunkSpanWorld > 0xffffffff
  ) {
    throw new RangeError(`chunkSpanWorld out of range: ${String(header.chunkSpanWorld)}`);
  }
  const writer = new ByteWriter(HEADER_BYTES);
  writer.utf8(MAGIC);
  writer.u16(header.version);
  writer.u16(header.flags);
  writer.u32(header.chunkSpanWorld);
  writer.u64(header.footerOffset);
  writer.u32(HEADER_BYTES);
  while (writer.length < HEADER_BYTES - 4) {
    writer.u8(0);
  }
  writer.u32(crc32(writer.toBytes()));
  return writer.toBytes().slice();
}

/**
 * Reads and validates a header.
 *
 * @param bytes - At least {@link HEADER_BYTES} bytes from offset 0.
 * @returns The validated header.
 * @throws FileParseError with `FILE_TRUNCATED`, `FILE_BAD_MAGIC`,
 *   `FILE_CORRUPT_HEADER`, `FILE_BAD_VERSION`, or `UNSUPPORTED_VERSION`.
 */
export function readHeader(bytes: Uint8Array): ContainerHeader {
  const reader = new ByteReader(bytes);
  if (bytes.byteLength < HEADER_BYTES) {
    throw new FileParseError('FILE_TRUNCATED', `header needs ${String(HEADER_BYTES)} bytes`);
  }
  const magic = reader.utf8(4);
  if (magic !== MAGIC) {
    throw new FileParseError('FILE_BAD_MAGIC', `expected ${MAGIC}, got ${JSON.stringify(magic)}`);
  }
  const version = reader.u16();
  if (version > FORMAT_VERSION) {
    throw new FileParseError('UNSUPPORTED_VERSION', `version ${String(version)}`);
  }
  // Older versions are readable while a migration exists (v1 → v2, ADR 0012).
  if (version < MIN_READABLE_VERSION) {
    throw new FileParseError('FILE_BAD_VERSION', `version ${String(version)}`);
  }
  const flags = reader.u16();
  const chunkSpanWorld = reader.u32();
  const footerOffset = reader.u64();
  const headerBytes = reader.u32();
  if (headerBytes !== HEADER_BYTES) {
    throw new FileParseError('FILE_CORRUPT_HEADER', `headerBytes ${String(headerBytes)}`);
  }
  const storedCrc = new ByteReader(bytes, HEADER_BYTES - 4).u32();
  if (storedCrc !== crc32(bytes.subarray(0, HEADER_BYTES - 4))) {
    throw new FileParseError('FILE_CORRUPT_HEADER', 'header checksum mismatch');
  }
  return { version, flags, chunkSpanWorld, footerOffset };
}

/**
 * Re-encodes a header with a new footer pointer.
 *
 * Used by a journal flush: records and the new footer are appended first, then
 * the pointer is patched, so a crash before the patch leaves the previous
 * footer — and the previous contents — intact.
 *
 * @param header - The header to update.
 * @param footerOffset - The new footer's offset.
 * @returns The re-encoded header bytes.
 */
export function withFooterOffset(header: ContainerHeader, footerOffset: number): Uint8Array {
  return buildHeader({ ...header, footerOffset });
}
