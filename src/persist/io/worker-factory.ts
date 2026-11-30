/**
 * Creates the real I/O worker and its client (plan §9.4, M4-4).
 *
 * Kept apart from `client.ts` so the client (and its tests) never import a
 * `?worker` module, which only a bundler understands. This file is the one
 * place the app bridges the Vite worker import to the structural `WorkerLike`
 * the client expects.
 */

import IoWorker from './io.worker.ts?worker';
import { createIoClient, type IoClient } from './client.ts';

/**
 * Starts the I/O worker.
 *
 * @returns A client whose requests run against OPFS in the worker, or
 *   `undefined` when the platform cannot start a module worker at all.
 */
export function startIoWorker(): IoClient | undefined {
  try {
    return createIoClient(new IoWorker());
  } catch (error) {
    // A blocked or unsupported worker is a capability gap, not a crash: the app
    // falls back to unsaved-session behaviour and the user keeps drawing.
    void error;
    return undefined;
  }
}
