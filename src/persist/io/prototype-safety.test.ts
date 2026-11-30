import { describe, expect, it } from 'vite-plus/test';
import { ioOk, parseIoRequest, parseWireResponse } from './protocol.ts';

/**
 * Regression: a lookup table indexed by untrusted input must not reach
 * `Object.prototype`.
 *
 * `READERS[kind]` and `SUCCESS_VALIDATORS[kind]` are object literals, so a
 * message whose `kind` is `constructor`, `hasOwnProperty`, `toString`, or any
 * other inherited member resolves to that prototype function. It then runs with
 * the untrusted record as an argument — CodeQL's "unvalidated dynamic method
 * call" — and can throw or dispatch somewhere no request should. A plain object
 * used as a map has to be a null-prototype map or check ownership.
 *
 * TypeScript did not catch it because `Record<string, RequestReader>` claims
 * every key is a reader; the prototype chain says otherwise at runtime.
 */

/** Names that exist on `Object.prototype` and would resolve through a plain object. */
const PROTO_NAMES = [
  'constructor',
  '__proto__',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  'toString',
  'valueOf',
] as const;

describe('parseIoRequest rejects inherited property names', () => {
  for (const kind of PROTO_NAMES) {
    it(`does not dispatch a request with kind ${JSON.stringify(kind)}`, () => {
      // No throw, and no request: the name is not a real request kind.
      expect(parseIoRequest({ kind, document: { name: 'd' } })).toBeUndefined();
    });
  }

  it('does not dispatch even when a prototype member expects other arguments', () => {
    // `hasOwnProperty` and friends take a property key, not a record; a dispatch
    // would call them with the wrong shape. The parse must simply refuse.
    expect(parseIoRequest({ kind: 'hasOwnProperty', request: {} })).toBeUndefined();
  });
});

describe('parseWireResponse rejects inherited property names', () => {
  for (const kind of PROTO_NAMES) {
    it(`does not dispatch a result with kind ${JSON.stringify(kind)}`, () => {
      expect(
        parseWireResponse({ id: 1, response: { ok: true, result: { kind } } }),
      ).toBeUndefined();
    });
  }

  it('still accepts a genuine result beside the hostile names', () => {
    // The guard must not break the happy path.
    expect(parseWireResponse({ id: 1, response: ioOk({ kind: 'close' }) })?.id).toBe(1);
  });
});
