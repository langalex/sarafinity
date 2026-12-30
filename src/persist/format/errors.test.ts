import { describe, expect, it } from 'vite-plus/test';
import {
  FileParseError,
  StorageAccessError,
  formatFileError,
  formatSaveError,
  toSaveFailure,
} from './errors.ts';

describe('FileParseError', () => {
  it('carries a typed code and a detail string', () => {
    const error = new FileParseError('FILE_TRUNCATED', 'wanted 4 bytes');
    expect(error.code).toBe('FILE_TRUNCATED');
    expect(error.detail).toBe('wanted 4 bytes');
    expect(error).toBeInstanceOf(Error);
  });

  it('names the code in its message so a log is greppable', () => {
    const error = new FileParseError('FILE_BAD_MAGIC', 'got "NOPE"');
    expect(error.message).toContain('FILE_BAD_MAGIC');
    expect(error.message).toContain('got "NOPE"');
  });
});

describe('formatFileError', () => {
  it('names the document and tells the user which format it opens', () => {
    const message = formatFileError('notes.srfn', 'FILE_BAD_MAGIC', 'wrong magic');
    expect(message).toContain('notes.srfn');
    expect(message).toContain('.srfn');
    expect(message).toMatch(/not a Sarafinity document/i);
  });

  it('says what to do next for an unsupported future version', () => {
    const message = formatFileError('drawing.srfn', 'UNSUPPORTED_VERSION', 'version 9');
    expect(message).toMatch(/newer version/i);
    expect(message).toMatch(/update/i);
  });

  it('offers a recovery path for a corrupt file', () => {
    const message = formatFileError('broken.srfn', 'FILE_CORRUPT_INDEX', 'crc mismatch');
    expect(message).toMatch(/corrupt/i);
    expect(message).toMatch(/recover/i);
  });

  it('falls back to a generic actionable message for an unmapped code', () => {
    const message = formatFileError('x.srfn', 'FILE_BAD_FIELD', 'bad length');
    expect(message).toContain('x.srfn');
  });
});

/** Every save code the app can surface, so the table is checked exhaustively. */
const SAVE_CODES = [
  'STORAGE_UNAVAILABLE',
  'STORAGE_NOT_FOUND',
  'STORAGE_PERMISSION_DENIED',
  'STORAGE_QUOTA_EXCEEDED',
  'STORAGE_IO_FAILED',
  'STORAGE_LOCKED',
  'PERSIST_ENCODE_FAILED',
] as const;

describe('formatSaveError', () => {
  it('says the work is still on screen when an append fails', () => {
    const message = formatSaveError('STORAGE_IO_FAILED');
    expect(message).toMatch(/not saved/i);
    expect(message).toMatch(/on screen/i);
  });

  it('names the next action for a full device', () => {
    const message = formatSaveError('STORAGE_QUOTA_EXCEEDED');
    expect(message).toMatch(/not saved/i);
    expect(message).toMatch(/space/i);
  });

  it('never repeats raw platform text, which a user cannot act on', () => {
    for (const code of SAVE_CODES) {
      expect(formatSaveError(code)).not.toContain('{detail}');
    }
  });

  it('gives every failure its own sentence, so the banner is never ambiguous', () => {
    const messages = SAVE_CODES.map((code) => formatSaveError(code));
    expect(new Set(messages).size).toBe(SAVE_CODES.length);
  });
});

describe('toSaveFailure', () => {
  it('keeps the typed code of a storage failure', () => {
    const failure = toSaveFailure(new StorageAccessError('STORAGE_QUOTA_EXCEEDED', 'disk full'));
    expect(failure).toEqual({ code: 'STORAGE_QUOTA_EXCEEDED', detail: 'disk full' });
  });

  it('folds anything else into the I/O code, keeping the detail for the log', () => {
    expect(toSaveFailure(new RangeError('pen stroke: 10001 points exceeds the cap'))).toEqual({
      code: 'STORAGE_IO_FAILED',
      detail: 'pen stroke: 10001 points exceeds the cap',
    });
    expect(toSaveFailure('plain text')).toEqual({
      code: 'STORAGE_IO_FAILED',
      detail: 'plain text',
    });
  });
});
