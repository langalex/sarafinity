/**
 * The queue of tiles waiting to be rasterized (plan M2-8).
 *
 * Two properties matter and both are tested:
 *
 * - **Deduplication.** A stroke crossing four tiles at two edits must not
 *   quadruple the raster work, and a pan that re-reveals a queued tile must not
 *   queue it twice.
 * - **A time budget.** The scheduler gives the rasterizer a slice each frame
 *   (plan §5.4), and a tile is atomic: the queue stops *before* starting a tile
 *   the budget cannot afford rather than half-drawing it.
 *
 * The queue owns no cache. Its sink is a callback, so the bitmap a producer
 * makes goes straight to whoever stores it and this class never depends on a
 * canvas or a cache type — which is also what makes it testable under `node`.
 *
 * Priority is currently FIFO, not centre-out: plan §5.6 asks for the tile under
 * the user's focus to sharpen first, and that is an ordering change to make once
 * there is a measurement showing it matters. It is recorded as unimplemented in
 * the plan rather than silently assumed.
 */

import { MIN_LOD, tilesInvalidatedBy, type TileKey } from '../render/index.ts';
import type { WorldRect } from '../shared/index.ts';

/** The one method draining the queue needs from a rasterizer. */
export interface TileProducer {
  rasterize(tile: TileKey): unknown;
}

/** A deduplicated queue of tiles waiting to be rasterized. */
export class DirtyTileQueue {
  private readonly pending = new Map<number, TileKey>();
  private readonly order: TileKey[] = [];
  /** Receives drained bitmaps, so this class owns no storage. */
  private readonly sink: (tile: TileKey, bitmap: unknown) => void;
  /**
   * Notified for every rect invalidation, so the cache can drop finer tiles of
   * the same region.
   *
   * A rect invalidated at one LOD is also stale at every *finer* level: those
   * tiles were rasterized from pre-edit content. With the pyramid clamped at
   * lod 0 that could only happen at the finest level; now that it extends below
   * lod 0, an edit made while zoomed out leaves resident lod-0 tiles behind, and
   * the pan fill's `has` check would keep showing them after zooming back in.
   */
  private readonly onInvalidate: ((rect: WorldRect, lod: number) => void) | undefined;

  /**
   * @param sink - Consumes each rasterized tile, typically the tile cache.
   * @param onInvalidate - Called with the rect and LOD of every `pushRect`, so
   *   the owner can drop stale finer tiles. Optional so a test can queue without
   *   a cache.
   */
  constructor(
    sink: (tile: TileKey, bitmap: unknown) => void,
    onInvalidate?: (rect: WorldRect, lod: number) => void,
  ) {
    this.sink = sink;
    this.onInvalidate = onInvalidate;
  }

  /**
   * Queues one tile, unless it is already queued.
   *
   * @param tile - The tile to rasterize.
   */
  push(tile: TileKey): void {
    const key = packKey(tile);
    if (this.pending.has(key)) {
      return;
    }
    this.pending.set(key, tile);
    this.order.push(tile);
  }

  /**
   * Queues many tiles.
   *
   * @param tiles - The tiles to rasterize.
   */
  pushAll(tiles: readonly TileKey[]): void {
    for (const tile of tiles) {
      this.push(tile);
    }
  }

  /**
   * Queues the tiles a dirty rect covers at one LOD and drops stale fine tiles.
   *
   * An empty or sentinel rect (the dirty rect of a no-op undo) covers no tile
   * and is skipped rather than throwing: the caller has no way to distinguish it
   * from a real edit without duplicating the store's emptiness rule.
   *
   * @param rect - The dirty world rect.
   * @param lod - The LOD whose tiles to invalidate.
   */
  pushRect(rect: WorldRect, lod: number): void {
    if (!isFiniteRect(rect)) {
      return;
    }
    this.pushAll(tilesInvalidatedBy(rect, lod));
    this.onInvalidate?.(rect, lod);
  }

  /**
   * Queues the ancestors of the tiles a rect covers.
   *
   * The compositor falls back to a cached ancestor while the ideal tile is
   * missing, so a stale ancestor is visible content, not merely a wasted cache
   * entry. Every coarser level down to `MIN_LOD` is queued — including levels
   * below lod 0, because the pyramid extends downward (ADR 0011).
   *
   * @param rect - The dirty world rect.
   * @param lod - The ideal LOD; every coarser level down to `MIN_LOD` is queued.
   */
  pushAncestors(rect: WorldRect, lod: number): void {
    if (!isFiniteRect(rect)) {
      return;
    }
    for (let level = MIN_LOD; level < lod; level += 1) {
      this.pushAll(tilesInvalidatedBy(rect, level));
    }
  }

  /**
   * Rasterizes queued tiles until the deadline.
   *
   * @param deadlineMs - Absolute deadline (`nowMs + budget`) on a shared clock.
   * @param nowMs - The current time on that clock; the caller supplies it so a
   *   test can drive this deterministically without a fake timer.
   * @param rasterizer - Produces tile bitmaps; injected so this class has no
   *   canvas dependency.
   * @returns How many tiles were rasterized.
   */
  drain(deadlineMs: number, nowMs: number, rasterizer: TileProducer): number {
    let count = 0;
    while (this.order.length > 0 && nowMs < deadlineMs) {
      const tile = this.order.shift();
      if (tile === undefined) {
        break;
      }
      this.pending.delete(packKey(tile));
      this.sink(tile, rasterizer.rasterize(tile));
      count += 1;
    }
    return count;
  }

  /** Number of tiles waiting. */
  size(): number {
    return this.order.length;
  }

  /**
   * Drops every queued tile.
   *
   * For an invalidation that flushes the whole cache (a bulk edit, ADR 0011):
   * the queued work was derived from rects that no longer describe the screen,
   * and every visible tile will be re-queued by the frame body's pan fill. It
   * allocates nothing.
   */
  clear(): void {
    this.pending.clear();
    this.order.length = 0;
  }
}

/**
 * Packs a tile address into a dedupe key.
 *
 * The same layout as `encodeTileKey`, but inlined here so the queue does not
 * depend on the render module for a hot-path hash. It cannot collide for any
 * address the render module accepts.
 */
function packKey(tile: TileKey): number {
  return (tile.lod * 2 ** 40 + (tile.i + 2 ** 19) * 2 ** 20 + (tile.j + 2 ** 19)) * 4 + tile.lod;
}

/** True when every bound is finite, so the rect can be converted to tiles. */
function isFiniteRect(rect: WorldRect): boolean {
  return (
    Number.isFinite(rect.minXWorld) &&
    Number.isFinite(rect.minYWorld) &&
    Number.isFinite(rect.maxXWorld) &&
    Number.isFinite(rect.maxYWorld)
  );
}
