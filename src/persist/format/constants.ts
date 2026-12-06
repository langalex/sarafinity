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

/**
 * The format version this build writes.
 *
 * v2 (ADR 0012) added the per-stroke geometry origin: a stroke's `xs`/`ys` are
 * offsets from an f64 `origin`, where v1 stored absolute world coordinates.
 * v3 (ADR 0018) added preset tag `3` for the calligraphic `nib` pen. A nib style
 * needs no new field — its outline is stored as geometry and the style row already
 * carries the preset id — but an older reader would reject tag `3` as
 * `FILE_BAD_FIELD`, so the label changes and the reader refuses a *newer* file by
 * version rather than failing part-way through the manifest.
 *
 * v1 and v2 files still open: v1 is read with an implicit origin of `(0, 0)`,
 * which reproduces its absolute coordinates exactly. All older versions are
 * rewritten as the current version on the next checkpoint. See
 * {@link MIN_READABLE_VERSION}.
 */
export const FORMAT_VERSION = 3;

/**
 * The oldest version this build can read.
 *
 * v1 has a complete, tested migration (origin `(0, 0)`), so it must stay
 * readable: refusing it would strand every document written before ADR 0012. v2
 * shares v1's record layout and differs only in the origin it writes.
 */
export const MIN_READABLE_VERSION = 1;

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
