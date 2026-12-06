import { describe, expect, it } from 'vite-plus/test';
import type { TileKey } from './tile-key.ts';
import { TileCache, tileByteSize } from './tile-cache.ts';

/** Minimal stand-in for an ImageBitmap: the cache only needs `close`. */
function fakeBitmap(): ImageBitmap & { closed: boolean } {
  const bitmap = {
    width: 512,
    height: 512,
    closed: false,
    close() {
      bitmap.closed = true;
    },
  };
  return bitmap;
}

function tile(overrides: Partial<TileKey> = {}): TileKey {
  return { i: 0, j: 0, lod: 0, ...overrides };
}

describe('tileByteSize', () => {
  it('reports 512² RGBA as 1 MB', () => {
    expect(tileByteSize(512)).toBe(1_048_576);
  });

  it('scales with the square of the edge', () => {
    expect(tileByteSize(256)).toBe(262_144);
  });
});

describe('TileCache.has', () => {
  it('reports residency without counting a hit or a miss', () => {
    const cache = new TileCache(4 * tileByteSize(512));
    cache.set(tile(), fakeBitmap());
    expect(cache.has(tile())).toBe(true);
    expect(cache.has(tile({ i: 9 }))).toBe(false);
    const stats = cache.stats();
    expect(stats.hits).toBe(0);
    expect(stats.misses).toBe(0);
  });

  it('does not promote a probed tile ahead of a genuinely used one', () => {
    // The compositor probes fallback candidates with `has`; that must not make
    // a merely-considered ancestor outrank a tile the frame actually drew.
    const cache = new TileCache(2 * tileByteSize(512));
    const used = fakeBitmap();
    const considered = fakeBitmap();
    cache.set(tile({ i: 0 }), used);
    cache.set(tile({ i: 1 }), considered);
    // `i: 0` is oldest; touch `i: 1` via `has` (must not promote it), then draw
    // `i: 0` via `get`, which should make `i: 1` the eviction victim.
    expect(cache.has(tile({ i: 1 }))).toBe(true);
    expect(cache.get(tile({ i: 0 }))).toBe(used);
    cache.set(tile({ i: 2 }), fakeBitmap());
    expect(cache.get(tile({ i: 1 }))).toBeUndefined();
  });
});

describe('TileCache', () => {
  it('stores and returns a tile', () => {
    const cache = new TileCache(4 * tileByteSize(512));
    const bitmap = fakeBitmap();
    cache.set(tile(), bitmap);
    expect(cache.get(tile())).toBe(bitmap);
  });

  it('reports a miss for an absent tile', () => {
    const cache = new TileCache(4 * tileByteSize(512));
    expect(cache.get(tile())).toBeUndefined();
  });

  it('distinguishes tiles that differ only in lod', () => {
    const cache = new TileCache(4 * tileByteSize(512));
    const lod0 = fakeBitmap();
    cache.set(tile({ lod: 0 }), lod0);
    expect(cache.get(tile({ lod: 1 }))).toBeUndefined();
    expect(cache.get(tile({ lod: 0 }))).toBe(lod0);
  });

  it('evicts the least recently used tile under pressure', () => {
    const cache = new TileCache(2 * tileByteSize(512));
    const a = fakeBitmap();
    const b = fakeBitmap();
    const c = fakeBitmap();
    cache.set(tile({ i: 0 }), a);
    cache.set(tile({ i: 1 }), b);
    // Touch `a` so `b` becomes the least recently used.
    expect(cache.get(tile({ i: 0 }))).toBe(a);
    cache.set(tile({ i: 2 }), c);

    expect(cache.get(tile({ i: 1 }))).toBeUndefined();
    expect(cache.get(tile({ i: 0 }))).toBe(a);
    expect(cache.get(tile({ i: 2 }))).toBe(c);
  });

  it('closes the evicted bitmap so GPU memory is released', () => {
    const cache = new TileCache(tileByteSize(512));
    const first = fakeBitmap();
    cache.set(tile({ i: 0 }), first);
    cache.set(tile({ i: 1 }), fakeBitmap());
    expect(first.closed).toBe(true);
  });

  it('never evicts a tile pinned for the current frame', () => {
    const cache = new TileCache(tileByteSize(512));
    const pinned = fakeBitmap();
    cache.set(tile({ i: 0 }), pinned);
    cache.pin(tile({ i: 0 }));
    cache.set(tile({ i: 1 }), fakeBitmap());
    expect(cache.get(tile({ i: 0 }))).toBe(pinned);
    expect(pinned.closed).toBe(false);
  });

  it('strictly respects the byte budget', () => {
    const cache = new TileCache(3 * tileByteSize(512));
    for (let i = 0; i < 10; i += 1) {
      cache.set(tile({ i }), fakeBitmap());
    }
    expect(cache.byteSize()).toBeLessThanOrEqual(3 * tileByteSize(512));
    expect(cache.size()).toBeLessThanOrEqual(3);
  });

  it('replaces an existing tile and closes the old bitmap', () => {
    const cache = new TileCache(4 * tileByteSize(512));
    const old = fakeBitmap();
    const fresh = fakeBitmap();
    cache.set(tile(), old);
    cache.set(tile(), fresh);
    expect(old.closed).toBe(true);
    expect(cache.get(tile())).toBe(fresh);
    expect(cache.size()).toBe(1);
  });

  it('closes every bitmap on clear', () => {
    const cache = new TileCache(4 * tileByteSize(512));
    const a = fakeBitmap();
    const b = fakeBitmap();
    cache.set(tile({ i: 0 }), a);
    cache.set(tile({ i: 1 }), b);
    cache.clear();
    expect(a.closed).toBe(true);
    expect(b.closed).toBe(true);
    expect(cache.size()).toBe(0);
    expect(cache.byteSize()).toBe(0);
  });

  it('deletes a single tile and releases it', () => {
    const cache = new TileCache(4 * tileByteSize(512));
    const bitmap = fakeBitmap();
    cache.set(tile(), bitmap);
    cache.delete(tile());
    expect(bitmap.closed).toBe(true);
    expect(cache.get(tile())).toBeUndefined();
  });

  it('drops finer tiles intersecting a dirty rect and closes them', () => {
    const cache = new TileCache(8 * tileByteSize(512));
    // A lod-0 tile at (0,0) covers [0,512)²; its lod-1 child (1,1) covers
    // [256,384)² and lies inside it.
    const fine = fakeBitmap();
    const outside = fakeBitmap();
    cache.set(tile({ i: 0, j: 0, lod: 0 }), fine);
    cache.set(tile({ i: 9, j: 9, lod: 0 }), outside);
    const dropped = cache.dropFinerThan(
      { minXWorld: 260, minYWorld: 260, maxXWorld: 300, maxYWorld: 300 },
      -1,
    );
    expect(dropped).toEqual([{ i: 0, j: 0, lod: 0 }]);
    expect(fine.closed).toBe(true);
    expect(outside.closed).toBe(false);
    expect(cache.has(tile({ i: 0, j: 0, lod: 0 }))).toBe(false);
  });

  it('keeps tiles at or coarser than the edit LOD, which the edit itself refreshes', () => {
    const cache = new TileCache(8 * tileByteSize(512));
    const same = fakeBitmap();
    const coarser = fakeBitmap();
    cache.set(tile({ i: 0, j: 0, lod: -2 }), same);
    cache.set(tile({ i: 0, j: 0, lod: -3 }), coarser);
    const dropped = cache.dropFinerThan(
      { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 },
      -2,
    );
    expect(dropped).toEqual([]);
    expect(same.closed).toBe(false);
    expect(coarser.closed).toBe(false);
  });

  it('accounts for dropped bytes so the budget stays honest', () => {
    const cache = new TileCache(8 * tileByteSize(512));
    cache.set(tile({ i: 0, j: 0, lod: 0 }), fakeBitmap());
    cache.dropFinerThan({ minXWorld: 0, minYWorld: 0, maxXWorld: 512, maxYWorld: 512 }, -1);
    expect(cache.byteSize()).toBe(0);
    expect(cache.size()).toBe(0);
  });

  it('tracks hits and misses for the plan §5.3 hit-rate readout', () => {
    const cache = new TileCache(4 * tileByteSize(512));
    cache.set(tile(), fakeBitmap());
    cache.get(tile());
    cache.get(tile({ i: 9 }));
    const stats = cache.stats();
    expect(stats.hits).toBe(1);
    expect(stats.misses).toBe(1);
    expect(stats.hitRate).toBe(0.5);
  });

  it('reports a hit rate of zero before any lookup', () => {
    expect(new TileCache(tileByteSize(512)).stats().hitRate).toBe(0);
  });

  it('rejects a non-positive byte budget rather than silently caching nothing', () => {
    expect(() => new TileCache(0)).toThrow(/budget/);
    expect(() => new TileCache(-1)).toThrow(/budget/);
  });

  it('evicts down to the budget when the budget shrinks (battery mode)', () => {
    const cache = new TileCache(6 * tileByteSize(512));
    for (let i = 0; i < 6; i += 1) {
      cache.set(tile({ i }), fakeBitmap());
    }
    cache.setBudget(2 * tileByteSize(512));
    expect(cache.byteSize()).toBeLessThanOrEqual(2 * tileByteSize(512));
    expect(cache.size()).toBe(2);
  });

  it('keeps a pin across a replacement, so the frame being built stays drawable', () => {
    const cache = new TileCache(tileByteSize(512));
    const replacement = fakeBitmap();
    cache.set(tile({ i: 0 }), fakeBitmap());
    cache.pin(tile({ i: 0 }));
    // The frame rasterizes the same address again before it is composited.
    cache.set(tile({ i: 0 }), replacement);
    cache.set(tile({ i: 1 }), fakeBitmap());
    expect(cache.get(tile({ i: 0 }))).toBe(replacement);
  });

  it('unpinning makes a tile evictable again', () => {
    const cache = new TileCache(tileByteSize(512));
    const pinned = fakeBitmap();
    cache.set(tile({ i: 0 }), pinned);
    cache.pin(tile({ i: 0 }));
    cache.unpin(tile({ i: 0 }));
    cache.set(tile({ i: 1 }), fakeBitmap());
    expect(pinned.closed).toBe(true);
  });

  it('keeps every pinned tile even when they exceed the budget', () => {
    // Pinning is a hard guarantee: the current frame must be drawable. Pins are
    // taken as each tile lands (the compositor pins what it draws), then the
    // budget shrinks underneath them.
    const cache = new TileCache(2 * tileByteSize(512));
    const a = fakeBitmap();
    const b = fakeBitmap();
    cache.set(tile({ i: 0 }), a);
    cache.pin(tile({ i: 0 }));
    cache.set(tile({ i: 1 }), b);
    cache.pin(tile({ i: 1 }));
    cache.setBudget(tileByteSize(512));
    expect(cache.get(tile({ i: 0 }))).toBe(a);
    expect(cache.get(tile({ i: 1 }))).toBe(b);
  });
});
