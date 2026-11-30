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

import { handleIoRequest, type IoEnvironment } from './handler.ts';
import { ioErr, parseIoRequest, type IoResponse } from './protocol.ts';

/**
 * The environment: the OPFS root and the storage manager.
 *
 * `DirectoryLike` is structural, so a real `FileSystemDirectoryHandle` satisfies
 * it without an adapter or a cast — the store never sees more of the platform
 * API than it names.
 */
function environment(): IoEnvironment {
  return {
    root: {
      getDirectoryHandle: async (name, options) => {
        const root = await navigator.storage.getDirectory();
        return root.getDirectoryHandle(name, options);
      },
    },
    storage: navigator.storage,
  };
}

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
  const request = parseIoRequest(event.data);
  if (request === undefined) {
    // A malformed message is a main-thread bug; answer with a typed failure
    // rather than letting the request hang forever.
    const response: IoResponse = ioErr('STORAGE_IO_FAILED', 'malformed I/O request');
    scope.postMessage(response);
    return;
  }
  void handleIoRequest(environment(), request).then((response) => {
    // Transfer a read's buffer instead of copying it; it is the only response
    // that owns a large buffer.
    if (response.ok && response.result.kind === 'read') {
      scope.postMessage(response, [response.result.bytes]);
      return;
    }
    scope.postMessage(response);
  });
});
