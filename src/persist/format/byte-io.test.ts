import { describe, expect, it } from 'vite-plus/test';
import { ByteReader } from './byte-reader.ts';
import { ByteWriter } from './byte-writer.ts';
import { FileParseError } from './errors.ts';

describe('ByteWriter and ByteReader', () => {
  it('round-trips every scalar width', () => {
    const writer = new ByteWriter(8);
    writer.u8(0xab);
    writer.u16(0xbeef);
    writer.u32(0xdeadbeef);
    writer.i32(-123456);
    writer.f32(1.5);
    writer.f64(-98765.4321);
    writer.u64(Number.MAX_SAFE_INTEGER);

    const reader = new ByteReader(writer.toBytes());
    expect(reader.u8()).toBe(0xab);
    expect(reader.u16()).toBe(0xbeef);
    expect(reader.u32()).toBe(0xdeadbeef);
    expect(reader.i32()).toBe(-123456);
    expect(reader.f32()).toBe(1.5);
    expect(reader.f64()).toBe(-98765.4321);
    expect(reader.u64()).toBe(Number.MAX_SAFE_INTEGER);
    expect(reader.remaining()).toBe(0);
  });

  it('grows past its initial capacity without losing earlier bytes', () => {
    const writer = new ByteWriter(2);
    for (let index = 0; index < 1000; index += 1) {
      writer.u32(index);
    }
    const reader = new ByteReader(writer.toBytes());
    for (let index = 0; index < 1000; index += 1) {
      expect(reader.u32()).toBe(index);
    }
  });

  it('round-trips UTF-8 text including non-ASCII', () => {
    const writer = new ByteWriter();
    writer.utf8('Ocean — 海 🌊');
    const reader = new ByteReader(writer.toBytes());
    expect(reader.utf8(writer.length)).toBe('Ocean — 海 🌊');
  });

  it('round-trips float32 arrays', () => {
    const writer = new ByteWriter();
    writer.f32Array(new Float32Array([0, 1.5, -2.25]));
    const reader = new ByteReader(writer.toBytes());
    expect(Array.from(reader.f32Array(3))).toEqual([0, Math.fround(1.5), Math.fround(-2.25)]);
  });

  it('patches a value at an earlier offset', () => {
    const writer = new ByteWriter();
    writer.u32(0);
    writer.u8(9);
    writer.patchU32(0, 0x01020304);
    const reader = new ByteReader(writer.toBytes());
    expect(reader.u32()).toBe(0x01020304);
    expect(reader.u8()).toBe(9);
  });

  it('rejects a negative or fractional u64 instead of truncating silently', () => {
    const writer = new ByteWriter();
    expect(() => writer.u64(-1)).toThrow(/u64/);
    expect(() => writer.u64(1.5)).toThrow(/u64/);
  });

  it('refuses to read past the end with a typed error', () => {
    const reader = new ByteReader(new Uint8Array([1, 2]));
    reader.u16();
    expect(() => reader.u32()).toThrow(FileParseError);
    expect(() => reader.u32()).toThrow(/FILE_TRUNCATED/);
  });

  it('refuses to allocate an array larger than the remaining bytes', () => {
    const reader = new ByteReader(new Uint8Array(16));
    expect(() => reader.f32Array(1_000_000)).toThrow(/FILE_BAD_FIELD/);
  });

  it('validates a byte count before returning a slice', () => {
    const reader = new ByteReader(new Uint8Array(4));
    expect(() => reader.bytes(5)).toThrow(/FILE_TRUNCATED/);
  });

  it('rejects seeking outside the buffer', () => {
    const reader = new ByteReader(new Uint8Array(4));
    expect(() => reader.seek(5)).toThrow(/FILE_BAD_FIELD/);
    expect(() => reader.seek(-1)).toThrow(/FILE_BAD_FIELD/);
  });
});
