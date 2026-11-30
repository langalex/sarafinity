/**
 * The main-thread client for the I/O worker (plan §9.4, M4-4).
 *
 * A one-request/one-response RPC: each method posts a request, returns a promise
 * for the matching response, and maps a typed worker failure to a rejected
 * promise carrying a {@link StorageAccessError}. The caller (the app's
 * persistence wiring) then has one error type to handle, the same one the OPFS
 * layer throws, so the app does not need to know whether a failure came from the
 * worker or the file.
 *
 * The client takes a structural `WorkerLike`, not a `Worker`, so a test can
 * drive request/response pairing — including out-of-order responses — without a
 * browser. Real workers answer in order today, but the client keys by request
 * id so a future parallel worker pool cannot misroute a reply.
 */

import { StorageAccessError } from '../format/errors.ts';
import {
  parseWireResponse,
  type DocumentRef,
  type IoRequest,
  type IoResponse,
} from './protocol.ts';

/** The slice of `Worker` this client needs. */
export interface WorkerLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void;
  terminate(): void;
}

/** The operations the app's sink and open path call. */
export interface IoClient {
  open(document: DocumentRef): Promise<number>;
  read(document: DocumentRef, offset: number, length: number): Promise<Uint8Array>;
  append(document: DocumentRef, bytes: Uint8Array): Promise<number>;
  writeAt(document: DocumentRef, offset: number, bytes: Uint8Array): Promise<number>;
  truncate(document: DocumentRef, length: number): Promise<number>;
  close(document: DocumentRef): Promise<void>;
  exists(document: DocumentRef): Promise<boolean>;
  delete(document: DocumentRef): Promise<void>;
  list(): Promise<readonly string[]>;
  persist(): Promise<boolean>;
  estimate(): Promise<{ readonly usageBytes: number; readonly quotaBytes: number }>;
  /** Stops listening and fails every outstanding request. */
  dispose(): void;
}

/**
 * Wraps a worker in the client interface.
 *
 * @param worker - The I/O worker.
 * @returns The typed client.
 */
export function createIoClient(worker: WorkerLike): IoClient {
  const transport = createTransport(worker);

  /** Sends a request and returns the successful response. */
  const send = (request: IoRequest): Promise<IoResponse & { readonly ok: true }> =>
    transport.request(request);

  return {
    open: async (document) => sizeOf(await send({ kind: 'open', document }), 'open'),
    read: async (document, offset, length) =>
      readBytes(await send({ kind: 'read', document, offset, length })),
    append: async (document, bytes) =>
      sizeOf(await send({ kind: 'append', document, bytes: toTransferable(bytes) }), 'append'),
    writeAt: async (document, offset, bytes) =>
      sizeOf(
        await send({ kind: 'write-at', document, offset, bytes: toTransferable(bytes) }),
        'write-at',
      ),
    truncate: async (document, length) =>
      sizeOf(await send({ kind: 'truncate', document, length }), 'truncate'),
    close: async (document) => {
      await send({ kind: 'close', document });
    },
    exists: async (document) => {
      const response = await send({ kind: 'exists', document });
      return response.result.kind === 'exists' ? response.result.exists : false;
    },
    delete: async (document) => {
      await send({ kind: 'delete', document });
    },
    list: async () => {
      const response = await send({ kind: 'list' });
      return response.result.kind === 'list' ? response.result.names : [];
    },
    persist: async () => {
      const response = await send({ kind: 'persist' });
      return response.result.kind === 'persist' ? response.result.persisted : false;
    },
    estimate: async () => {
      const response = await send({ kind: 'estimate' });
      return response.result.kind === 'estimate'
        ? { usageBytes: response.result.usageBytes, quotaBytes: response.result.quotaBytes }
        : { usageBytes: 0, quotaBytes: 0 };
    },
    dispose: () => {
      transport.dispose();
    },
  };
}

/** The request/response pairing, split out for the §6 size limit. */
interface Transport {
  request(request: IoRequest): Promise<IoResponse & { readonly ok: true }>;
  dispose(): void;
}

/** Builds the pending-request map and message listener. */
function createTransport(worker: WorkerLike): Transport {
  let nextId = 1;
  const pending = new Map<
    number,
    {
      readonly resolve: (response: IoResponse) => void;
      readonly reject: (error: StorageAccessError) => void;
    }
  >();

  const listener = (event: MessageEvent<unknown>): void => {
    const reply = parseWireResponse(event.data);
    if (reply === undefined) {
      // A reply with no id cannot be routed; dropping it is the only safe move.
      // The request it belonged to stays pending rather than resolving wrongly.
      return;
    }
    const awaiting = pending.get(reply.id);
    if (awaiting === undefined) {
      return;
    }
    pending.delete(reply.id);
    awaiting.resolve(reply.response);
  };
  worker.addEventListener('message', listener);

  return {
    async request(request) {
      const id = nextId;
      nextId += 1;
      const response = await new Promise<IoResponse>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, request });
      });
      if (!response.ok) {
        throw new StorageAccessError(response.error.code, response.error.detail);
      }
      return response;
    },
    dispose() {
      worker.removeEventListener('message', listener);
      for (const [id, awaiting] of pending) {
        pending.delete(id);
        awaiting.reject(new StorageAccessError('STORAGE_IO_FAILED', 'I/O client disposed'));
      }
      worker.terminate();
    },
  };
}

/** Extracts a read's bytes, failing on a mismatched response. */
function readBytes(response: IoResponse & { readonly ok: true }): Uint8Array {
  if (response.result.kind !== 'read') {
    throw new StorageAccessError('STORAGE_IO_FAILED', `expected read, got ${response.result.kind}`);
  }
  return new Uint8Array(response.result.bytes);
}

/** Reads the size from a response whose payload must carry one. */
function sizeOf(response: IoResponse & { readonly ok: true }, expected: string): number {
  const result = response.result;
  if (
    result.kind !== 'open' &&
    result.kind !== 'append' &&
    result.kind !== 'write-at' &&
    result.kind !== 'truncate'
  ) {
    throw new StorageAccessError('STORAGE_IO_FAILED', `expected ${expected}, got ${result.kind}`);
  }
  return result.sizeBytes;
}

/** Copies bytes into an exactly-sized buffer safe to transfer. */
function toTransferable(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(copy).set(bytes);
  return copy;
}
