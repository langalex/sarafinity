/**
 * The I/O request handler: one function that turns a request into a response
 * (plan §9.4, M4-4).
 *
 * Extracted from `io.worker.ts` so it is testable under `node` with a fake
 * platform, and so the worker entry is nothing but wiring. It is also where
 * "workers never throw across the boundary" (AGENTS.md §4) is actually true:
 * every path is wrapped, and the only thing this function can return is an
 * {@link IoResponse}.
 *
 * Transferable buffers are received, not retained: `append`/`write-at` copy the
 * bytes into the store before returning, so the main thread can reuse its buffer.
 */

import { StorageAccessError, type StorageErrorCode } from '../format/errors.ts';
import { OpfsStore, toStorageError, type OpfsRootLike } from './opfs-store.ts';
import { ioErr, ioOk, type IoRequest, type IoResponse, type IoSuccess } from './protocol.ts';

/** The storage manager surface used for persist/estimate. */
export interface StorageManagerLike {
  persist(): Promise<boolean>;
  estimate(): Promise<{ readonly usage?: number; readonly quota?: number }>;
}

/** Everything the handler needs from the platform. */
export interface IoEnvironment {
  readonly root: OpfsRootLike;
  readonly storage: StorageManagerLike;
}

/**
 * An environment that reuses one {@link OpfsStore} across requests.
 *
 * A store owns open access handles, and a platform allows only one handle per
 * file: creating a store per request left the previous handle open on another
 * store object, so the second request to a document failed with
 * `STORAGE_LOCKED`. (This was a real defect, caught by the e2e run.) The worker
 * builds one environment at startup and every request shares it.
 *
 * @param root - The OPFS root.
 * @param storage - The storage manager.
 * @returns A stable environment.
 */
export function createIoEnvironment(
  root: OpfsRootLike,
  storage: StorageManagerLike,
): IoEnvironment {
  return { root, storage };
}

/**
 * Handles one request.
 *
 * @param environment - The platform: an OPFS root and the storage manager.
 * @param request - A validated request.
 * @returns A success or a typed failure; never throws.
 */
export async function handleIoRequest(
  environment: IoEnvironment,
  request: IoRequest,
): Promise<IoResponse> {
  return handleIoRequestWithStore(environment, new OpfsStore(environment.root), request);
}

/**
 * Handles one request against a caller-supplied store.
 *
 * The worker uses this with its one long-lived store, so access handles are
 * reused across requests instead of leaked per call (the `STORAGE_LOCKED`
 * defect the e2e run found). A test may pass a fresh store per call.
 *
 * @param environment - The platform: an OPFS root and the storage manager.
 * @param store - The byte store, reused across requests in the worker.
 * @param request - A validated request.
 * @returns A success or a typed failure; never throws.
 */
export async function handleIoRequestWithStore(
  environment: IoEnvironment,
  store: OpfsStore,
  request: IoRequest,
): Promise<IoResponse> {
  try {
    return ioOk(await dispatch(environment, store, request));
  } catch (error) {
    if (error instanceof StorageAccessError) {
      return ioErr(error.code, error.detail);
    }
    // An unexpected exception is still not allowed to cross the boundary; give
    // it the storage-failure code and keep the message for the log.
    return ioErr('STORAGE_IO_FAILED', error instanceof Error ? error.message : String(error));
  }
}

/**
 * Runs the request and returns its success payload.
 *
 * Split into document operations and storage-manager operations so neither
 * function carries every request kind's branch (AGENTS.md §6 complexity limit).
 */
async function dispatch(
  environment: IoEnvironment,
  store: OpfsStore,
  request: IoRequest,
): Promise<IoSuccess> {
  if (request.kind === 'persist' || request.kind === 'estimate') {
    return dispatchStorageManager(environment, request.kind);
  }
  return dispatchDocument(store, request);
}

/** Handles the two storage-manager requests. */
async function dispatchStorageManager(
  environment: IoEnvironment,
  kind: 'persist' | 'estimate',
): Promise<IoSuccess> {
  if (kind === 'persist') {
    return { kind: 'persist', persisted: await persist(environment) };
  }
  const estimate = await estimateStorage(environment);
  return { kind: 'estimate', usageBytes: estimate.usage ?? 0, quotaBytes: estimate.quota ?? 0 };
}

/** Handles document byte operations. */
async function dispatchDocument(
  store: OpfsStore,
  request: Exclude<IoRequest, { readonly kind: 'persist' | 'estimate' }>,
): Promise<IoSuccess> {
  switch (request.kind) {
    case 'open':
      return { kind: 'open', sizeBytes: await store.open(request.document.name) };
    case 'read':
      return {
        kind: 'read',
        bytes: toArrayBuffer(
          await store.read(request.document.name, request.offset, request.length),
        ),
      };
    case 'append':
      return {
        kind: 'append',
        sizeBytes: await store.append(request.document.name, new Uint8Array(request.bytes)),
      };
    case 'write-at':
      return {
        kind: 'write-at',
        sizeBytes: await store.writeAt(
          request.document.name,
          request.offset,
          new Uint8Array(request.bytes),
        ),
      };
    case 'truncate':
      return {
        kind: 'truncate',
        sizeBytes: await store.truncate(request.document.name, request.length),
      };
    case 'close':
      await store.close(request.document.name);
      return { kind: 'close' };
    case 'exists':
      return { kind: 'exists', exists: await store.exists(request.document.name) };
    case 'delete':
      await store.delete(request.document.name);
      return { kind: 'delete' };
    case 'list':
      return { kind: 'list', names: await store.list() };
  }
}

/** Requests persistent storage, mapping refusal to false. */
async function persist(environment: IoEnvironment): Promise<boolean> {
  try {
    return await environment.storage.persist();
  } catch (error) {
    throw toStorageError(error, 'STORAGE_IO_FAILED');
  }
}

/** Reads the storage estimate, mapping failure to zeroes. */
async function estimateStorage(
  environment: IoEnvironment,
): Promise<{ readonly usage?: number; readonly quota?: number }> {
  try {
    return await environment.storage.estimate();
  } catch (error) {
    const code: StorageErrorCode = 'STORAGE_IO_FAILED';
    throw toStorageError(error, code);
  }
}

/**
 * Copies a byte array into a fresh `ArrayBuffer`.
 *
 * A transferable must own its whole buffer: a `Uint8Array` view can be a slice
 * of a larger allocation, and transferring the view's buffer would send more
 * bytes than the reader expects.
 */
function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}
