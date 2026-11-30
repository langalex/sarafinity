import { describe, expect, it } from 'vite-plus/test';
import { handleIoRequest, type IoEnvironment } from './handler.ts';
import { parseIoRequest, type IoResponse } from './protocol.ts';
import type { OpfsRootLike, DirectoryLike, FileHandleLike, SyncAccessLike } from './opfs-store.ts';

/**
 * Minimal in-memory platform, enough to drive the handler. The store's own
 * tests cover range semantics; these cover the *protocol* — request to response
 * mapping, typed failures, and the "never throw" rule.
 */
function env(): IoEnvironment {
  const files = new Map<string, Uint8Array>();
  const fileHandles = new Map<string, FileHandleLike>();
  const directory: DirectoryLike = {
    async getFileHandle(name, options) {
      if (!files.has(name) && options?.create !== true) {
        const error = new Error(`no ${name}`);
        error.name = 'NotFoundError';
        throw error;
      }
      if (!files.has(name)) {
        files.set(name, new Uint8Array(0));
      }
      const existing = fileHandles.get(name);
      if (existing !== undefined) {
        return existing;
      }
      const handle: FileHandleLike = {
        async createSyncAccessHandle(): Promise<SyncAccessLike> {
          const data = (): Uint8Array => files.get(name) ?? new Uint8Array(0);
          return {
            read: (buffer, options2) => {
              const at = options2?.at ?? 0;
              const slice = data().subarray(at, at + buffer.byteLength);
              buffer.set(slice);
              return slice.byteLength;
            },
            write: (buffer, options2) => {
              const at = options2?.at ?? 0;
              const current = data();
              const end = at + buffer.byteLength;
              const grown = new Uint8Array(Math.max(current.byteLength, end));
              grown.set(current);
              grown.set(buffer, at);
              files.set(name, grown);
              return buffer.byteLength;
            },
            getSize: () => data().byteLength,
            truncate: (size) => {
              const next = new Uint8Array(size);
              next.set(data().subarray(0, size));
              files.set(name, next);
            },
            flush: () => undefined,
            close: () => undefined,
          };
        },
      };
      fileHandles.set(name, handle);
      return handle;
    },
    async removeEntry(name) {
      files.delete(name);
      fileHandles.delete(name);
    },
  };
  const root: OpfsRootLike = {
    async getDirectoryHandle(_name, options) {
      if (options?.create === undefined && files.size === 0) {
        const error = new Error('no directory');
        error.name = 'NotFoundError';
        throw error;
      }
      return directory;
    },
  };
  return {
    root,
    storage: {
      persist: async () => true,
      estimate: async () => ({ usage: 10, quota: 100 }),
    },
  };
}

function request(value: unknown) {
  const parsed = parseIoRequest(value);
  if (parsed === undefined) {
    throw new Error('request did not parse');
  }
  return parsed;
}

/** Extracts the failure code from a response, failing a success response. */
function failureCode(response: IoResponse): string {
  if (response.ok) {
    throw new Error('expected a failure response');
  }
  return response.error.code;
}

/** Extracts read bytes from a response, failing anything else. */
function readBytes(response: IoResponse): number[] {
  if (!response.ok || response.result.kind !== 'read') {
    throw new Error('expected a read success response');
  }
  return Array.from(new Uint8Array(response.result.bytes));
}

describe('handleIoRequest', () => {
  it('answers open with the file size', async () => {
    const response = await handleIoRequest(
      env(),
      request({ kind: 'open', document: { name: 'd' } }),
    );
    expect(response).toEqual({ ok: true, result: { kind: 'open', sizeBytes: 0 } });
  });

  it('round-trips an append and a read', async () => {
    const environment = env();
    const append = await handleIoRequest(
      environment,
      request({ kind: 'append', document: { name: 'd' }, bytes: new Uint8Array([7, 8]).buffer }),
    );
    expect(append).toEqual({ ok: true, result: { kind: 'append', sizeBytes: 2 } });
    const read = await handleIoRequest(
      environment,
      request({ kind: 'read', document: { name: 'd' }, offset: 0, length: 2 }),
    );
    expect(readBytes(read)).toEqual([7, 8]);
  });

  it('answers exists for a missing and a present document', async () => {
    const environment = env();
    await handleIoRequest(environment, request({ kind: 'open', document: { name: 'd' } }));
    expect(
      await handleIoRequest(environment, request({ kind: 'exists', document: { name: 'd' } })),
    ).toEqual({
      ok: true,
      result: { kind: 'exists', exists: true },
    });
    expect(
      await handleIoRequest(environment, request({ kind: 'exists', document: { name: 'x' } })),
    ).toEqual({
      ok: true,
      result: { kind: 'exists', exists: false },
    });
  });

  it('answers persist and estimate from the storage manager', async () => {
    const environment = env();
    expect(await handleIoRequest(environment, request({ kind: 'persist' }))).toEqual({
      ok: true,
      result: { kind: 'persist', persisted: true },
    });
    expect(await handleIoRequest(environment, request({ kind: 'estimate' }))).toEqual({
      ok: true,
      result: { kind: 'estimate', usageBytes: 10, quotaBytes: 100 },
    });
  });

  it('maps a missing document read to a typed failure, never an exception', async () => {
    const response = await handleIoRequest(
      env(),
      request({ kind: 'read', document: { name: 'missing' }, offset: 0, length: 1 }),
    );
    expect(failureCode(response)).toBe('STORAGE_NOT_FOUND');
  });

  it('never throws even when the platform itself fails', async () => {
    const broken: IoEnvironment = {
      root: {
        async getDirectoryHandle() {
          throw new Error('catastrophe');
        },
      },
      storage: {
        persist: async () => {
          throw new Error('nope');
        },
        estimate: async () => {
          throw new Error('nope');
        },
      },
    };
    const response = await handleIoRequest(
      broken,
      request({ kind: 'open', document: { name: 'd' } }),
    );
    expect(response.ok).toBe(false);
    const persist = await handleIoRequest(broken, request({ kind: 'persist' }));
    expect(failureCode(persist)).toBe('STORAGE_IO_FAILED');
  });
});
