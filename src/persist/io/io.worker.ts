/// <reference lib="webworker" />
/**
 * The I/O worker (plan §9.4, §9.6; M4-4).
 *
 * This file is wiring only, deliberately: every branch lives in `handler.ts`,
 * which is tested under `node` with a fake platform. The worker's whole job is
 * to receive a message, validate it, run the handler against the real OPFS, and
 * post the response back with any buffers transferred.
 *
 * `FileSystemSyncAccessHandle` is worker-only on Safari (plan §9.6), which is
 * why every byte of document I/O passes through here rather than touching OPFS
 * on the main thread. The main thread stays responsive even while a checkpoint
 * writes hundreds of megabytes.
 *
 * The `webworker` lib reference gives this file the worker globals
 * (`DedicatedWorkerGlobalScope`, `postMessage(message, transfer)`) without
 * changing the app's `tsconfig`, which deliberately uses `DOM` for the rest of
 * the code. This is the one file in the repo that runs in a worker scope.
 */

import { createIoEnvironment, handleIoRequestWithStore, type IoEnvironment } from './handler.ts';
import { OpfsStore } from './opfs-store.ts';
import { ioErr, parseWireRequest, type IoResponse } from './protocol.ts';

/**
 * The environment: the OPFS root and the storage manager.
 *
 * `DirectoryLike` is structural, so a real `FileSystemDirectoryHandle` satisfies
 * it without an adapter or a cast — the store never sees more of the platform
 * API than it names.
 */
function environment(): IoEnvironment {
  return createIoEnvironment(
    {
      getDirectoryHandle: async (name, options) => {
        const root = await navigator.storage.getDirectory();
        return root.getDirectoryHandle(name, options);
      },
    },
    navigator.storage,
  );
}

/**
 * The one environment and byte store for the worker's life.
 *
 * Built once, not per request: a per-request store left the previous request's
 * access handle open, and a platform allows only one handle per file, so the
 * second request to a document failed with `STORAGE_LOCKED`.
 */
const sharedEnvironment = environment();
const sharedStore = new OpfsStore(sharedEnvironment.root);

/**
 * The worker scope.
 *
 * The app's `tsconfig` types `self` as `Window` (its lib is DOM), but this file
 * only ever runs in a worker, where the runtime object is a
 * `DedicatedWorkerGlobalScope`. The cast is the documented "narrowing after a
 * known invariant" case of AGENTS.md §3: the invariant is the `webworker` lib
 * reference at the top, and the module is loaded exclusively via `new Worker`.
 */
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- This file runs only in a worker; the webworker lib reference is the invariant.
const scope = self as unknown as DedicatedWorkerGlobalScope;

scope.addEventListener('message', (event: MessageEvent<unknown>) => {
  const envelope = parseWireRequest(event.data);
  if (envelope === undefined) {
    // No usable id means no reply can be routed. Answer under id -1 so a
    // well-behaved client ignores it, rather than letting any pending request
    // wait forever for a reply that cannot identify itself.
    const response: IoResponse = ioErr('STORAGE_IO_FAILED', 'malformed I/O request');
    scope.postMessage({ id: -1, response });
    return;
  }
  void handleIoRequestWithStore(sharedEnvironment, sharedStore, envelope.request)
    .then((response) => {
      postResponse(envelope.id, response);
    })
    .catch((error: unknown) => {
      // A throw here (a platform failure the handler did not convert, or a
      // clone error before the reply) must still answer the request: the client
      // has no timeout and would wait for this id forever.
      postResponse(envelope.id, ioErr('STORAGE_IO_FAILED', messageOf(error)));
    });
});

/** Posts one reply, transferring a read's buffer instead of copying it. */
function postResponse(id: number, response: IoResponse): void {
  const wire = { id, response };
  if (response.ok && response.result.kind === 'read') {
    scope.postMessage(wire, [response.result.bytes]);
    return;
  }
  scope.postMessage(wire);
}

/** A short message for an unexpected rejection; no stack crosses the boundary. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'I/O request failed';
}
