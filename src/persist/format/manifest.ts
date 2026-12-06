/**
 * The manifest chunk: what the document is, before any object is read
 * (plan §9.2, M4-3).
 *
 * The manifest is the piece the open path reads first (after the header and
 * footer): document id, style table, object count, and the storage bucket grid.
 * Keeping the style table here rather than with the objects is what lets the
 * renderer resolve paint settings for the first hydrated bucket without waiting
 * for the whole index.
 *
 * It is intentionally **not** JSON. The plan allows CBOR or JSON, but a fixed
 * binary layout has no parser to fuzz for ambiguity, no duplicate-key rule, and
 * no number-formatting question — and the style table is a small, known shape.
 * The fuzz suite still runs on it; there is just less surface.
 *
 * Strings are length-prefixed UTF-8 with a cap. Every count is validated
 * against the remaining bytes before an array is allocated (AGENTS.md §14).
 */

import { type BlendMode, type StyleSpec } from '../../scene/index.ts';
import { ByteReader } from './byte-reader.ts';
import { ByteWriter } from './byte-writer.ts';
import { FileParseError } from './errors.ts';

/** Longest document id this format accepts. */
const MAX_DOCUMENT_ID_BYTES = 256;
/** Plan §6.6: a document may hold at most 1M objects. */
const MAX_OBJECT_COUNT = 1_000_000;
/** A style table larger than this is corrupt, not a document. */
const MAX_STYLES = 65_536;
/** Longest style colour string; hex is 7 bytes, the cap is generous but bounded. */
const MAX_COLOR_BYTES = 16;

/** Everything the manifest chunk carries. */
export interface Manifest {
  readonly documentId: string;
  /** Storage bucket grid edge in world units, mirrored from the header. */
  readonly chunkSpanWorld: number;
  readonly objectCount: number;
  readonly styles: readonly StyleSpec[];
}

/**
 * Encodes the manifest.
 *
 * @param manifest - The values to store.
 * @returns The chunk payload, without a chunk header.
 * @throws RangeError when a count or string is outside its cap.
 */
export function encodeManifest(manifest: Manifest): Uint8Array {
  if (manifest.documentId.length === 0) {
    throw new RangeError('manifest: document id must not be empty');
  }
  const documentId = new TextEncoder().encode(manifest.documentId);
  if (documentId.byteLength > MAX_DOCUMENT_ID_BYTES) {
    throw new RangeError('manifest: document id is too long');
  }
  if (manifest.styles.length > MAX_STYLES) {
    throw new RangeError(`manifest: ${String(manifest.styles.length)} styles exceeds the cap`);
  }
  if (
    !Number.isInteger(manifest.objectCount) ||
    manifest.objectCount < 0 ||
    manifest.objectCount > MAX_OBJECT_COUNT
  ) {
    throw new RangeError(`manifest: object count out of range: ${String(manifest.objectCount)}`);
  }
  const writer = new ByteWriter(256);
  writer.u16(documentId.byteLength);
  writer.bytes(documentId);
  writer.u32(manifest.chunkSpanWorld);
  writer.u32(manifest.objectCount);
  writer.u32(manifest.styles.length);
  for (const style of manifest.styles) {
    writeStyle(writer, style);
  }
  return writer.toBytes().slice();
}

/**
 * Decodes the manifest.
 *
 * @param bytes - The chunk payload.
 * @returns The manifest.
 * @throws FileParseError when a field is truncated, out of range, or a style is
 *   invalid.
 */
export function decodeManifest(bytes: Uint8Array): Manifest {
  const reader = new ByteReader(bytes);
  const documentIdLength = reader.u16();
  if (documentIdLength > MAX_DOCUMENT_ID_BYTES) {
    throw new FileParseError('FILE_BAD_FIELD', 'manifest document id is too long');
  }
  const documentId = reader.utf8(documentIdLength);
  if (documentId.length === 0) {
    throw new FileParseError('FILE_BAD_FIELD', 'manifest document id is empty');
  }
  const chunkSpanWorld = reader.u32();
  const objectCount = reader.u32();
  if (objectCount > MAX_OBJECT_COUNT) {
    throw new FileParseError('FILE_BAD_FIELD', `manifest object count ${String(objectCount)}`);
  }
  const styleCount = reader.u32();
  if (styleCount > MAX_STYLES) {
    throw new FileParseError('FILE_BAD_FIELD', `manifest style count ${String(styleCount)}`);
  }
  const styles: StyleSpec[] = [];
  for (let index = 0; index < styleCount; index += 1) {
    styles.push(readStyle(reader));
  }
  return { documentId, chunkSpanWorld, objectCount, styles };
}

/** Writes one style row. */
function writeStyle(writer: ByteWriter, style: StyleSpec): void {
  const color = new TextEncoder().encode(style.colorHex);
  if (color.byteLength > MAX_COLOR_BYTES) {
    throw new RangeError('manifest: style colour is too long');
  }
  writer.u8(color.byteLength);
  writer.bytes(color);
  writer.f32(style.opacity);
  writer.f32(style.widthWorld);
  writer.u8(style.blend === 'multiply' ? 1 : 0);
  writer.u8(presetTag(style.preset));
}

/** Reads one style row, validating every field. */
function readStyle(reader: ByteReader): StyleSpec {
  const colorLength = reader.u8();
  if (colorLength > MAX_COLOR_BYTES) {
    throw new FileParseError('FILE_BAD_FIELD', 'style colour is too long');
  }
  const colorHex = reader.utf8(colorLength);
  if (!/^#[0-9a-fA-F]{6}$/.test(colorHex)) {
    throw new FileParseError('FILE_BAD_FIELD', `style colour ${JSON.stringify(colorHex)}`);
  }
  const opacity = reader.f32();
  const widthWorld = reader.f32();
  if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
    throw new FileParseError('FILE_BAD_FIELD', 'style opacity out of range');
  }
  if (!Number.isFinite(widthWorld) || widthWorld <= 0) {
    throw new FileParseError('FILE_BAD_FIELD', 'style width out of range');
  }
  const blend = blendFromTag(reader.u8());
  const preset = presetFromTag(reader.u8());
  return { colorHex, opacity, widthWorld, blend, preset };
}

/** Maps a blend-mode tag back to the closed union. */
function blendFromTag(tag: number): BlendMode {
  if (tag === 0) {
    return 'source-over';
  }
  if (tag === 1) {
    return 'multiply';
  }
  throw new FileParseError('FILE_BAD_FIELD', `unknown blend tag ${String(tag)}`);
}

/** Maps a preset id to its byte tag. Closed set, so a new preset is a compile error. */
function presetTag(preset: StyleSpec['preset']): number {
  switch (preset) {
    case 'ink':
      return 0;
    case 'pencil':
      return 1;
    case 'marker':
      return 2;
    case 'nib':
      return 3;
    default: {
      const never: never = preset;
      throw new RangeError(`manifest: unknown preset ${String(never)}`);
    }
  }
}

/** Maps a byte tag back to a preset id. */
function presetFromTag(tag: number): StyleSpec['preset'] {
  if (tag === 0) {
    return 'ink';
  }
  if (tag === 1) {
    return 'pencil';
  }
  if (tag === 2) {
    return 'marker';
  }
  if (tag === 3) {
    return 'nib';
  }
  throw new FileParseError('FILE_BAD_FIELD', `unknown preset tag ${String(tag)}`);
}
