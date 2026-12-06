import { describe, expect, it } from 'vite-plus/test';
import { createDocumentIdFactory, documentFileName } from './document-id.ts';

describe('createDocumentIdFactory', () => {
  it('mints a Crockford base32 id suitable as a file name', () => {
    const mint = createDocumentIdFactory({ clock: () => 1_469_918_176_385, random: () => 0 });
    expect(mint()).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  });

  it('mints distinct ids within one millisecond', () => {
    const mint = createDocumentIdFactory({ clock: () => 5_000 });
    const first = mint();
    const second = mint();
    expect(first < second).toBe(true);
  });

  it('derives a .srfn file name from the id', () => {
    expect(documentFileName('01ARZ3NDEKTSV4RRFFQ69G5FAV')).toBe('01ARZ3NDEKTSV4RRFFQ69G5FAV.srfn');
  });
});
