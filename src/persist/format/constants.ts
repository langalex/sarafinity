/**
 * Format-wide constants (plan §9.2, M4-1/M4-2).
 *
 * These are the numbers the codec, the parser, and `docs/FORMAT.md` all quote.
 * They live here so a doc and a decoder cannot drift apart silently.
 */

/** Container magic at offset 0: ASCII "SRFN". */
export const MAGIC = 'SRFN';

/** Footer block magic: ASCII "SRNF" (the header magic reversed). */
export const FOOTER_MAGIC = 0x464e5253;

/** The only format version this build writes and reads. */
export const FORMAT_VERSION = 1;

/** Default storage bucket edge: 4096 world units, eight lod-0 tiles across. */
export const DEFAULT_CHUNK_SPAN_WORLD = 4096;

/** Fixed header size in bytes (plan §9.2: 64). */
export const HEADER_BYTES = 64;

/** Fixed footer-block size in bytes. */
export const FOOTER_BYTES = 64;

/** Chunk kinds. A byte tag, so an unknown kind is a parse error, not a typo. */
export const CHUNK_META = 1;
export const CHUNK_OBJECTS = 2;
export const CHUNK_SUMMARY = 3;
/**
 * A bucket summary row is a fixed stride: two i32 cell indices (8) + a float32
 * rect (16) + an object count (4) + two u64 ranges (16) = 44 bytes. The open
 * path seeks by this stride; a change to any field must change it here.
 */
export const SUMMARY_ROW_BYTES = 44;

/** Largest metadata payload this build will decode. */
export const MAX_META_BYTES = 4 * 1024 * 1024;

/** Largest single object chunk this build will decode. */
export const MAX_CHUNK_BYTES = 64 * 1024 * 1024;

/** Bytes scanned backward from EOF to recover a footer after a torn header. */
export const FOOTER_SCAN_BYTES = 64 * 1024;
