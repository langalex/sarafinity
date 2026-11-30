/**
 * Encoding a scene object into container bytes, and back (plan §9.2, M4-3).
 *
 * Pen strokes are stored as their **SoA geometry**, which is the same shape the
 * rasterizer consumes: two `Float32Array`s (plus an optional pressure channel)
 * and the metadata around them. No re-derivation, no path flattening — a stroke
 * that reloads is byte-identical to the one that was saved, which is what makes
 * "same seed, same render after reload" true.
 *
 * Two boundary rules, both from AGENTS.md §14:
 *
 * - **Caps before allocation.** A point count larger than
 *   {@link MAX_STROKE_POINTS} is refused before an array is created, so a bogus
 *   length cannot allocate gigabytes.
 * - **The bbox is validated, not trusted.** A stored bbox with a non-finite or
 *   inverted bound would enter the spatial index and silently break pruning for
 *   every later query; decode refuses it with a typed error.
 *
 * The object kind is a byte tag, not the string from the model, so an unknown
 * kind is a *format* error (a newer writer) rather than a runtime string that
 * accidentally matches.
 */

import type { PenStroke, SceneObject } from '../../scene/index.ts';
import { objectId, layerId } from '../../scene/index.ts';
import type { ByteReader } from './byte-reader.ts';
import type { ByteWriter } from './byte-writer.ts';
import { FileParseError } from './errors.ts';

/** Plan §6.6: a stroke carries at most 10k points. */
export const MAX_STROKE_POINTS = 10_000;

/** Longest id this format accepts; ids are app-minted slugs, not user text. */
const MAX_ID_BYTES = 256;

/** Object-kind tags. Only `pen` exists today; the tag reserves room for M3. */
const KIND_PEN = 1;

/**
 * Writes a scene object.
 *
 * The caller supplies the writer so an object can be embedded in a chunk or a
 * journal record without an intermediate buffer.
 *
 * @param writer - The writer to append to.
 * @param object - The object to encode.
 * @throws RangeError when the object is not representable (too many points).
 */
export function writeSceneObject(writer: ByteWriter, object: SceneObject): void {
  switch (object.kind) {
    case 'pen':
      writePenStroke(writer, object);
      return;
  }
}

/**
 * Reads a scene object written by {@link writeSceneObject}.
 *
 * @param reader - The reader positioned at the object's kind tag.
 * @returns The decoded object.
 * @throws FileParseError when the bytes are truncated, invalid, or of an
 *   unknown kind.
 */
export function readSceneObject(reader: ByteReader): SceneObject {
  const kind = reader.u8();
  switch (kind) {
    case KIND_PEN:
      return readPenStroke(reader);
    default:
      throw new FileParseError('FILE_BAD_FIELD', `unknown scene object kind ${String(kind)}`);
  }
}

/** Encodes one pen stroke. */
function writePenStroke(writer: ByteWriter, stroke: PenStroke): void {
  const { xs, ys, pressure } = stroke.geometry;
  if (xs.length !== ys.length) {
    throw new RangeError('pen stroke: xs and ys lengths disagree');
  }
  if (pressure !== null && pressure.length !== xs.length) {
    throw new RangeError('pen stroke: pressure length disagrees with positions');
  }
  if (xs.length > MAX_STROKE_POINTS) {
    throw new RangeError(`pen stroke: ${String(xs.length)} points exceeds the cap`);
  }
  writer.u8(KIND_PEN);
  writeString(writer, String(stroke.id));
  writeString(writer, String(stroke.layerId));
  writer.f64(stroke.z);
  writer.u32(stroke.styleId);
  writer.f64(stroke.seed);
  writer.f32(stroke.bbox.minXWorld);
  writer.f32(stroke.bbox.minYWorld);
  writer.f32(stroke.bbox.maxXWorld);
  writer.f32(stroke.bbox.maxYWorld);
  writer.u32(xs.length);
  writer.u8(pressure === null ? 0 : 1);
  writer.f32Array(xs);
  writer.f32Array(ys);
  if (pressure !== null) {
    writer.f32Array(pressure);
  }
}

/** Decodes one pen stroke. */
function readPenStroke(reader: ByteReader): PenStroke {
  const id = objectId(readString(reader));
  const layer = layerId(readString(reader));
  const z = reader.f64();
  const styleId = reader.u32();
  const seed = reader.f64();
  const minXWorld = reader.f32();
  const minYWorld = reader.f32();
  const maxXWorld = reader.f32();
  const maxYWorld = reader.f32();
  if (
    !Number.isFinite(minXWorld + minYWorld + maxXWorld + maxYWorld) ||
    minXWorld > maxXWorld ||
    minYWorld > maxYWorld
  ) {
    throw new FileParseError('FILE_BAD_FIELD', 'pen stroke has an invalid bbox');
  }
  const pointCount = reader.u32();
  if (pointCount > MAX_STROKE_POINTS) {
    throw new FileParseError(
      'FILE_BAD_FIELD',
      `pen stroke has ${String(pointCount)} points, above the cap`,
    );
  }
  if (pointCount < 2) {
    throw new FileParseError('FILE_BAD_FIELD', 'pen stroke needs at least two points');
  }
  const hasPressure = reader.u8() === 1;
  const xs = reader.f32Array(pointCount);
  const ys = reader.f32Array(pointCount);
  const pressure = hasPressure ? reader.f32Array(pointCount) : null;
  return {
    kind: 'pen',
    id,
    layerId: layer,
    z,
    bbox: { minXWorld, minYWorld, maxXWorld, maxYWorld },
    styleId,
    seed,
    geometry: { xs, ys, pressure },
  };
}

/**
 * Writes a length-prefixed UTF-8 string.
 *
 * @throws RangeError when the encoded length exceeds {@link MAX_ID_BYTES}.
 */
export function writeString(writer: ByteWriter, text: string): void {
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > MAX_ID_BYTES) {
    throw new RangeError(`string of ${String(bytes.byteLength)} bytes exceeds the cap`);
  }
  writer.u16(bytes.byteLength);
  writer.bytes(bytes);
}

/**
 * Reads a string written by {@link writeString}.
 *
 * @throws FileParseError when the length is implausible or the bytes end early.
 */
export function readString(reader: ByteReader): string {
  const byteLength = reader.u16();
  if (byteLength > MAX_ID_BYTES) {
    throw new FileParseError('FILE_BAD_FIELD', `string of ${String(byteLength)} bytes too long`);
  }
  return reader.utf8(byteLength);
}
