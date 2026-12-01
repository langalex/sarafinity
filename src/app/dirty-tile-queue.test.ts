import { describe, expect, it } from 'vite-plus/test';
import { MIN_LOD, type TileKey } from '../render/index.ts';
import { DirtyTileQueue } from './dirty-tile-queue.ts';

function tile(i: number, j: number, lod: number): TileKey {
  return { i, j, lod };
}

/** A stub producer that counts calls. */
function countingProducer(): {
  readonly rasterize: (t: TileKey) => unknown;
  readonly count: () => number;
} {
  let calls = 0;
  return {
    count: () => calls,
    rasterize: () => {
      calls += 1;
      return { produced: calls };
    },
  };
}

describe('DirtyTileQueue deduplication', () => {
  it('queues a tile once, however many times it is pushed', () => {
    const drained: TileKey[] = [];
    const queue = new DirtyTileQueue((t) => {
      drained.push(t);
    });
    queue.push(tile(0, 0, 0));
    queue.push(tile(0, 0, 0));
    expect(queue.size()).toBe(1);
    queue.drain(Number.POSITIVE_INFINITY, 0, countingProducer());
    expect(drained).toHaveLength(1);
  });

  it('treats the same address at a different LOD as a distinct tile', () => {
    const queue = new DirtyTileQueue(() => undefined);
    queue.push(tile(1, 1, 0));
    queue.push(tile(1, 1, 1));
    expect(queue.size()).toBe(2);
  });

  it('deduplicates across pushAll calls', () => {
    const queue = new DirtyTileQueue(() => undefined);
    queue.pushAll([tile(0, 0, 0), tile(1, 0, 0)]);
    queue.pushAll([tile(0, 0, 0)]);
    expect(queue.size()).toBe(2);
  });
});

describe('DirtyTileQueue budget', () => {
  it('rasterizes nothing when the deadline has already passed', () => {
    const queue = new DirtyTileQueue(() => undefined);
    queue.pushAll([tile(0, 0, 0), tile(1, 0, 0)]);
    const producer = countingProducer();
    expect(queue.drain(0, Number.POSITIVE_INFINITY, producer)).toBe(0);
    expect(producer.count()).toBe(0);
    expect(queue.size()).toBe(2);
  });

  it('drains everything within an unbounded budget', () => {
    const drained: TileKey[] = [];
    const queue = new DirtyTileQueue((t) => {
      drained.push(t);
    });
    queue.pushAll([tile(0, 0, 0), tile(1, 0, 0), tile(2, 0, 0)]);
    expect(queue.drain(Number.POSITIVE_INFINITY, 0, countingProducer())).toBe(3);
    expect(drained).toHaveLength(3);
    expect(queue.size()).toBe(0);
  });

  it('hands each produced bitmap to the sink', () => {
    const bitmaps: unknown[] = [];
    const queue = new DirtyTileQueue((_t, bitmap) => {
      bitmaps.push(bitmap);
    });
    queue.pushAll([tile(0, 0, 0), tile(1, 0, 0)]);
    queue.drain(Number.POSITIVE_INFINITY, 0, countingProducer());
    expect(bitmaps).toEqual([{ produced: 1 }, { produced: 2 }]);
  });
});

describe('DirtyTileQueue rect expansion', () => {
  it('queues every tile a dirty rect touches at one LOD', () => {
    const queue = new DirtyTileQueue(() => undefined);
    // World [500,520] at lod 0 crosses the x=512 boundary: two tiles.
    queue.pushRect({ minXWorld: 500, minYWorld: 10, maxXWorld: 520, maxYWorld: 20 }, 0);
    expect(queue.size()).toBe(2);
  });

  it('ignores a rect with a non-finite bound instead of throwing', () => {
    const queue = new DirtyTileQueue(() => undefined);
    queue.pushRect({ minXWorld: Number.NaN, minYWorld: 0, maxXWorld: 1, maxYWorld: 1 }, 0);
    expect(queue.size()).toBe(0);
  });

  it('queues coarser ancestors down to the coarsest level, so a fallback is not stale', () => {
    const queue = new DirtyTileQueue(() => undefined);
    // One tile at the ideal LOD plus one at every coarser level, including the
    // negative levels the pyramid now holds (MIN_LOD … lod 2 inclusive).
    queue.pushRect({ minXWorld: 10, minYWorld: 10, maxXWorld: 20, maxYWorld: 20 }, 2);
    queue.pushAncestors({ minXWorld: 10, minYWorld: 10, maxXWorld: 20, maxYWorld: 20 }, 2);
    expect(queue.size()).toBe(2 - MIN_LOD + 1);
  });

  it('queues every coarser level below lod 0 as well', () => {
    const queue = new DirtyTileQueue(() => undefined);
    queue.pushAncestors({ minXWorld: 10, minYWorld: 10, maxXWorld: 20, maxYWorld: 20 }, 0);
    // Every level strictly coarser than lod 0: MIN_LOD … -1.
    expect(queue.size()).toBe(-MIN_LOD);
  });
});

describe('DirtyTileQueue invalidation notification', () => {
  it('reports the rect and LOD of each pushRect so stale finer tiles can be dropped', () => {
    const calls: { rect: { minXWorld: number }; lod: number }[] = [];
    const queue = new DirtyTileQueue(
      () => undefined,
      (rect, lod) => {
        calls.push({ rect: { minXWorld: rect.minXWorld }, lod });
      },
    );
    const rect = { minXWorld: 5, minYWorld: 6, maxXWorld: 7, maxYWorld: 8 };
    queue.pushRect(rect, -2);
    expect(calls).toEqual([{ rect: { minXWorld: 5 }, lod: -2 }]);
  });

  it('does not report an empty or non-finite rect, which invalidates nothing', () => {
    const lods: number[] = [];
    const queue = new DirtyTileQueue(
      () => undefined,
      (_rect, lod) => {
        lods.push(lod);
      },
    );
    queue.pushRect({ minXWorld: Number.NaN, minYWorld: 0, maxXWorld: 1, maxYWorld: 1 }, 0);
    expect(lods).toEqual([]);
  });
});
