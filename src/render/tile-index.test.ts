import { describe, expect, it } from 'vite-plus/test';
import { TileIndex } from './tile-index.ts';
import type { TileKey } from './tile-key.ts';

/** A tile at the deep end of the pyramid, far from the world origin. */
const DEEP: TileKey = { i: 128_000_000, j: -128_000_000, lod: 16 };

describe('TileIndex', () => {
  it('stores and returns a value by address', () => {
    const index = new TileIndex<string>();
    index.set({ i: 0, j: 0, lod: 0 }, 'origin');
    expect(index.get({ i: 0, j: 0, lod: 0 })).toBe('origin');
  });

  it('misses an address that was never stored', () => {
    const index = new TileIndex<string>();
    expect(index.get(DEEP)).toBeUndefined();
    expect(index.has(DEEP)).toBe(false);
  });

  it('keeps addresses that differ only in lod apart', () => {
    const index = new TileIndex<string>();
    index.set({ i: 1, j: 2, lod: 3 }, 'fine');
    index.set({ i: 1, j: 2, lod: 4 }, 'finer');
    expect(index.get({ i: 1, j: 2, lod: 3 })).toBe('fine');
    expect(index.get({ i: 1, j: 2, lod: 4 })).toBe('finer');
    expect(index.size()).toBe(2);
  });

  it('addresses tiles past 2^26 on an axis exactly, where a packed number key would alias', () => {
    // ADR 0012: at lod 16, a point at world 1e6 is tile 128,000,000. A single
    // 53-bit safe integer cannot hold two such indices plus the lod, so the
    // index must not round or collide here.
    const index = new TileIndex<string>();
    index.set(DEEP, 'deep');
    index.set({ i: DEEP.i + 1, j: DEEP.j - 1, lod: DEEP.lod }, 'neighbour');
    expect(index.get(DEEP)).toBe('deep');
    expect(index.get({ i: DEEP.i + 1, j: DEEP.j - 1, lod: DEEP.lod })).toBe('neighbour');
    expect(index.get({ i: DEEP.i, j: DEEP.j - 1, lod: DEEP.lod })).toBeUndefined();
    expect(index.get({ i: -DEEP.i, j: -DEEP.j, lod: DEEP.lod })).toBeUndefined();
  });

  it('replaces a value in place without growing the count', () => {
    const index = new TileIndex<string>();
    index.set(DEEP, 'old');
    index.set(DEEP, 'new');
    expect(index.get(DEEP)).toBe('new');
    expect(index.size()).toBe(1);
  });

  it('deletes one address and leaves its neighbours', () => {
    const index = new TileIndex<string>();
    index.set(DEEP, 'a');
    index.set({ i: 0, j: 0, lod: 0 }, 'b');
    expect(index.delete(DEEP)).toBe(true);
    expect(index.delete(DEEP)).toBe(false);
    expect(index.get(DEEP)).toBeUndefined();
    expect(index.get({ i: 0, j: 0, lod: 0 })).toBe('b');
    expect(index.size()).toBe(1);
  });

  it('enumerates every entry and matches the reported size', () => {
    const index = new TileIndex<number>();
    index.set({ i: -1, j: 2, lod: -3 }, 1);
    index.set({ i: 0, j: 0, lod: 0 }, 2);
    index.set(DEEP, 3);
    const seen = [...index.entries()];
    expect(seen).toHaveLength(3);
    expect(index.size()).toBe(3);
    const byAddress = new Map(
      seen.map(([tile, value]) => [`${tile.i},${tile.j},${tile.lod}`, value]),
    );
    expect(byAddress.get('-1,2,-3')).toBe(1);
    expect(byAddress.get('0,0,0')).toBe(2);
    expect(byAddress.get(`${DEEP.i},${DEEP.j},${DEEP.lod}`)).toBe(3);
  });

  it('clears every entry', () => {
    const index = new TileIndex<number>();
    index.set(DEEP, 1);
    index.clear();
    expect(index.size()).toBe(0);
    expect(index.get(DEEP)).toBeUndefined();
  });
});
