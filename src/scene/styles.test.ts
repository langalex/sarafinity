import { describe, expect, it } from 'vite-plus/test';
import type { StyleId } from './types.ts';
import { DEFAULT_STYLE_ID, StyleTable, type StyleSpec } from './styles.ts';

const INK: StyleSpec = {
  colorHex: '#1A1A1A',
  opacity: 1,
  widthWorld: 2,
  blend: 'source-over',
  preset: 'ink',
};

describe('StyleTable.intern', () => {
  it('returns an id for a new style', () => {
    const table = new StyleTable();
    expect(table.intern(INK)).toBe(1);
  });

  it('returns the same id for an identical style, so the table stays small', () => {
    const table = new StyleTable();
    expect(table.intern(INK)).toBe(table.intern({ ...INK }));
  });

  it('returns distinct ids for styles differing in any one field', () => {
    const table = new StyleTable();
    const base = table.intern(INK);
    expect(table.intern({ ...INK, colorHex: '#2B6CB0' })).not.toBe(base);
    expect(table.intern({ ...INK, opacity: 0.5 })).not.toBe(base);
    expect(table.intern({ ...INK, widthWorld: 4 })).not.toBe(base);
    expect(table.intern({ ...INK, blend: 'multiply' })).not.toBe(base);
  });

  it('does not dedupe styles that differ only in case or spacing of the hex', () => {
    // The hex is stored verbatim: normalizing here would silently rewrite
    // artwork on a future palette edit. Callers pass canonical lowercase hex.
    const table = new StyleTable();
    const lower = table.intern({ ...INK, colorHex: '#2b6cb0' });
    const upper = table.intern({ ...INK, colorHex: '#2B6CB0' });
    expect(lower).not.toBe(upper);
  });

  it('rejects an opacity outside [0, 1]', () => {
    const table = new StyleTable();
    expect(() => table.intern({ ...INK, opacity: 1.5 })).toThrow(RangeError);
    expect(() => table.intern({ ...INK, opacity: -0.1 })).toThrow(RangeError);
  });

  it('rejects a non-positive width', () => {
    const table = new StyleTable();
    expect(() => table.intern({ ...INK, widthWorld: 0 })).toThrow(RangeError);
    expect(() => table.intern({ ...INK, widthWorld: Number.NaN })).toThrow(RangeError);
  });

  it('rejects a hex that is not #rrggbb, because the PDF path parses it', () => {
    const table = new StyleTable();
    expect(() => table.intern({ ...INK, colorHex: 'red' })).toThrow(RangeError);
    expect(() => table.intern({ ...INK, colorHex: '#fff' })).toThrow(RangeError);
    expect(() => table.intern({ ...INK, colorHex: '#GGGGGG' })).toThrow(RangeError);
  });

  it('rejects a duplicate id when a loaded document supplies its own table', () => {
    const table = new StyleTable();
    const id = table.intern(INK);
    expect(() => table.define(id as StyleId, { ...INK, widthWorld: 3 })).toThrow(/already/);
  });
});

describe('StyleTable.get', () => {
  it('returns the style that was interned', () => {
    const table = new StyleTable();
    const id = table.intern(INK);
    expect(table.get(id)).toEqual(INK);
  });

  it('returns undefined for an id that was never interned', () => {
    expect(new StyleTable().get(999)).toBeUndefined();
  });

  it('preserves the interned style object identity, so callers need not copy', () => {
    const table = new StyleTable();
    const id = table.intern(INK);
    expect(table.get(id)).toBe(table.get(id));
  });
});

describe('StyleTable.define', () => {
  it('accepts a gap-free sequence from a loaded document', () => {
    const table = new StyleTable();
    expect(() => table.define(1, INK)).not.toThrow();
    expect(table.size()).toBe(1);
  });

  it('rejects a style id that would leave a hole in the table', () => {
    const table = new StyleTable();
    expect(() => table.define(3, INK)).toThrow(RangeError);
  });
});

describe('DEFAULT_STYLE_ID', () => {
  it('is the first id the table hands out', () => {
    const table = new StyleTable();
    expect(table.intern(INK)).toBe(DEFAULT_STYLE_ID);
  });
});

describe('StyleTable.adopt', () => {
  const BLUE: StyleSpec = {
    colorHex: '#2B6CB0',
    opacity: 0.4,
    widthWorld: 12,
    blend: 'multiply',
    preset: 'marker',
  };

  it('replaces the table so row i is id i, as the manifest stores it', () => {
    const table = new StyleTable();
    // A boot-time row the document does not share must not survive adoption and
    // shift the document's ids by one.
    table.intern(INK);
    table.adopt([INK, BLUE]);
    expect(table.size()).toBe(2);
    expect(table.get(1)?.colorHex).toBe('#1A1A1A');
    expect(table.get(2)?.colorHex).toBe('#2B6CB0');
  });

  it('adopts an empty table for a document with no styles', () => {
    const table = new StyleTable();
    table.intern(INK);
    table.adopt([]);
    expect(table.size()).toBe(0);
    expect(table.get(1)).toBeUndefined();
  });

  it('re-interns adopted rows, so interning the same value returns its id', () => {
    const table = new StyleTable();
    table.adopt([INK]);
    expect(table.intern({ ...INK })).toBe(1);
    expect(table.size()).toBe(1);
  });

  it('leaves the table unchanged when a row is invalid', () => {
    const table = new StyleTable();
    table.intern(INK);
    expect(() => table.adopt([INK, { ...BLUE, opacity: 2 }])).toThrow(RangeError);
    // The failed batch must not half-adopt: the boot row is still resolvable.
    expect(table.size()).toBe(1);
    expect(table.get(1)?.colorHex).toBe('#1A1A1A');
  });
});

describe('StyleTable.toSpecs', () => {
  it('returns the rows in id order as a detached snapshot', () => {
    const table = new StyleTable();
    table.intern(INK);
    const specs = table.toSpecs();
    expect(specs.map((spec) => spec.colorHex)).toEqual(['#1A1A1A']);
    // A snapshot, not a view: a later intern cannot mutate what a caller holds.
    table.intern({ ...INK, colorHex: '#C53030' });
    expect(specs).toHaveLength(1);
  });
});
