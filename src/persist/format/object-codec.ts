/**
 * Encoding a scene object into container bytes, and back (plan §9.2, M4-3).
 *
 * Pen strokes are stored as their **SoA geometry**, which is the same shape the
 * rasterizer consumes: two `Float32Array`s (plus an optional pressure channel)
 * and the metadata around them. No re-derivation, no path flattening — a stroke
 * that reloads is byte-identical to the one that was saved, which is what makes
 * "same seed, same render after reload" true.
 *
 * **Version 2 stores the geometry origin (ADR 0012).** v1 wrote absolute world
 * coordinates; v2 writes an f64 `origin` followed by float32 offsets from it,
 * which is what lets a stroke drawn at 16384× zoom far from the world origin
 * keep sub-pixel precision. A v1 record decodes with origin `(0, 0)` and its
 * coordinates unchanged, so the migration is exact and needs no rewrite pass:
 * the next checkpoint writes the loaded scene as v2.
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
import { FORMAT_VERSION, MIN_READABLE_VERSION } from './constants.ts';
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
 * @param version - The container's format version, which decides whether a pen
 *   stroke carries an origin. Defaults to the current version, so a caller that
 *   is not decoding a container (a journal unit test) gets the current layout.
 * @returns The decoded object.
 * @throws FileParseError when the bytes are truncated, invalid, of an unknown
 *   kind, or from a version this build cannot read.
 */
export function readSceneObject(reader: ByteReader, version = FORMAT_VERSION): SceneObject {
  const kind = reader.u8();
  switch (kind) {
    case KIND_PEN:
      return readPenStroke(reader, version);
    default:
      throw new FileParseError('FILE_BAD_FIELD', `unknown scene object kind ${String(kind)}`);
  }
}

/** Encodes one pen stroke. */
function writePenStroke(writer: ByteWriter, stroke: PenStroke): void {
  const { origin, xs, ys, pressure } = stroke.geometry;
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
  // v2 stores the bbox in f64: it is the rect the spatial index and tile
  // culling use, and an f32 bbox at world 1e6 would round inward by up to 0.03
  // units — a thousand device pixels at the 16384x ceiling, which culls ink the
  // stroke actually covers (ADR 0012).
  writer.f64(stroke.bbox.minXWorld);
  writer.f64(stroke.bbox.minYWorld);
  writer.f64(stroke.bbox.maxXWorld);
  writer.f64(stroke.bbox.maxYWorld);
  writer.f64(origin.xWorld);
  writer.f64(origin.yWorld);
  writer.u32(xs.length);
  writer.u8(pressure === null ? 0 : 1);
  writer.f32Array(xs);
  writer.f32Array(ys);
  if (pressure !== null) {
    writer.f32Array(pressure);
  }
}

/** Decodes one pen stroke. */
function readPenStroke(reader: ByteReader, version: number): PenStroke {
  const id = objectId(readString(reader));
  const layer = layerId(readString(reader));
  const z = reader.f64();
  const styleId = reader.u32();
  const seed = reader.f64();
  const minXWorld = readBboxValue(reader, version);
  const minYWorld = readBboxValue(reader, version);
  const maxXWorld = readBboxValue(reader, version);
  const maxYWorld = readBboxValue(reader, version);
  if (
    !Number.isFinite(minXWorld + minYWorld + maxXWorld + maxYWorld) ||
    minXWorld > maxXWorld ||
    minYWorld > maxYWorld
  ) {
    throw new FileParseError('FILE_BAD_FIELD', 'pen stroke has an invalid bbox');
  }
  const origin = readOrigin(reader, version);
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
    geometry: { origin, xs, ys, pressure },
  };
}

/**
 * Reads one bbox bound in the version's width.
 *
 * v1 stored the bbox as f32; v2 widened it to f64 so a deep-zoom cull rect keeps
 * its precision across a save (ADR 0012).
 */
function readBboxValue(reader: ByteReader, version: number): number {
  return version < 2 ? reader.f32() : reader.f64();
}

/**
 * Reads the geometry origin, or synthesises `(0, 0)` for a v1 record.
 *
 * v1 stored absolute world coordinates in `xs`/`ys`, so zero is the origin that
 * reproduces them exactly (ADR 0012's migration). The version is validated here
 * rather than assumed, because a caller could hand in a stale number.
 */
function readOrigin(
  reader: ByteReader,
  version: number,
): { readonly xWorld: number; readonly yWorld: number } {
  if (version < MIN_READABLE_VERSION) {
    throw new FileParseError('UNSUPPORTED_VERSION', `version ${String(version)}`);
  }
  if (version < 2) {
    return { xWorld: 0, yWorld: 0 };
  }
  const xWorld = reader.f64();
  const yWorld = reader.f64();
  if (!Number.isFinite(xWorld) || !Number.isFinite(yWorld)) {
    throw new FileParseError('FILE_BAD_FIELD', 'pen stroke has a non-finite origin');
  }
  return { xWorld, yWorld };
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
