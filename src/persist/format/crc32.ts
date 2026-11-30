/**
 * CRC-32 (ISO-HDLC, the zlib/PNG polynomial) for container integrity.
 *
 * Every chunk, journal record, and footer carries a checksum (plan §9.2). The
 * point is not to resist an adversary — it is to detect the corruption a torn
 * write or a truncated file actually produces, so a bad chunk is skipped and
 * reported instead of being decoded into plausible-looking rubbish.
 *
 * Bitwise, table-free by design: a 256-entry table is ~1 KB of bundle that runs
 * once per write. The loop below is the standard reflected implementation and
 * about 20 MB/s in JavaScript, which is far beyond the journal's write rate.
 */

/**
 * Computes a CRC-32 over a byte range.
 *
 * Pass the previous return value as `seed` to continue a checksum across
 * segments — that is how a framed record's checksum can cover a payload split
 * between a writer and a header without copying.
 *
 * @param bytes - The input bytes.
 * @param seed - A previous CRC to continue from; defaults to 0.
 * @returns The unsigned 32-bit checksum.
 */
export function crc32(bytes: Uint8Array, seed = 0): number {
  let crc = (seed ^ -1) >>> 0;
  for (let index = 0; index < bytes.length; index += 1) {
    crc ^= bytes[index] ?? 0;
    // Eight rounds of the reflected polynomial 0xEDB88320.
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ -1) >>> 0;
}
