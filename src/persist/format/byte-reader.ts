/**
 * The bounds-checked little-endian reader (plan §9.2, M4-2).
 *
 * Every read is checked against the buffer. A truncated or hostile file must
 * fail with a typed {@link FileParseError}, never a `RangeError` escaping from a
 * `DataView`, because the former is a value the open path can recover from and
 * report, and the latter is an unhandled exception on the user's screen.
 *
 * Allocation follows the same rule: an array length is validated against the
 * bytes actually remaining *before* anything is allocated. A corrupt length
 * field that says "two billion floats" must cost one comparison, not 8 GB of
 * heap and a tab crash.
 */

import { FileParseError } from './errors.ts';

/** A cursor over a byte range that never reads past its end. */
export class ByteReader {
  private readonly buffer: Uint8Array;
  private readonly view: DataView;
  private cursor: number;

  /**
   * @param bytes - The buffer to read.
   * @param startOffset - First byte to read; defaults to 0.
   */
  constructor(bytes: Uint8Array, startOffset = 0) {
    if (!Number.isInteger(startOffset) || startOffset < 0 || startOffset > bytes.byteLength) {
      throw new RangeError(`start offset outside buffer: ${String(startOffset)}`);
    }
    this.buffer = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.cursor = startOffset;
  }

  /** Bytes left to read. */
  remaining(): number {
    return this.buffer.byteLength - this.cursor;
  }

  /** Current absolute offset. */
  offset(): number {
    return this.cursor;
  }

  /**
   * Moves the cursor to an absolute offset.
   *
   * @throws FileParseError when the offset is outside the buffer.
   */
  seek(offset: number): void {
    if (!Number.isInteger(offset) || offset < 0 || offset > this.buffer.byteLength) {
      throw new FileParseError('FILE_BAD_FIELD', `seek outside buffer: ${String(offset)}`);
    }
    this.cursor = offset;
  }

  /** Reads one unsigned byte. */
  u8(): number {
    this.require(1);
    const value = this.view.getUint8(this.cursor);
    this.cursor += 1;
    return value;
  }

  /** Reads a little-endian unsigned 16-bit integer. */
  u16(): number {
    this.require(2);
    const value = this.view.getUint16(this.cursor, true);
    this.cursor += 2;
    return value;
  }

  /** Reads a little-endian unsigned 32-bit integer. */
  u32(): number {
    this.require(4);
    const value = this.view.getUint32(this.cursor, true);
    this.cursor += 4;
    return value;
  }

  /** Reads a little-endian signed 32-bit integer. */
  i32(): number {
    this.require(4);
    const value = this.view.getInt32(this.cursor, true);
    this.cursor += 4;
    return value;
  }

  /**
   * Reads a little-endian unsigned 64-bit integer.
   *
   * @throws FileParseError when the value exceeds `Number.MAX_SAFE_INTEGER`.
   */
  u64(): number {
    this.require(8);
    const low = this.view.getUint32(this.cursor, true);
    const high = this.view.getUint32(this.cursor + 4, true);
    this.cursor += 8;
    if (high > 0x1fffff) {
      throw new FileParseError('FILE_BAD_FIELD', 'u64 exceeds the safe integer range');
    }
    return high * 2 ** 32 + low;
  }

  /** Reads a little-endian 32-bit float. */
  f32(): number {
    this.require(4);
    const value = this.view.getFloat32(this.cursor, true);
    this.cursor += 4;
    return value;
  }

  /** Reads a little-endian 64-bit float. */
  f64(): number {
    this.require(8);
    const value = this.view.getFloat64(this.cursor, true);
    this.cursor += 8;
    return value;
  }

  /**
   * Reads `count` raw bytes as a copy.
   *
   * @throws FileParseError when the count exceeds the bytes remaining.
   */
  bytes(count: number): Uint8Array {
    this.require(count);
    const slice = this.buffer.slice(this.cursor, this.cursor + count);
    this.cursor += count;
    return slice;
  }

  /**
   * Reads `count` float32 values into a new array.
   *
   * The byte count is validated before allocation, which is the defence against
   * a hostile length field (plan §14, "cap counts before allocating").
   *
   * @throws FileParseError when the array would exceed the bytes remaining.
   */
  f32Array(count: number): Float32Array {
    const byteCount = count * 4;
    if (!Number.isInteger(count) || count < 0 || byteCount > this.remaining()) {
      throw new FileParseError(
        'FILE_BAD_FIELD',
        `float32 array of ${String(count)} would exceed the remaining bytes`,
      );
    }
    const out = new Float32Array(count);
    for (let index = 0; index < count; index += 1) {
      out[index] = this.view.getFloat32(this.cursor + index * 4, true);
    }
    this.cursor += byteCount;
    return out;
  }

  /**
   * Reads UTF-8 text of a known byte length.
   *
   * @throws FileParseError when the length exceeds the bytes remaining.
   */
  utf8(byteLength: number): string {
    return new TextDecoder().decode(this.bytes(byteLength));
  }

  /** Throws a typed truncation error unless `count` bytes remain. */
  private require(count: number): void {
    if (!Number.isInteger(count) || count < 0) {
      throw new FileParseError('FILE_BAD_FIELD', `invalid read length: ${String(count)}`);
    }
    if (count > this.remaining()) {
      throw new FileParseError(
        'FILE_TRUNCATED',
        `wanted ${String(count)} bytes, ${String(this.remaining())} remain at ${String(this.cursor)}`,
      );
    }
  }
}
