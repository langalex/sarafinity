/**
 * Document identity for the gallery (ADR 0018).
 *
 * A document id is the stable key the catalog, the `?doc=` route, and the
 * `.srfn` file name share. It reuses the object-id ULID encoding for the same
 * two reasons: ids sort by creation time, and two tabs or devices minting at once
 * do not collide.
 *
 * The id is deliberately **not** a path or a user title. A title can change;
 * a file name that followed it would have to move, and a moved file is a
 * migration. Keeping identity opaque lets renaming stay a catalog-only edit.
 */

import { createUlidFactory, type UlidFactoryOptions } from './object-id-factory.ts';

/** The one extension the document format uses. */
export const DOCUMENT_FILE_EXTENSION = '.srfn';

/**
 * Creates a factory minting document ids.
 *
 * @param options - The wall clock and an optional random source for tests.
 * @returns A function minting a new document id per call.
 */
export function createDocumentIdFactory(options: UlidFactoryOptions): () => string {
  return createUlidFactory(options);
}

/**
 * The file name a document id owns.
 *
 * @param id - A document id, as stored in the catalog.
 * @returns The `.srfn` file name.
 */
export function documentFileName(id: string): string {
  return `${id}${DOCUMENT_FILE_EXTENSION}`;
}
