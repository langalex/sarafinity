/**
 * The main-thread ↔ I/O worker protocol (plan §9.4, M4-4).
 *
 * Two hard rules from AGENTS.md:
 *
 * - **Discriminated unions with runtime validators.** Both sides import these
 *   types, and every message is validated before it is acted on. A worker is a
 *   trust boundary like a file: a malformed message must become a typed failure,
 *   not an exception inside the worker.
 * - **Workers never throw across the boundary.** Every request resolves to a
 *   `Response` that is either `{ ok: true, … }` or `{ ok: false, code, detail }`.
 *
 * The protocol is deliberately tiny. It models the operations the plan names for
 * `io.worker.ts` — create/open, read a range, append, flush, truncate, close —
 * plus the storage-persistence request and a quota query. Nothing here knows
 * what a container is; the worker moves bytes and the format layer interprets
 * them on the main thread.
 *
 * Validation is a table of per-kind readers rather than one switch: adding a
 * request kind is one table entry, and each reader is small enough to read at a
 * glance (AGENTS.md §6).
 */

import type { StorageErrorCode } from '../format/errors.ts';

/** A document's name within the app's OPFS directory. */
export interface DocumentRef {
  /** A stable, filesystem-safe name; the app derives it from the document id. */
  readonly name: string;
}

/** Requests the main thread sends. */
export type IoRequest =
  | { readonly kind: 'open'; readonly document: DocumentRef }
  | {
      readonly kind: 'read';
      readonly document: DocumentRef;
      readonly offset: number;
      readonly length: number;
    }
  | { readonly kind: 'append'; readonly document: DocumentRef; readonly bytes: ArrayBuffer }
  | {
      readonly kind: 'write-at';
      readonly document: DocumentRef;
      readonly offset: number;
      readonly bytes: ArrayBuffer;
    }
  | { readonly kind: 'truncate'; readonly document: DocumentRef; readonly length: number }
  | { readonly kind: 'close'; readonly document: DocumentRef }
  | { readonly kind: 'exists'; readonly document: DocumentRef }
  | { readonly kind: 'delete'; readonly document: DocumentRef }
  | { readonly kind: 'list' }
  | { readonly kind: 'persist' }
  | { readonly kind: 'estimate' };

/** A successful response's payload, tagged by the request it answers. */
export type IoSuccess =
  | { readonly kind: 'open'; readonly sizeBytes: number }
  | { readonly kind: 'read'; readonly bytes: ArrayBuffer }
  | { readonly kind: 'append'; readonly sizeBytes: number }
  | { readonly kind: 'write-at'; readonly sizeBytes: number }
  | { readonly kind: 'truncate'; readonly sizeBytes: number }
  | { readonly kind: 'close' }
  | { readonly kind: 'exists'; readonly exists: boolean }
  | { readonly kind: 'delete' }
  | { readonly kind: 'list'; readonly names: readonly string[] }
  | { readonly kind: 'persist'; readonly persisted: boolean }
  | { readonly kind: 'estimate'; readonly usageBytes: number; readonly quotaBytes: number };

/** Why a request failed: a typed code plus a log-only detail string. */
export interface IoFailure {
  readonly code: StorageErrorCode;
  readonly detail: string;
}

/** Every response. */
export type IoResponse =
  | { readonly ok: true; readonly result: IoSuccess }
  | { readonly ok: false; readonly error: IoFailure };

/** A request field that needs no payload beyond the document name. */
type DocumentOnlyKind = 'open' | 'close' | 'exists' | 'delete';

/** A per-kind reader: validated fields in, request or `undefined` out. */
type RequestReader = (value: Record<string, unknown>) => IoRequest | undefined;

/**
 * A lookup table keyed by an untrusted string.
 *
 * A `Map`, not an object literal. An object literal inherits `Object.prototype`,
 * so `table['constructor']` or `table['hasOwnProperty']` resolves to an
 * inherited function and calling it runs that function with the untrusted record
 * as an argument — a real dispatch bug, not a theoretical one: with a plain
 * literal, `kind: 'constructor'` returned a bogus request and
 * `kind: 'hasOwnProperty'` threw. `Object.create(null)` closed the runtime hole,
 * but a static analyzer cannot always see through it and the real fix is to use a
 * container with *no* prototype: `Map.get` on an arbitrary key can only ever
 * return a value that was put there.
 */
type LookupTable<T> = ReadonlyMap<string, T>;

/**
 * Builds a marker-free lookup of the given entries.
 *
 * @param entries - The keyed entries.
 * @returns A `Map` holding exactly those entries.
 */
function lookupTable<T>(entries: ReadonlyArray<readonly [string, T]>): LookupTable<T> {
  return new Map(entries);
}

/**
 * Validates an untrusted request.
 *
 * @param value - Whatever arrived in a message.
 * @returns The request, or `undefined` when it is not a well-formed request.
 */
export function parseIoRequest(value: unknown): IoRequest | undefined {
  if (typeof value !== 'object' || value === null) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return undefined;
  }
  const record: Record<string, unknown> = { ...value };
  const kind = record['kind'];
  // Narrows the untrusted string to the closed set of request kinds, so only a
  // name this file defines can reach a reader.
  if (!isRequestKind(kind)) {
    return undefined;
  }
  // `?.` rather than a truthiness check: the lookup returns a function or
  // undefined, and calling anything but this module's reader is impossible.
  return READERS.get(kind)?.(record);
}

/** The closed set of request kinds, as owned keys. */
const REQUEST_KINDS: LookupTable<true> = lookupTable<true>([
  ['open', true],
  ['close', true],
  ['exists', true],
  ['delete', true],
  ['read', true],
  ['append', true],
  ['write-at', true],
  ['truncate', true],
  ['list', true],
  ['persist', true],
  ['estimate', true],
]);

/**
 * Narrows an untrusted value to a request kind.
 *
 * This is a `Map.has` check, not a property access, so a name like
 * `constructor` cannot match: the lookup has no prototype to inherit from.
 *
 * @param value - The untrusted candidate.
 * @returns True when it is one of the request kinds this module defines.
 */
function isRequestKind(value: unknown): value is IoRequest['kind'] {
  return typeof value === 'string' && REQUEST_KINDS.has(value);
}

/** Reads a document ref, or `undefined` when it is malformed. */
function readDocument(value: Record<string, unknown>): DocumentRef | undefined {
  const document = value['document'];
  if (typeof document !== 'object' || document === null) {
    return undefined;
  }
  const record: Record<string, unknown> = { ...document };
  const name = record['name'];
  if (typeof name !== 'string' || name.length === 0) {
    return undefined;
  }
  return { name };
}

/** Reads a finite non-negative integer field, or `undefined`. */
function readCount(value: Record<string, unknown>, key: string): number | undefined {
  const field = value[key];
  if (typeof field !== 'number' || !Number.isInteger(field) || field < 0) {
    return undefined;
  }
  return field;
}

/** Reads an `ArrayBuffer` field, or `undefined`. */
function readBuffer(value: Record<string, unknown>): ArrayBuffer | undefined {
  const field = value['bytes'];
  return field instanceof ArrayBuffer ? field : undefined;
}

/** Builds a document-only request reader for one kind. */
function documentOnly(kind: DocumentOnlyKind): RequestReader {
  return (value) => {
    const document = readDocument(value);
    return document === undefined ? undefined : { kind, document };
  };
}

/** Reads a `read` request. */
const readRange: RequestReader = (value) => {
  const document = readDocument(value);
  const offset = readCount(value, 'offset');
  const length = readCount(value, 'length');
  if (document === undefined || offset === undefined || length === undefined) {
    return undefined;
  }
  return { kind: 'read', document, offset, length };
};

/** Reads an `append` request. */
const readAppend: RequestReader = (value) => {
  const document = readDocument(value);
  const bytes = readBuffer(value);
  if (document === undefined || bytes === undefined) {
    return undefined;
  }
  return { kind: 'append', document, bytes };
};

/** Reads a `write-at` request. */
const readWriteAt: RequestReader = (value) => {
  const document = readDocument(value);
  const bytes = readBuffer(value);
  const offset = readCount(value, 'offset');
  if (document === undefined || bytes === undefined || offset === undefined) {
    return undefined;
  }
  return { kind: 'write-at', document, offset, bytes };
};

/** Reads a `truncate` request. */
const readTruncate: RequestReader = (value) => {
  const document = readDocument(value);
  const length = readCount(value, 'length');
  return document === undefined || length === undefined
    ? undefined
    : { kind: 'truncate', document, length };
};

/** Reads a payload-free request. */
function payloadFree<T extends 'list' | 'persist' | 'estimate'>(kind: T): RequestReader {
  return () => ({ kind });
}

/**
 * The request readers, by kind. Prototype-free: see {@link LookupTable} — a
 * plain literal would let `kind: 'constructor'` dispatch to `Object`.
 */
const READERS: LookupTable<RequestReader> = lookupTable([
  ['open', documentOnly('open')],
  ['close', documentOnly('close')],
  ['exists', documentOnly('exists')],
  ['delete', documentOnly('delete')],
  ['read', readRange],
  ['append', readAppend],
  ['write-at', readWriteAt],
  ['truncate', readTruncate],
  ['list', payloadFree('list')],
  ['persist', payloadFree('persist')],
  ['estimate', payloadFree('estimate')],
]);

/**
 * Builds a success response.
 *
 * @param result - The payload matching the request.
 * @returns The response.
 */
export function ioOk(result: IoSuccess): IoResponse {
  return { ok: true, result };
}

/**
 * Builds a failure response.
 *
 * @param code - The typed failure code.
 * @param detail - Log-only context; never shown raw to a user.
 * @returns The response.
 */
export function ioErr(code: StorageErrorCode, detail: string): IoResponse {
  return { ok: false, error: { code, detail } };
}

/** A request envelope: the caller's id and the request it must echo back. */
export interface WireRequest {
  readonly id: number;
  readonly request: IoRequest;
}

/** A reply with its request id, as it travels on the wire. */
export interface WireResponse {
  readonly id: number;
  readonly response: IoResponse;
}

/**
 * Validates an untrusted request envelope from the main thread.
 *
 * The worker must answer under the same id the caller sent, or the reply cannot
 * be routed; a message without a usable id is refused rather than answered with
 * an unroutable reply.
 *
 * @param value - The `message` event's data.
 * @returns The id and request, or `undefined` when the envelope is malformed.
 */
export function parseWireRequest(value: unknown): WireRequest | undefined {
  const record = asRecord(value);
  if (record === undefined) {
    return undefined;
  }
  const id = record['id'];
  if (typeof id !== 'number' || !Number.isInteger(id) || id < 0) {
    return undefined;
  }
  const request = parseIoRequest(record['request']);
  return request === undefined ? undefined : { id, request };
}

/**
 * Validates an untrusted reply from the worker.
 *
 * A worker is trusted as much as a file is — which is to say, not at all by the
 * compiler. The client must not resolve a request with a payload it never
 * checked, so the success branch is validated against the same union the worker
 * builds. A malformed reply is dropped (returns `undefined`), never cast.
 *
 * @param value - The `message` event's data.
 * @returns The reply, or `undefined` when it is malformed.
 */
export function parseWireResponse(value: unknown): WireResponse | undefined {
  const record = asRecord(value);
  if (record === undefined) {
    return undefined;
  }
  const id = record['id'];
  const response = asRecord(record['response']);
  if (typeof id !== 'number' || !Number.isInteger(id) || response === undefined) {
    return undefined;
  }
  if (response['ok'] === true) {
    const result = parseSuccess(asRecord(response['result']));
    return result === undefined ? undefined : { id, response: { ok: true, result } };
  }
  const failure = parseFailure(response);
  return failure === undefined ? undefined : { id, response: failure };
}

/** Validates a success payload against its kind tag. */
function parseSuccess(result: Record<string, unknown> | undefined): IoSuccess | undefined {
  if (result === undefined) {
    return undefined;
  }
  const kind = result['kind'];
  if (!isResultKind(kind)) {
    return undefined;
  }
  return SUCCESS_VALIDATORS.get(kind)?.(result);
}

/** The closed set of success-result kinds, as owned keys. */
const RESULT_KINDS: LookupTable<true> = lookupTable<true>([
  ['open', true],
  ['append', true],
  ['write-at', true],
  ['truncate', true],
  ['read', true],
  ['close', true],
  ['exists', true],
  ['delete', true],
  ['list', true],
  ['persist', true],
  ['estimate', true],
]);

/**
 * Narrows an untrusted value to a result kind.
 *
 * @param value - The untrusted candidate.
 * @returns True when it is one of the result kinds this module defines.
 */
function isResultKind(value: unknown): value is IoSuccess['kind'] {
  return typeof value === 'string' && RESULT_KINDS.has(value);
}

/** Validates the failure branch. */
function parseFailure(response: Record<string, unknown>): IoResponse | undefined {
  const error = asRecord(response['error']);
  if (error === undefined) {
    return undefined;
  }
  const code = error['code'];
  const detail = error['detail'];
  if (!isStorageErrorCode(code) || typeof detail !== 'string') {
    return undefined;
  }
  return { ok: false, error: { code, detail } };
}

/** Reads a value as a plain record, or `undefined`. */
function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined;
  }
  return { ...value };
}

/** The storage codes a reply may name. */
const STORAGE_CODES: ReadonlySet<string> = new Set<StorageErrorCode>([
  'STORAGE_UNAVAILABLE',
  'STORAGE_NOT_FOUND',
  'STORAGE_PERMISSION_DENIED',
  'STORAGE_QUOTA_EXCEEDED',
  'STORAGE_IO_FAILED',
  'STORAGE_LOCKED',
]);

/** Narrows a string to a storage error code. */
function isStorageErrorCode(value: unknown): value is StorageErrorCode {
  return typeof value === 'string' && STORAGE_CODES.has(value);
}

/** True for a finite number. */
function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** One success-payload validator. */
type SuccessValidator = (payload: Record<string, unknown>) => IoSuccess | undefined;

/**
 * Validators keyed by the payload's kind tag. Prototype-free for the same
 * reason as {@link READERS}: the kind tag is untrusted worker data.
 */
const SUCCESS_VALIDATORS: LookupTable<SuccessValidator> = lookupTable<SuccessValidator>([
  ['open', (payload) => sizeSuccess(payload, 'open')],
  ['append', (payload) => sizeSuccess(payload, 'append')],
  ['write-at', (payload) => sizeSuccess(payload, 'write-at')],
  ['truncate', (payload) => sizeSuccess(payload, 'truncate')],
  [
    'read',
    (payload) =>
      payload['bytes'] instanceof ArrayBuffer
        ? { kind: 'read', bytes: payload['bytes'] }
        : undefined,
  ],
  // A bare `{ kind: 'close' }` widens to `IoSuccess` in an array literal and no
  // longer matches the validator's return type; naming the shape keeps it exact.
  ['close', (): IoSuccess => ({ kind: 'close' })],
  [
    'exists',
    (payload) =>
      typeof payload['exists'] === 'boolean'
        ? { kind: 'exists', exists: payload['exists'] }
        : undefined,
  ],
  ['delete', (): IoSuccess => ({ kind: 'delete' })],
  [
    'list',
    (payload) => {
      const names = payload['names'];
      if (
        !Array.isArray(names) ||
        !names.every((name): name is string => typeof name === 'string')
      ) {
        return undefined;
      }
      return { kind: 'list', names };
    },
  ],
  [
    'persist',
    (payload) =>
      typeof payload['persisted'] === 'boolean'
        ? { kind: 'persist', persisted: payload['persisted'] }
        : undefined,
  ],
  [
    'estimate',
    (payload) =>
      isNumber(payload['usageBytes']) && isNumber(payload['quotaBytes'])
        ? { kind: 'estimate', usageBytes: payload['usageBytes'], quotaBytes: payload['quotaBytes'] }
        : undefined,
  ],
]);

/** Builds one of the size-carrying success payloads. */
function sizeSuccess(
  payload: Record<string, unknown>,
  kind: 'open' | 'append' | 'write-at' | 'truncate',
): IoSuccess | undefined {
  const sizeBytes = payload['sizeBytes'];
  return isNumber(sizeBytes) ? { kind, sizeBytes } : undefined;
}
