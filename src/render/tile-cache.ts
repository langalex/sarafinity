/**
 * The tile cache: an LRU over `ImageBitmap`s with a byte budget (plan §5.3, M1-6).
 *
 * Two rules carry the weight here:
 *
 * 1. **Eviction always closes the bitmap.** An `ImageBitmap` holds GPU memory
 *    that the GC does not reclaim until `close()`; leaking them is how a drawing
 *    app runs out of memory after twenty minutes of panning.
 * 2. **A pinned tile is never evicted.** "Pinned" means "drawn in the frame being
 *    built right now". Pins win over the byte budget, because a frame that
 *    evicts the tile it is compositing draws garbage or nothing.
 */

import type { WorldRect } from '../shared/geometry.ts';
import { worldRectIntersects } from '../shared/geometry.ts';
import type { TileKey } from './tile-key.ts';
import { decodeTileKey, encodeTileKey, tileWorldRect } from './tile-key.ts';

interface CacheEntry {
  readonly key: number;
  readonly bitmap: ImageBitmap;
  readonly bytes: number;
}

/**
 * Bytes an RGBA bitmap of `edgePx` occupies.
 *
 * @param edgePx - Tile edge in device pixels.
 * @returns `edge² × 4` bytes.
 */
export function tileByteSize(edgePx: number): number {
  return edgePx * edgePx * 4;
}

export interface CacheStats {
  readonly size: number;
  readonly byteSize: number;
  readonly hits: number;
  readonly misses: number;
  /** Hits / (hits + misses); 0 before any lookup (plan §5.3 target ≈0.85). */
  readonly hitRate: number;
}

/**
 * Byte-budgeted LRU of tile bitmaps.
 *
 * Recency comes from `Map` insertion order: `get` re-inserts on a hit, so the
 * first entry the iterator yields is always the least recently used. This is the
 * standard Map-as-LRU trick and it keeps the hot path to one map operation.
 */
export class TileCache {
  private readonly cache = new Map<number, CacheEntry>();
  private budgetBytes: number;
  private bytes = 0;
  private hits = 0;
  private misses = 0;
  private readonly pinned = new Set<number>();

  constructor(budgetBytes: number) {
    if (!Number.isFinite(budgetBytes) || budgetBytes <= 0) {
      throw new RangeError(`tile cache budget must be positive, got ${String(budgetBytes)}`);
    }
    this.budgetBytes = budgetBytes;
  }

  /**
   * Looks up a tile and marks it most recently used.
   *
   * @param key - The tile address.
   * @returns The bitmap, or `undefined` on a miss.
   */
  get(key: TileKey): ImageBitmap | undefined {
    const packed = encodeTileKey(key.i, key.j, key.lod);
    const entry = this.cache.get(packed);
    if (entry === undefined) {
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    // Re-insert to move it to the most-recent end of the iteration order.
    this.cache.delete(packed);
    this.cache.set(packed, entry);
    return entry.bitmap;
  }

  /**
   * Reports whether a tile is resident without counting a hit or affecting LRU
   * order.
   *
   * The compositor uses this to probe fallback candidates: a coarse ancestor
   * that merely *could* stand in should not be promoted ahead of tiles the frame
   * actually drew.
   *
   * @param key - The tile address.
   * @returns True when the tile is resident.
   */
  has(key: TileKey): boolean {
    return this.cache.has(encodeTileKey(key.i, key.j, key.lod));
  }

  /**
   * Inserts a tile, replacing and closing any previous bitmap for that address.
   *
   * @param key - The tile address.
   * @param bitmap - The rendered tile.
   */
  set(key: TileKey, bitmap: ImageBitmap): void {
    const packed = encodeTileKey(key.i, key.j, key.lod);
    const previous = this.cache.get(packed);
    if (previous !== undefined) {
      this.cache.delete(packed);
      this.bytes -= previous.bytes;
      previous.bitmap.close();
    }
    const bytes = bitmap.width * bitmap.height * 4;
    this.cache.set(packed, { key: packed, bitmap, bytes });
    this.bytes += bytes;
    this.evictToBudget();
  }

  /**
   * Removes and closes one tile.
   *
   * @param key - The tile address.
   */
  delete(key: TileKey): void {
    const packed = encodeTileKey(key.i, key.j, key.lod);
    const entry = this.cache.get(packed);
    if (entry === undefined) {
      return;
    }
    this.cache.delete(packed);
    this.bytes -= entry.bytes;
    entry.bitmap.close();
  }

  /**
   * Drops every tile finer than `lod` whose world rect meets `dirtyWorld`.
   *
   * An edit made while zoomed out is rasterized into coarse tiles; a resident
   * finer tile of the same region then holds pre-edit content and is composited
   * after zooming back in. Dropping it here makes the next reveal rebuild it
   * from the current scene, which is ADR 0004's lazy rule applied downward. No
   * work is queued: the drop is cheap and the rebuild happens only if the
   * camera actually returns to that level.
   *
   * @param dirtyWorld - The edit's world-space dirty rect.
   * @param lod - The ideal LOD the edit was rasterized at; finer levels are stale.
   * @returns The addresses dropped, so the caller can account for memory.
   */
  dropFinerThan(dirtyWorld: WorldRect, lod: number): TileKey[] {
    const dropped: TileKey[] = [];
    for (const [packed, entry] of this.cache) {
      const tile = decodeTileKey(packed);
      if (tile.lod <= lod) {
        continue;
      }
      if (!worldRectIntersects(tileWorldRect(tile), dirtyWorld)) {
        continue;
      }
      this.cache.delete(packed);
      this.bytes -= entry.bytes;
      entry.bitmap.close();
      dropped.push(tile);
    }
    return dropped;
  }

  /** Removes and closes every tile. Used on teardown and device-loss recovery. */
  clear(): void {
    for (const entry of this.cache.values()) {
      entry.bitmap.close();
    }
    this.cache.clear();
    this.pinned.clear();
    this.bytes = 0;
  }

  /**
   * Pins a tile so it cannot be evicted during the current frame.
   *
   * @param packedKey - A key from `encodeTileKey`.
   */
  pin(packedKey: number): void {
    this.pinned.add(packedKey);
  }

  /**
   * Releases a pin taken by {@link pin}.
   *
   * @param packedKey - A key from `encodeTileKey`.
   */
  unpin(packedKey: number): void {
    this.pinned.delete(packedKey);
  }

  /**
   * Changes the byte budget and evicts down to it.
   *
   * This is the plan §5.3 battery/thermal response: shrink the cache rather than
   * drop frames.
   *
   * @param budgetBytes - The new budget in bytes.
   */
  setBudget(budgetBytes: number): void {
    if (!Number.isFinite(budgetBytes) || budgetBytes <= 0) {
      throw new RangeError(`tile cache budget must be positive, got ${String(budgetBytes)}`);
    }
    this.budgetBytes = budgetBytes;
    this.evictToBudget();
  }

  /** Number of resident tiles. */
  size(): number {
    return this.cache.size;
  }

  /** Bytes currently held. */
  byteSize(): number {
    return this.bytes;
  }

  /** Hit/miss counters for the HUD. */
  stats(): CacheStats {
    const lookups = this.hits + this.misses;
    return {
      size: this.cache.size,
      byteSize: this.bytes,
      hits: this.hits,
      misses: this.misses,
      hitRate: lookups === 0 ? 0 : this.hits / lookups,
    };
  }

  private evictToBudget(): void {
    if (this.bytes <= this.budgetBytes) {
      return;
    }
    for (const [packed, entry] of this.cache) {
      if (this.bytes <= this.budgetBytes) {
        return;
      }
      if (this.pinned.has(packed)) {
        continue;
      }
      this.cache.delete(packed);
      this.bytes -= entry.bytes;
      entry.bitmap.close();
    }
  }
}
