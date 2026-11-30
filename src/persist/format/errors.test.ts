import { describe, expect, it } from 'vite-plus/test';
import { FileParseError, formatFileError } from './errors.ts';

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
