import { describe, expect, it } from 'vite-plus/test';
import {
  CATALOG_VERSION,
  EMPTY_CATALOG,
  parseCatalog,
  removeCatalogEntry,
  serializeCatalog,
  sortCatalogEntries,
  upsertCatalogEntry,
  type CatalogData,
  type CatalogEntry,
} from './catalog.ts';

function entry(overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    id: 'doc-a',
    name: 'doc-a.srfn',
    createdAtMs: 1_000,
    lastAccessedAtMs: 2_000,
    previewDataUrl: null,
    ...overrides,
  };
}

function bytesOf(value: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(value));
}

describe('parseCatalog', () => {
  it('round-trips a serialized catalog', () => {
    const data: CatalogData = {
      version: CATALOG_VERSION,
      documents: [
        entry({ previewDataUrl: 'data:image/jpeg;base64,AAAA' }),
        entry({ id: 'doc-b', name: 'doc-b.srfn' }),
      ],
    };
    expect(parseCatalog(serializeCatalog(data))).toEqual(data);
  });

  it('rejects empty bytes', () => {
    expect(parseCatalog(new Uint8Array(0))).toBeUndefined();
  });

  it('ignores a legacy title field', () => {
    const parsed = parseCatalog(
      bytesOf({
        version: CATALOG_VERSION,
        documents: [
          {
            id: 'doc-a',
            name: 'doc-a.srfn',
            title: 'Old title',
            createdAtMs: 1_000,
            lastAccessedAtMs: 2_000,
            previewDataUrl: null,
          },
        ],
      }),
    );
    expect(parsed?.documents[0]).toEqual({
      id: 'doc-a',
      name: 'doc-a.srfn',
      createdAtMs: 1_000,
      lastAccessedAtMs: 2_000,
      previewDataUrl: null,
    });
  });

  it('does not serialize a title field', () => {
    const text = new TextDecoder().decode(serializeCatalog(EMPTY_CATALOG));
    expect(text).not.toContain('"title"');
  });

  it('rejects invalid UTF-8 without throwing', () => {
    expect(parseCatalog(new Uint8Array([0xc3, 0x28]))).toBeUndefined();
  });

  it('rejects JSON that is not an object', () => {
    expect(parseCatalog(bytesOf([1, 2, 3]))).toBeUndefined();
    expect(parseCatalog(bytesOf('catalog'))).toBeUndefined();
  });

  it('rejects a catalog from another version', () => {
    expect(parseCatalog(bytesOf({ version: 99, documents: [] }))).toBeUndefined();
  });

  it('rejects a catalog whose documents field is not an array', () => {
    expect(parseCatalog(bytesOf({ version: CATALOG_VERSION, documents: {} }))).toBeUndefined();
  });

  it('drops malformed entries but keeps their valid siblings', () => {
    const parsed = parseCatalog(
      bytesOf({
        version: CATALOG_VERSION,
        documents: [
          entry({ id: 'good' }),
          entry({ id: '', name: 'empty-id.srfn' }),
          entry({ id: 'bad-time', createdAtMs: -1 }),
          entry({ id: 'out-of-range', createdAtMs: 8_640_000_000_000_001 }),
          entry({ id: 'bad-preview', previewDataUrl: 'javascript:alert(1)' }),
          entry({ id: 'also-good', name: 'also-good.srfn' }),
        ],
      }),
    );
    expect(parsed?.documents.map((item) => item.id)).toEqual(['good', 'also-good']);
  });

  it('keeps only the first entry for a duplicate id or file name', () => {
    const parsed = parseCatalog(
      bytesOf({
        version: CATALOG_VERSION,
        documents: [
          entry({ id: 'one', name: 'same.srfn' }),
          entry({ id: 'one', name: 'other.srfn' }),
          entry({ id: 'two', name: 'same.srfn' }),
        ],
      }),
    );
    expect(parsed?.documents.map((item) => item.id)).toEqual(['one']);
  });

  it('accepts a null preview and rejects an oversized one', () => {
    const parsed = parseCatalog(
      bytesOf({
        version: CATALOG_VERSION,
        documents: [
          entry({ id: 'null-preview', previewDataUrl: null }),
          entry({
            id: 'huge-preview',
            name: 'huge.srfn',
            previewDataUrl: `data:image/jpeg;base64,${'A'.repeat(1_500_001)}`,
          }),
        ],
      }),
    );
    expect(parsed?.documents.map((item) => item.id)).toEqual(['null-preview']);
  });
});

describe('sortCatalogEntries', () => {
  it('orders by last access, newest first', () => {
    const sorted = sortCatalogEntries([
      entry({ id: 'old', lastAccessedAtMs: 10 }),
      entry({ id: 'new', lastAccessedAtMs: 30 }),
      entry({ id: 'middle', lastAccessedAtMs: 20 }),
    ]);
    expect(sorted.map((item) => item.id)).toEqual(['new', 'middle', 'old']);
  });

  it('breaks a last-access tie on creation time, then id', () => {
    const sorted = sortCatalogEntries([
      entry({ id: 'b', createdAtMs: 5, lastAccessedAtMs: 10 }),
      entry({ id: 'a', createdAtMs: 5, lastAccessedAtMs: 10 }),
      entry({ id: 'newer', createdAtMs: 9, lastAccessedAtMs: 10 }),
    ]);
    expect(sorted.map((item) => item.id)).toEqual(['newer', 'a', 'b']);
  });

  it('does not mutate its input', () => {
    const entries = [entry({ id: 'first', lastAccessedAtMs: 1 }), entry({ id: 'second' })];
    sortCatalogEntries(entries);
    expect(entries.map((item) => item.id)).toEqual(['first', 'second']);
  });
});

describe('upsertCatalogEntry', () => {
  it('replaces an entry with the same id', () => {
    const updated = upsertCatalogEntry(EMPTY_CATALOG, entry({ id: 'same', name: 'first.srfn' }));
    const replaced = upsertCatalogEntry(updated, entry({ id: 'same', name: 'replaced.srfn' }));
    expect(replaced.documents).toHaveLength(1);
    expect(replaced.documents[0]?.name).toBe('replaced.srfn');
  });

  it('replaces an entry that names the same file under a different id', () => {
    const updated = upsertCatalogEntry(EMPTY_CATALOG, entry({ id: 'old-id' }));
    const replaced = upsertCatalogEntry(updated, entry({ id: 'new-id' }));
    expect(replaced.documents.map((item) => item.id)).toEqual(['new-id']);
  });
});

describe('removeCatalogEntry', () => {
  it('removes only the named entry', () => {
    const first = upsertCatalogEntry(EMPTY_CATALOG, entry({ id: 'a', name: 'a.srfn' }));
    const both = upsertCatalogEntry(first, entry({ id: 'b', name: 'b.srfn' }));
    const removed = removeCatalogEntry(both, 'a');
    expect(removed.documents.map((item) => item.id)).toEqual(['b']);
  });

  it('is a no-op for an id that is not present', () => {
    const data = upsertCatalogEntry(EMPTY_CATALOG, entry());
    expect(removeCatalogEntry(data, 'missing')).toEqual(data);
  });
});
