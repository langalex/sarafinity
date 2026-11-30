import { describe, expect, it } from 'vite-plus/test';
import { ioErr, ioOk, parseIoRequest } from './protocol.ts';

describe('parseIoRequest', () => {
  it('accepts an open request', () => {
    expect(parseIoRequest({ kind: 'open', document: { name: 'doc.srfn' } })).toEqual({
      kind: 'open',
      document: { name: 'doc.srfn' },
    });
  });

  it('rejects an open request without a document name', () => {
    expect(parseIoRequest({ kind: 'open', document: {} })).toBeUndefined();
    expect(parseIoRequest({ kind: 'open' })).toBeUndefined();
  });

  it('accepts a read request with non-negative integers', () => {
    expect(
      parseIoRequest({ kind: 'read', document: { name: 'd' }, offset: 10, length: 64 }),
    ).toEqual({ kind: 'read', document: { name: 'd' }, offset: 10, length: 64 });
  });

  it('rejects a read with a negative or fractional range', () => {
    const base = { kind: 'read', document: { name: 'd' } };
    expect(parseIoRequest({ ...base, offset: -1, length: 4 })).toBeUndefined();
    expect(parseIoRequest({ ...base, offset: 0, length: 1.5 })).toBeUndefined();
  });

  it('accepts an append carrying an ArrayBuffer', () => {
    const bytes = new ArrayBuffer(4);
    const request = parseIoRequest({ kind: 'append', document: { name: 'd' }, bytes });
    expect(request?.kind).toBe('append');
  });

  it('rejects an append whose payload is not a transferable ArrayBuffer', () => {
    expect(
      parseIoRequest({ kind: 'append', document: { name: 'd' }, bytes: [1, 2] }),
    ).toBeUndefined();
    expect(
      parseIoRequest({ kind: 'append', document: { name: 'd' }, bytes: new Uint8Array(4) }),
    ).toBeUndefined();
  });

  it('accepts a truncate request and rejects a bad length', () => {
    expect(parseIoRequest({ kind: 'truncate', document: { name: 'd' }, length: 0 })?.kind).toBe(
      'truncate',
    );
    expect(
      parseIoRequest({ kind: 'truncate', document: { name: 'd' }, length: -5 }),
    ).toBeUndefined();
  });

  it('accepts the no-payload requests', () => {
    expect(parseIoRequest({ kind: 'list' })?.kind).toBe('list');
    expect(parseIoRequest({ kind: 'persist' })?.kind).toBe('persist');
    expect(parseIoRequest({ kind: 'estimate' })?.kind).toBe('estimate');
  });

  it('rejects an unknown kind and a non-object', () => {
    expect(parseIoRequest({ kind: 'format-disk' })).toBeUndefined();
    expect(parseIoRequest('open')).toBeUndefined();
    expect(parseIoRequest(null)).toBeUndefined();
  });
});

describe('response builders', () => {
  it('builds a typed success', () => {
    expect(ioOk({ kind: 'close' })).toEqual({ ok: true, result: { kind: 'close' } });
  });

  it('builds a typed failure', () => {
    expect(ioErr('STORAGE_QUOTA_EXCEEDED', 'no space')).toEqual({
      ok: false,
      error: { code: 'STORAGE_QUOTA_EXCEEDED', detail: 'no space' },
    });
  });
});
