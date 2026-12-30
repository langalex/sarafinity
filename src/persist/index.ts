/**
 * Public surface of the `persist` module (plan §4.1, §9).
 *
 * Documents are append-only binary `.srfn` containers: a checksummed codec
 * (`format/`), an autosave policy that debounces edits into journal appends
 * (`service.ts`), a scene↔container bridge (`snapshot.ts`), a document file
 * protocol (`document-store.ts`), and an OPFS I/O worker (`io/`).
 *
 * Dependency rule (AGENTS.md §7): `persist` may import `scene` (ops and types)
 * and `shared`; it must never import `render` or `ui`. The renderer never sees a
 * file, and a file never holds a tile.
 *
 * What this module deliberately does not do yet: lazy per-bucket hydration into
 * the live renderer (the parser exposes the summary index, but the app opens the
 * whole document), tile-cache persistence in the container, and File System
 * Access file pickers. Those are recorded as M4 follow-ups in
 * `docs/ARCHITECTURE.md`.
 */

export {
  buildContainer,
  parseContainer,
  type ContainerInput,
  type ParsedContainer,
} from './format/container.ts';
export { FORMAT_VERSION, MIN_READABLE_VERSION } from './format/constants.ts';
export { openContainerIndex, readBucketObjects, type ContainerIndex } from './format/open.ts';
export {
  FileParseError,
  StorageAccessError,
  formatFileError,
  formatSaveError,
  isRecoverableParseError,
  toSaveFailure,
  type FileErrorCode,
  type FileParseErrorCode,
  type SaveErrorCode,
  type SaveFailure,
  type StorageErrorCode,
} from './format/errors.ts';
export {
  decodeJournal,
  encodeJournalRecord,
  encodeJournalRecords,
  type JournalRecord,
} from './format/journal.ts';
export { JournalBuffer, type JournalSnapshot } from './journal/journal-buffer.ts';
export { manifestStyleCountOf, needsStyleCheckpoint } from './style-guard.ts';
export {
  PersistenceService,
  type PersistenceServiceOptions,
  type PersistenceSink,
  type SinkWrite,
} from './service.ts';
export {
  containerInputFromScene,
  loadSceneFromContainer,
  rebaseStyles,
  type LoadedScene,
  type SceneSnapshotSource,
} from './snapshot.ts';
export {
  DocumentStore,
  type CheckpointOptions,
  type CreateDocumentOptions,
  type OpenedDocument,
} from './document-store.ts';
export {
  CATALOG_FILE_NAME,
  CATALOG_TEMP_FILE_NAME,
  CATALOG_VERSION,
  EMPTY_CATALOG,
  MAX_CATALOG_BYTES,
  MAX_PREVIEW_DATA_URL_CHARS,
  parseCatalog,
  removeCatalogEntry,
  serializeCatalog,
  sortCatalogEntries,
  upsertCatalogEntry,
  type CatalogData,
  type CatalogEntry,
} from './catalog.ts';
export {
  DocumentCatalog,
  type CreateCatalogEntryOptions,
  type DocumentCatalogOptions,
} from './catalog-store.ts';
export { createIoClient, type IoClient, type WorkerLike } from './io/client.ts';
export { startIoWorker } from './io/worker-factory.ts';
export {
  ioErr,
  ioOk,
  parseIoRequest,
  parseWireRequest,
  parseWireResponse,
  type DocumentRef,
  type IoRequest,
  type IoResponse,
  type IoSuccess,
  type WireRequest,
  type WireResponse,
} from './io/protocol.ts';
export {
  OpfsStore,
  type DirectoryLike,
  type FileHandleLike,
  type SyncAccessLike,
} from './io/opfs-store.ts';
