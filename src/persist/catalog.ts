/**
 * The gallery catalog: metadata *about* documents, not part of a `.srfn` file.
 *
 * The document format deliberately carries only what the renderer needs — an
 * id, a style table, geometry, and a journal. Creation time, last-access time,
 * and a preview are gallery concerns; folding them into the container would bump
 * the format version and force every writer to maintain metadata the drawing path
 * never reads. They therefore live in one JSON sidecar, `catalog.json`, next to
 * the `.srfn` files (ADR 0018).
 *
 * This module is the pure half: parse, serialize, order, and upsert. It treats
 * the file as hostile input like any other boundary (AGENTS.md §14) and drops a
 * malformed row rather than losing the whole gallery to one bad preview.
 *
 * The file is **not** normative artwork storage. If it is lost or corrupt, the
 * store rebuilds it from the `.srfn` files; the worst outcome is a reset of the
 * two dates and a missing preview, never lost ink.
 */

/** The only catalog version this build writes or reads. */
export const CATALOG_VERSION = 1;

/** The catalog's name in app storage. */
export const CATALOG_FILE_NAME = 'catalog.json';

/** The temporary file a catalog rewrite is staged in. */
export const CATALOG_TEMP_FILE_NAME = `${CATALOG_FILE_NAME}.tmp`;

/** A catalog larger than this is corrupt or hostile, not a gallery. */
export const MAX_CATALOG_BYTES = 8 * 1024 * 1024;

/**
 * Longest preview data URL accepted.
 *
 * A 320×240 JPEG is tens of kilobytes; this cap leaves room for a future larger
 * thumbnail while refusing a hostile row that would make the gallery allocate
 * megabytes per card.
 */
export const MAX_PREVIEW_DATA_URL_CHARS = 1_500_000;

/** One image in the gallery. */
export interface CatalogEntry {
  /** Stable catalog key; also the `?doc=` value for this image. */
  readonly id: string;
  /** The `.srfn` file in app storage. */
  readonly name: string;
  /** Wall-clock milliseconds when the image was created. */
  readonly createdAtMs: number;
  /** Wall-clock milliseconds of the last open, used for ordering. */
  readonly lastAccessedAtMs: number;
  /** JPEG/PNG data URL, or `null` when no preview has been captured. */
  readonly previewDataUrl: string | null;
}

/** The catalog file's shape. */
export interface CatalogData {
  readonly version: typeof CATALOG_VERSION;
  readonly documents: readonly CatalogEntry[];
}

/** The empty catalog, used before the first document exists. */
export const EMPTY_CATALOG: CatalogData = { version: CATALOG_VERSION, documents: [] };

/** Longest id or file name accepted, comfortably below the format's own cap. */
const MAX_NAME_CHARS = 256;

/** The largest millisecond value a `Date` can represent (ECMA-262, §21.4.1.1). */
const MAX_TIMESTAMP_MS = 8_640_000_000_000_000;

/**
 * Parses a catalog file.
 *
 * A malformed top-level document yields `undefined`, which the store treats as
 * "rebuild from the files". A malformed *entry* is dropped while its siblings
 * survive, so one bad preview cannot erase the whole gallery's dates.
 *
 * @param bytes - The file's bytes.
 * @returns The parsed catalog, or `undefined` when the file is not a catalog.
 */
export function parseCatalog(bytes: Uint8Array): CatalogData | undefined {
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_CATALOG_BYTES) {
    return undefined;
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    // Invalid UTF-8 is a corrupt catalog, the same class as bad JSON. The
    // caller rebuilds from the documents, so returning `undefined` is the
    // defined failure value rather than a swallowed exception.
    void error;
    return undefined;
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (error) {
    void error;
    return undefined;
  }
  const record = asRecord(value);
  if (record === undefined || record['version'] !== CATALOG_VERSION) {
    return undefined;
  }
  const documents = record['documents'];
  if (!Array.isArray(documents)) {
    return undefined;
  }
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const entries: CatalogEntry[] = [];
  for (const candidate of documents) {
    const entry = readEntry(candidate);
    if (entry === undefined || seenIds.has(entry.id) || seenNames.has(entry.name)) {
      continue;
    }
    seenIds.add(entry.id);
    seenNames.add(entry.name);
    entries.push(entry);
  }
  return { version: CATALOG_VERSION, documents: entries };
}

/**
 * Serializes a catalog.
 *
 * The entries are written in the order given; the store sorts them first so a
 * catalog file is stable and diffable.
 *
 * @param data - The catalog to encode.
 * @returns UTF-8 JSON bytes.
 */
export function serializeCatalog(data: CatalogData): Uint8Array {
  const payload = {
    version: data.version,
    documents: data.documents.map((entry) => ({
      id: entry.id,
      name: entry.name,
      createdAtMs: entry.createdAtMs,
      lastAccessedAtMs: entry.lastAccessedAtMs,
      previewDataUrl: entry.previewDataUrl,
    })),
  };
  return new TextEncoder().encode(`${JSON.stringify(payload)}\n`);
}

/**
 * Orders entries for the gallery: most recently opened first.
 *
 * Ties fall back to creation time, then id by code unit. That last tiebreak is
 * deliberate: `localeCompare` would make gallery order depend on runtime locale
 * data (AGENTS.md §6).
 *
 * @param entries - The entries to order.
 * @returns A new, sorted array.
 */
export function sortCatalogEntries(entries: readonly CatalogEntry[]): CatalogEntry[] {
  return [...entries].sort((a, b) => {
    if (a.lastAccessedAtMs !== b.lastAccessedAtMs) {
      return b.lastAccessedAtMs > a.lastAccessedAtMs ? 1 : -1;
    }
    if (a.createdAtMs !== b.createdAtMs) {
      return b.createdAtMs > a.createdAtMs ? 1 : -1;
    }
    if (a.id === b.id) {
      return 0;
    }
    return a.id < b.id ? -1 : 1;
  });
}

/**
 * Adds or replaces one entry.
 *
 * Matching on both id and name keeps the catalog's two uniqueness keys honest:
 * a file discovered under a new id replaces the old row for the same file
 * rather than producing two cards pointing at one document.
 *
 * @param data - The current catalog.
 * @param entry - The entry to write.
 * @returns A new catalog with the entry present once.
 */
export function upsertCatalogEntry(data: CatalogData, entry: CatalogEntry): CatalogData {
  const documents = data.documents.filter(
    (existing) => existing.id !== entry.id && existing.name !== entry.name,
  );
  return { version: CATALOG_VERSION, documents: [...documents, entry] };
}

/**
 * Removes an entry by id.
 *
 * @param data - The current catalog.
 * @param id - The catalog key to remove.
 * @returns A new catalog without that row.
 */
export function removeCatalogEntry(data: CatalogData, id: string): CatalogData {
  return {
    version: CATALOG_VERSION,
    documents: data.documents.filter((entry) => entry.id !== id),
  };
}

/** Narrows an untrusted value to a JSON object record. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return { ...value };
}

/** Reads one entry, or `undefined` when any field is malformed. */
function readEntry(value: unknown): CatalogEntry | undefined {
  const record = asRecord(value);
  if (record === undefined) {
    return undefined;
  }
  const id = readName(record['id']);
  const name = readName(record['name']);
  const createdAtMs = readTimestamp(record['createdAtMs']);
  const lastAccessedAtMs = readTimestamp(record['lastAccessedAtMs']);
  const previewDataUrl = readPreview(record['previewDataUrl']);
  if (
    id === undefined ||
    name === undefined ||
    createdAtMs === undefined ||
    lastAccessedAtMs === undefined ||
    previewDataUrl === undefined
  ) {
    return undefined;
  }
  return { id, name, createdAtMs, lastAccessedAtMs, previewDataUrl };
}

/** Reads a non-empty bounded string. */
function readName(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_NAME_CHARS) {
    return undefined;
  }
  return value;
}

/**
 * Reads a wall-clock millisecond value.
 *
 * The upper bound is the `Date` range, not just `Number.isSafeInteger`: the
 * gallery and the drawing route both turn these values into `Date`s, and an
 * out-of-range value would make `Intl`/`toISOString` throw while rendering.
 */
function readTimestamp(value: unknown): number | undefined {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    value > MAX_TIMESTAMP_MS
  ) {
    return undefined;
  }
  return value;
}

/** Reads a preview data URL or `null`. */
function readPreview(value: unknown): string | null | undefined {
  if (value === null) {
    return null;
  }
  if (
    typeof value !== 'string' ||
    value.length > MAX_PREVIEW_DATA_URL_CHARS ||
    !value.startsWith('data:image/') ||
    !value.includes(';base64,')
  ) {
    return undefined;
  }
  return value;
}
