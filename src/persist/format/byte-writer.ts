/**
 * A little-endian byte writer for the container codec (plan §9.2, M4-2).
 *
 * Little-endian throughout, fixed width per field, no alignment padding: the
 * format is read by our own parser on every platform, and every browser this
 * targets is little-endian, so there is no reason to add a byte-swap step or to
 * spend bytes on alignment.
 *
 * `u64` is stored as two 32-bit halves and refuses values outside the safe
 * integer range rather than silently losing precision. Offsets up to 4 GiB are
 * the realistic ceiling — the plan caps documents far below that — but the
 * refusal is what keeps a bug from producing a file that reads back as a
 * different offset.
 *
 * Growth doubles the buffer, which means the writer may hold up to 2× the final
 * size at its peak. That is fine for a metadata block; large geometry goes
 * through typed-array views and is written straight to the sink.
 */

/** A growable little-endian writer. */
export class ByteWriter {
  private buffer: ArrayBuffer;
  private view: DataView;
  private cursor = 0;

  /**
   * @param initialBytes - Initial capacity; grows as needed.
   */
  constructor(initialBytes = 256) {
    this.buffer = new ArrayBuffer(Math.max(16, initialBytes));
    this.view = new DataView(this.buffer);
  }

  /** Bytes written so far. */
  get length(): number {
    return this.cursor;
  }

  /** Appends one unsigned byte. */
  u8(value: number): void {
    this.ensure(1);
    this.view.setUint8(this.cursor, value & 0xff);
    this.cursor += 1;
  }

  /** Appends a little-endian unsigned 16-bit integer. */
  u16(value: number): void {
    this.ensure(2);
    this.view.setUint16(this.cursor, value & 0xffff, true);
    this.cursor += 2;
  }

  /** Appends a little-endian unsigned 32-bit integer. */
  u32(value: number): void {
    this.ensure(4);
    this.view.setUint32(this.cursor, value >>> 0, true);
    this.cursor += 4;
  }

  /** Appends a little-endian signed 32-bit integer. */
  i32(value: number): void {
    this.ensure(4);
    this.view.setInt32(this.cursor, value | 0, true);
    this.cursor += 4;
  }

  /**
   * Appends a little-endian unsigned 64-bit integer.
   *
   * @throws RangeError when the value is not a safe non-negative integer.
   */
  u64(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`u64 must be a non-negative safe integer, got ${String(value)}`);
    }
    this.ensure(8);
    const high = Math.floor(value / 2 ** 32);
    const low = value - high * 2 ** 32;
    this.view.setUint32(this.cursor, low, true);
    this.view.setUint32(this.cursor + 4, high, true);
    this.cursor += 8;
  }

  /** Appends a little-endian 32-bit float. */
  f32(value: number): void {
    this.ensure(4);
    this.view.setFloat32(this.cursor, value, true);
    this.cursor += 4;
  }

  /** Appends a little-endian 64-bit float. */
  f64(value: number): void {
    this.ensure(8);
    this.view.setFloat64(this.cursor, value, true);
    this.cursor += 8;
  }

  /** Appends raw bytes. */
  bytes(source: Uint8Array): void {
    this.ensure(source.byteLength);
    new Uint8Array(this.buffer, this.cursor, source.byteLength).set(source);
    this.cursor += source.byteLength;
  }

  /**
   * Appends a float32 typed array's raw bytes.
   *
   * A view, not a copy loop: geometry is the bulk of the file, and per-element
   * writes would dominate a save.
   */
  f32Array(values: Float32Array): void {
    this.ensure(values.byteLength);
    new Uint8Array(this.buffer, this.cursor, values.byteLength).set(
      new Uint8Array(values.buffer, values.byteOffset, values.byteLength),
    );
    this.cursor += values.byteLength;
  }

  /** Appends UTF-8 text. */
  utf8(text: string): void {
    this.bytes(new TextEncoder().encode(text));
  }

  /**
   * Overwrites a previously written 32-bit value.
   *
   * Used for length prefixes and `footerOffset` pointers: the builder writes a
   * placeholder, then patches it once the value is known.
   *
   * @param offset - Byte offset of the value.
   * @param value - The value to store.
   * @throws RangeError when the offset is outside the written range.
   */
  patchU32(offset: number, value: number): void {
    if (offset < 0 || offset + 4 > this.cursor) {
      throw new RangeError(`patchU32 outside written bytes: ${String(offset)}`);
    }
    this.view.setUint32(offset, value >>> 0, true);
  }

  /**
   * Overwrites a previously written 64-bit value.
   *
   * @param offset - Byte offset of the value.
   * @param value - The value to store.
   * @throws RangeError when the offset is outside the written range.
   */
  patchU64(offset: number, value: number): void {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`u64 must be a non-negative safe integer, got ${String(value)}`);
    }
    if (offset < 0 || offset + 8 > this.cursor) {
      throw new RangeError(`patchU64 outside written bytes: ${String(offset)}`);
    }
    const high = Math.floor(value / 2 ** 32);
    this.view.setUint32(offset, value - high * 2 ** 32, true);
    this.view.setUint32(offset + 4, high, true);
  }

  /**
   * Returns the written bytes as a view, not a copy.
   *
   * Callers that keep the result beyond the writer's life must copy it; the
   * document builder does exactly that when it finalises a container.
   */
  toBytes(): Uint8Array {
    return new Uint8Array(this.buffer, 0, this.cursor);
  }

  /** Ensures `extra` bytes of headroom, doubling capacity. */
  private ensure(extra: number): void {
    if (this.cursor + extra <= this.buffer.byteLength) {
      return;
    }
    let capacity = this.buffer.byteLength;
    while (capacity < this.cursor + extra) {
      capacity *= 2;
    }
    const next = new ArrayBuffer(capacity);
    new Uint8Array(next, 0, this.cursor).set(new Uint8Array(this.buffer, 0, this.cursor));
    this.buffer = next;
    this.view = new DataView(next);
  }
}
