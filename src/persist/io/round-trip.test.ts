import { describe, expect, it } from 'vite-plus/test';
import {
  ioErr,
  ioOk,
  parseIoRequest,
  parseWireRequest,
  parseWireResponse,
  type IoRequest,
  type IoSuccess,
} from './protocol.ts';

/**
 * The contract test the plan asks for (AGENTS.md §7): every message variant the
 * main thread sends and the worker answers must round-trip through the shared
 * validators.
 *
 * This exists because a real defect slipped past the unit tests: the client
 * posted `{ id, request }` and the worker replied with a bare response, dropping
 * the id, so the client could never pair a reply and every write hung. The
 * validators were each correct in isolation; nothing asserted they *agree* about
 * the envelope. These tests do.
 */

const REQUESTS: readonly IoRequest[] = [
  { kind: 'open', document: { name: 'd.srfn' } },
  { kind: 'read', document: { name: 'd.srfn' }, offset: 0, length: 64 },
  { kind: 'append', document: { name: 'd.srfn' }, bytes: new ArrayBuffer(4) },
  { kind: 'write-at', document: { name: 'd.srfn' }, offset: 8, bytes: new ArrayBuffer(4) },
  { kind: 'truncate', document: { name: 'd.srfn' }, length: 0 },
  { kind: 'close', document: { name: 'd.srfn' } },
  { kind: 'exists', document: { name: 'd.srfn' } },
  { kind: 'delete', document: { name: 'd.srfn' } },
  { kind: 'list' },
  { kind: 'persist' },
  { kind: 'estimate' },
];

const RESULTS: readonly IoSuccess[] = [
  { kind: 'open', sizeBytes: 10 },
  { kind: 'read', bytes: new ArrayBuffer(4) },
  { kind: 'append', sizeBytes: 20 },
  { kind: 'write-at', sizeBytes: 30 },
  { kind: 'truncate', sizeBytes: 0 },
  { kind: 'close' },
  { kind: 'exists', exists: true },
  { kind: 'delete' },
  { kind: 'list', names: ['a.srfn', 'b.srfn'] },
  { kind: 'persist', persisted: true },
  { kind: 'estimate', usageBytes: 1, quotaBytes: 2 },
];

describe('request envelope round-trip', () => {
  it('accepts an envelope for every request kind and preserves its id', () => {
    for (const request of REQUESTS) {
      const envelope = parseWireRequest({ id: 7, request });
      expect(envelope?.id, `request kind ${request.kind}`).toBe(7);
      expect(envelope?.request.kind, `request kind ${request.kind}`).toBe(request.kind);
    }
  });

  it('rejects an envelope with no id, because its reply cannot be routed', () => {
    expect(parseWireRequest({ request: { kind: 'list' } })).toBeUndefined();
    expect(parseWireRequest({ id: 'seven', request: { kind: 'list' } })).toBeUndefined();
    expect(parseWireRequest({ id: -1, request: { kind: 'list' } })).toBeUndefined();
  });

  it('rejects an envelope whose request is malformed', () => {
    expect(parseWireRequest({ id: 1, request: { kind: 'open' } })).toBeUndefined();
  });
});

describe('response envelope round-trip', () => {
  it('accepts a success envelope for every result kind and preserves the id', () => {
    for (const result of RESULTS) {
      const reply = parseWireResponse({ id: 3, response: ioOk(result) });
      expect(reply?.id, `result kind ${result.kind}`).toBe(3);
      expect(reply?.response.ok, `result kind ${result.kind}`).toBe(true);
    }
  });

  it('accepts a failure envelope and keeps the typed code', () => {
    const reply = parseWireResponse({ id: 4, response: ioErr('STORAGE_QUOTA_EXCEEDED', 'full') });
    expect(reply?.id).toBe(4);
    if (reply === undefined || reply.response.ok) {
      throw new Error('expected a failure reply');
    }
    expect(reply.response.error.code).toBe('STORAGE_QUOTA_EXCEEDED');
  });

  it('rejects a bare response with no id, the defect the e2e run found', () => {
    // Exactly what the worker used to post: no envelope, so the client hangs.
    expect(parseWireResponse(ioOk({ kind: 'close' }))).toBeUndefined();
  });

  it('rejects a reply whose result kind is missing or unknown', () => {
    // These are deliberately *untyped* wire objects: the parser receives raw
    // message data, so the test must feed it the same unvalidated shape a
    // broken worker could send, without a cast to satisfy the type checker.
    expect(parseWireResponse({ id: 1, response: { ok: true, result: {} } })).toBeUndefined();
    expect(
      parseWireResponse({ id: 1, response: { ok: true, result: { kind: 'teleport' } } }),
    ).toBeUndefined();
  });

  it('rejects a failure with an unknown storage code', () => {
    expect(
      parseWireResponse({ id: 1, response: { ok: false, error: { code: 'NOPE', detail: 'x' } } }),
    ).toBeUndefined();
  });
});

describe('request parser parity', () => {
  it('accepts every request the client can construct', () => {
    for (const request of REQUESTS) {
      expect(parseIoRequest(request)?.kind, `request kind ${request.kind}`).toBe(request.kind);
    }
  });
});
