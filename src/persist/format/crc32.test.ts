import { describe, expect, it } from 'vite-plus/test';
import { crc32 } from './crc32.ts';

function bytesOf(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe('crc32', () => {
  it('returns zero for no input', () => {
    expect(crc32(new Uint8Array(0))).toBe(0);
  });

  it('matches the standard check vector for "123456789"', () => {
    // The CRC-32/ISO-HDLC check value, the same one zlib and PNG use.
    expect(crc32(bytesOf('123456789'))).toBe(0xcbf43926);
  });

  it('matches the zlib value for "The quick brown fox jumps over the lazy dog"', () => {
    expect(crc32(bytesOf('The quick brown fox jumps over the lazy dog'))).toBe(0x414fa339);
  });

  it('changes when a single bit flips', () => {
    const original = bytesOf('sarafinity');
    const flipped = original.slice();
    flipped[0] = (flipped[0] ?? 0) ^ 0x01;
    expect(crc32(flipped)).not.toBe(crc32(original));
  });

  it('continues a checksum from a previous segment', () => {
    const whole = crc32(bytesOf('abcdef'));
    const split = crc32(bytesOf('def'), crc32(bytesOf('abc')));
    expect(split).toBe(whole);
  });
});
