import { describe, expect, it, vi } from 'vite-plus/test';
import { createIoClient, type WorkerLike } from './client.ts';
import type { IoRequest, IoResponse } from './protocol.ts';

/** Validates the wire shape the client posts, failing the fake on a bug. */
function requireWire(message: unknown): { id: number; request: IoRequest } {
  if (typeof message !== 'object' || message === null) {
    throw new Error('client posted a non-object');
  }
  const record: Record<string, unknown> = { ...message };
  const id = record['id'];
  const request = record['request'];
  if (typeof id !== 'number' || typeof request !== 'object' || request === null) {
    throw new Error('client posted a malformed wire message');
  }
  // The fake's own postMessage received this object from the client, which
  // typed it as an IoRequest; validating `id` and objecthood is the runtime
  // check, and this cast only restores the type the client already had.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Restores the caller's own compile-time type after a runtime shape check.
  return { id, request: request as IoRequest };
}

/**
 * Builds a MessageEvent stand-in for a fake worker.
 *
 * The client only reads `event.data`, so this is a minimal object with that one
 * field. The cast is the documented "structural test double" case: the DOM
 * constructor would allocate a real event for no benefit in a node test.
 */
function fakeMessage(data: unknown): MessageEvent<unknown> {
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Test double: the client reads only `data`.
  return { data } as MessageEvent<unknown>;
}

/** A worker listener; `createIoClient` narrows messages inside its own handler. */
type WorkerListener = (event: Event) => void;

/** The shared listener registry for the fakes below. */
class FakeListeners {
  private readonly byType = new Map<string, Set<WorkerListener>>();

  add(type: string, listener: WorkerListener): void {
    const set = this.byType.get(type) ?? new Set<WorkerListener>();
    set.add(listener);
    this.byType.set(type, set);
  }

  remove(type: string, listener: WorkerListener): void {
    this.byType.get(type)?.delete(listener);
  }

  dispatch(type: string, event: Event): void {
    for (const listener of this.byType.get(type) ?? []) {
      listener(event);
    }
  }

  count(type: string): number {
    return this.byType.get(type)?.size ?? 0;
  }
}

/** A fake worker that records requests and lets a test reply to each by id. */
class ManualWorker implements WorkerLike {
  readonly sent: { id: number; request: IoRequest }[] = [];
  readonly listeners = new FakeListeners();
  throwOnPost = false;

  postMessage(message: unknown): void {
    if (this.throwOnPost) {
      throw new Error('worker is gone');
    }
    this.sent.push(requireWire(message));
  }

  reply(id: number, response: IoResponse): void {
    // The listener only reads `data`, so a minimal event-shaped object is a
    // faithful stand-in for a MessageEvent in this fake.
    this.listeners.dispatch('message', fakeMessage({ id, response }));
  }

  /** Fires a worker-level failure, as a crash or a structured-clone error does. */
  fail(type: 'error' | 'messageerror' = 'error'): void {
    this.listeners.dispatch(type, new Event(type));
  }

  addEventListener(type: string, listener: WorkerListener): void {
    this.listeners.add(type, listener);
  }

  removeEventListener(type: string, listener: WorkerListener): void {
    this.listeners.remove(type, listener);
  }

  terminate(): void {
    // Nothing to release for a fake.
  }
}

/** A fake worker that answers each request with a scripted reply. */
class FakeWorker implements WorkerLike {
  readonly sent: { id: number; request: IoRequest }[] = [];
  terminated = false;
  private readonly listeners = new FakeListeners();
  private readonly answer: (request: IoRequest, id: number) => unknown;

  constructor(answer: (request: IoRequest, id: number) => unknown) {
    this.answer = answer;
  }

  postMessage(message: unknown): void {
    const wire = requireWire(message);
    this.sent.push(wire);
    // Answer asynchronously, like a real worker, so the client has registered
    // its pending entry by the time the reply arrives.
    queueMicrotask(() => {
      const response = this.answer(wire.request, wire.id);
      this.listeners.dispatch('message', fakeMessage(response));
    });
  }

  addEventListener(type: string, listener: WorkerListener): void {
    this.listeners.add(type, listener);
  }

  removeEventListener(type: string, listener: WorkerListener): void {
    this.listeners.remove(type, listener);
  }

  terminate(): void {
    this.terminated = true;
  }
}

describe('createIoClient', () => {
  it('opens a document and resolves its size', async () => {
    const worker = new FakeWorker((_request, id) => ({
      id,
      response: { ok: true, result: { kind: 'open', sizeBytes: 42 } },
    }));
    const client = createIoClient(worker);
    await expect(client.open({ name: 'd' })).resolves.toBe(42);
  });

  it('sends the request body the caller asked for', async () => {
    const worker = new FakeWorker((_request, id) => ({
      id,
      response: { ok: true, result: { kind: 'truncate', sizeBytes: 0 } },
    }));
    const client = createIoClient(worker);
    await client.truncate({ name: 'd' }, 0);
    expect(worker.sent[0]?.request).toEqual({
      kind: 'truncate',
      document: { name: 'd' },
      length: 0,
    });
  });

  it('reads a byte range into a Uint8Array', async () => {
    const bytes = new Uint8Array([1, 2, 3]).buffer;
    const worker = new FakeWorker((_request, id) => ({
      id,
      response: { ok: true, result: { kind: 'read', bytes } },
    }));
    const client = createIoClient(worker);
    await expect(client.read({ name: 'd' }, 0, 3)).resolves.toEqual(new Uint8Array([1, 2, 3]));
  });

  it('rejects with a typed storage error when the worker reports a failure', async () => {
    const worker = new FakeWorker((_request, id) => ({
      id,
      response: { ok: false, error: { code: 'STORAGE_QUOTA_EXCEEDED', detail: 'full' } },
    }));
    const client = createIoClient(worker);
    await expect(client.append({ name: 'd' }, new Uint8Array([1]))).rejects.toMatchObject({
      code: 'STORAGE_QUOTA_EXCEEDED',
    });
  });

  it('pairs replies by id even when they arrive out of order', async () => {
    const worker = new ManualWorker();
    const client = createIoClient(worker);
    const first = client.open({ name: 'a' });
    const second = client.open({ name: 'b' });
    const [firstWire, secondWire] = worker.sent;
    // Reply to the second request first, then the first.
    worker.reply(secondWire?.id ?? 0, { ok: true, result: { kind: 'open', sizeBytes: 2 } });
    worker.reply(firstWire?.id ?? 0, { ok: true, result: { kind: 'open', sizeBytes: 1 } });
    await expect(first).resolves.toBe(1);
    await expect(second).resolves.toBe(2);
  });

  it('ignores a malformed reply instead of resolving with unchecked data', async () => {
    const worker = new FakeWorker((_request, id) => ({
      id,
      response: { ok: true, result: { kind: 'open' } },
    }));
    const client = createIoClient(worker);
    // The malformed reply is dropped, so the request stays pending; a racing
    // timeout proves it did not resolve with an unchecked payload.
    const raced = await Promise.race([
      client.open({ name: 'd' }).then(() => 'resolved'),
      new Promise<string>((resolve) => {
        setTimeout(() => resolve('pending'), 20);
      }),
    ]);
    expect(raced).toBe('pending');
  });

  it('terminates the worker and removes its listener on dispose', async () => {
    const worker = new FakeWorker((_request, id) => ({
      id,
      response: { ok: true, result: { kind: 'close' } },
    }));
    const remove = vi.spyOn(worker, 'removeEventListener');
    const client = createIoClient(worker);
    client.dispose();
    expect(worker.terminated).toBe(true);
    expect(remove).toHaveBeenCalled();
  });

  it('rejects every pending request when the worker crashes', async () => {
    const worker = new ManualWorker();
    const client = createIoClient(worker);
    const open = client.open({ name: 'a' });
    const list = client.list();
    worker.fail('error');

    await expect(open).rejects.toMatchObject({ code: 'STORAGE_IO_FAILED' });
    await expect(list).rejects.toMatchObject({ code: 'STORAGE_IO_FAILED' });
  });

  it('treats a messageerror as a dead worker', async () => {
    const worker = new ManualWorker();
    const client = createIoClient(worker);
    const open = client.open({ name: 'a' });
    worker.fail('messageerror');

    await expect(open).rejects.toMatchObject({ code: 'STORAGE_IO_FAILED' });
  });

  it('rejects requests made after the worker failed instead of hanging', async () => {
    const worker = new ManualWorker();
    const client = createIoClient(worker);
    worker.fail('error');

    await expect(client.list()).rejects.toMatchObject({ code: 'STORAGE_IO_FAILED' });
    expect(worker.sent).toHaveLength(0);
  });

  it('rejects the request when posting to a dead worker throws', async () => {
    const worker = new ManualWorker();
    worker.throwOnPost = true;
    const client = createIoClient(worker);

    await expect(client.open({ name: 'a' })).rejects.toMatchObject({
      code: 'STORAGE_IO_FAILED',
    });
  });
});
