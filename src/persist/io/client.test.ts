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

/** A fake worker that records requests and lets a test reply to each by id. */
class ManualWorker implements WorkerLike {
  readonly sent: { id: number; request: IoRequest }[] = [];
  private readonly listeners = new Set<(event: MessageEvent<unknown>) => void>();

  postMessage(message: unknown): void {
    this.sent.push(requireWire(message));
  }

  reply(id: number, response: IoResponse): void {
    // The listener only reads `data`, so a minimal event-shaped object is a
    // faithful stand-in for a MessageEvent in this fake.
    for (const listener of this.listeners) {
      listener(fakeMessage({ id, response }));
    }
  }

  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void {
    if (type === 'message') {
      this.listeners.add(listener);
    }
  }

  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void {
    if (type === 'message') {
      this.listeners.delete(listener);
    }
  }

  terminate(): void {
    // Nothing to release for a fake.
  }
}

/** A fake worker that answers each request with a scripted reply. */
class FakeWorker implements WorkerLike {
  readonly sent: { id: number; request: IoRequest }[] = [];
  terminated = false;
  private readonly listeners = new Set<(event: MessageEvent<unknown>) => void>();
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
      for (const listener of this.listeners) {
        listener(fakeMessage(response));
      }
    });
  }

  addEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void {
    if (type === 'message') {
      this.listeners.add(listener);
    }
  }

  removeEventListener(type: 'message', listener: (event: MessageEvent<unknown>) => void): void {
    if (type === 'message') {
      this.listeners.delete(listener);
    }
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
});
