/**
 * The footer block: the file's address book (plan §9.2, M4-2).
 *
 * ```
 * offset size field
 * 0      4    magic "SRNF" (0x464E5253 LE)
 * 4      2    version u16
 * 6      2    flags u16 (0)
 * 8      8    indexOffset u64 — start of the object block
 * 16     8    indexBytes u64 — length of the object block
 * 24     8    journalStart u64 — first byte after the object block
 * 32     8    journalEnd u64 — end of the journal region (start of cache/footer)
 * 40     8    journalLsn u64 — highest LSN written
 * 48     8    checkpointLsn u64 — LSN the object block reflects
 * 56     4    footerBytes u32 — 64
 * 60     4    footerCRC32 over bytes [0, 60)
 * ```
 *
 * Fine print: `indexOffset`/`indexBytes` let the open path read only the index
 * (plan §9.3 step 3) instead of inflating the whole body. `journalLsn` and
 * `checkpointLsn` are the replay bounds. All four are validated against the
 * file length before use.
 */

import { ByteReader } from './byte-reader.ts';
import { ByteWriter } from './byte-writer.ts';
import { crc32 } from './crc32.ts';
import { FOOTER_BYTES, FOOTER_MAGIC, FORMAT_VERSION, MIN_READABLE_VERSION } from './constants.ts';
import { FileParseError } from './errors.ts';

/** The footer's values. */
export interface ContainerFooter {
  /** The format version the footer was written for. */
  readonly version: number;
  readonly indexOffset: number;
  readonly indexBytes: number;
  readonly journalStart: number;
  readonly journalEnd: number;
  readonly journalLsn: number;
  readonly checkpointLsn: number;
}

/**
 * Builds a complete footer block.
 *
 * @param footer - The values to store.
 * @param fileLength - The total file length, so every range can be validated
 *   before it is written rather than after a reader trusts it.
 * @returns Exactly {@link FOOTER_BYTES} bytes.
 * @throws RangeError when a range is inverted or outside the file.
 */
export function buildFooter(footer: ContainerFooter, fileLength: number): Uint8Array {
  validateRanges(footer, fileLength);
  const writer = new ByteWriter(FOOTER_BYTES);
  writer.u32(FOOTER_MAGIC);
  writer.u16(FORMAT_VERSION);
  writer.u16(0);
  writer.u64(footer.indexOffset);
  writer.u64(footer.indexBytes);
  writer.u64(footer.journalStart);
  writer.u64(footer.journalEnd);
  writer.u64(footer.journalLsn);
  writer.u64(footer.checkpointLsn);
  writer.u32(FOOTER_BYTES);
  writer.u32(crc32(writer.toBytes()));
  return writer.toBytes().slice();
}

/**
 * Reads a footer block at an offset.
 *
 * @param bytes - The whole file, or a window that contains the footer.
 * @param offset - The footer's offset within `bytes`.
 * @returns The footer, with every range validated against `fileLength`.
 * @param fileLength - The whole file's length, for range validation.
 * @throws FileParseError when the magic, version, checksum, or a range is bad.
 */
export function readFooter(bytes: Uint8Array, offset: number, fileLength: number): ContainerFooter {
  if (!Number.isInteger(offset) || offset < 0 || offset + FOOTER_BYTES > bytes.byteLength) {
    throw new FileParseError('FILE_CORRUPT_FOOTER', `footer offset ${String(offset)} outside file`);
  }
  const reader = new ByteReader(bytes, offset);
  const magic = reader.u32();
  if (magic !== FOOTER_MAGIC) {
    throw new FileParseError('FILE_CORRUPT_FOOTER', 'footer magic missing');
  }
  const version = reader.u16();
  // A footer from a newer writer is unreadable; an older one is readable while a
  // migration exists (v1 → v2, ADR 0012). The header's version is the one the
  // object decoder uses, and the two must agree — `parseContainer` compares them.
  if (version > FORMAT_VERSION || version < MIN_READABLE_VERSION) {
    throw new FileParseError('FILE_CORRUPT_FOOTER', `footer version ${String(version)}`);
  }
  reader.u16();
  const footer: ContainerFooter = {
    version,
    indexOffset: reader.u64(),
    indexBytes: reader.u64(),
    journalStart: reader.u64(),
    journalEnd: reader.u64(),
    journalLsn: reader.u64(),
    checkpointLsn: reader.u64(),
  };
  const footerBytes = reader.u32();
  if (footerBytes !== FOOTER_BYTES) {
    throw new FileParseError('FILE_CORRUPT_FOOTER', `footerBytes ${String(footerBytes)}`);
  }
  const storedCrc = reader.u32();
  if (storedCrc !== crc32(bytes.subarray(offset, offset + FOOTER_BYTES - 4))) {
    throw new FileParseError('FILE_CORRUPT_FOOTER', 'footer checksum mismatch');
  }
  validateRanges(footer, fileLength);
  return footer;
}

/**
 * Finds the newest valid footer by scanning backward from EOF.
 *
 * This is the strategy-F recovery path (plan §9.2): after a crash the header's
 * pointer may be stale or torn, but a complete footer written before it is still
 * on disk. The scan is bounded so a corrupt file cannot turn the open into a
 * full-file walk.
 *
 * @param bytes - The file, or its last {@link FOOTER_SCAN_BYTES}.
 * @param scanBytes - How many trailing bytes to inspect.
 * @param fileLength - The whole file's length.
 * @returns The offset of the newest valid footer.
 * @throws FileParseError when no valid footer is found in the window.
 */
export function findLatestFooter(bytes: Uint8Array, scanBytes: number, fileLength: number): number {
  const window = Math.min(scanBytes, bytes.byteLength);
  const end = bytes.byteLength;
  // 4-byte aligned scan: every footer this build writes is aligned, and stepping
  // four bytes at a time keeps a 64 KB scan to 16k comparisons.
  for (let offset = end - FOOTER_BYTES; offset >= end - window; offset -= 4) {
    if (offset < 0) {
      break;
    }
    if (!hasFooterMagic(bytes, offset)) {
      continue;
    }
    try {
      readFooter(bytes, offset, fileLength);
      return offset;
    } catch (error) {
      if (error instanceof FileParseError) {
        // Not a footer, or a torn one; keep scanning.
        continue;
      }
      throw error;
    }
  }
  throw new FileParseError('FILE_CORRUPT_FOOTER', 'no valid footer found');
}

/** True when the four bytes at `offset` are the footer magic. */
function hasFooterMagic(bytes: Uint8Array, offset: number): boolean {
  if (offset + 4 > bytes.byteLength) {
    return false;
  }
  const a = bytes[offset] ?? 0;
  const b = bytes[offset + 1] ?? 0;
  const c = bytes[offset + 2] ?? 0;
  const d = bytes[offset + 3] ?? 0;
  return a === 0x53 && b === 0x52 && c === 0x4e && d === 0x46;
}

/** Validates every footer range against the file. */
function validateRanges(footer: ContainerFooter, fileLength: number): void {
  const fields = [
    ['indexOffset', footer.indexOffset],
    ['indexBytes', footer.indexBytes],
    ['journalStart', footer.journalStart],
    ['journalEnd', footer.journalEnd],
  ] as const;
  for (const [name, value] of fields) {
    if (!Number.isSafeInteger(value) || value < 0 || value > fileLength) {
      throw new FileParseError('FILE_CORRUPT_FOOTER', `${name} outside file: ${String(value)}`);
    }
  }
  if (footer.indexOffset + footer.indexBytes > fileLength) {
    throw new FileParseError('FILE_CORRUPT_FOOTER', 'index range runs past EOF');
  }
  if (footer.journalStart > footer.journalEnd || footer.journalEnd > fileLength) {
    throw new FileParseError('FILE_CORRUPT_FOOTER', 'journal range is inverted');
  }
  // `journalLsn` is the highest record *this checkpoint wrote*; a checkpoint at
  // a higher LSN legitimately has an empty journal region, so it may exceed
  // `journalLsn`. Only a negative journal LSN or a checkpoint behind the records
  // it claims to have absorbed would be corrupt, and neither is expressible in a
  // valid file — so there is no ordering check here.
}
