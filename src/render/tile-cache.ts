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
 *
 * **Addressing is exact.** ADR 0012: a tile key is `(lod, i, j)` held in a
 * {@link TileIndex}; the old packed-number key aliased distinct tiles once the
 * pyramid reached deep zoom. Recency comes from a `Map` keyed by the canonical
 * address object that `set` stored: `get` re-inserts that same object, so the
 * first entry the iterator yields is the least recently used. The map never
 * allocates a key on the hot path — `TileIndex.get` hands back the canonical
 * address — and the standard Map-as-LRU trick keeps eviction to one lookup.
 */

import type { WorldRect } from '../shared/geometry.ts';
import { worldRectIntersects } from '../shared/geometry.ts';
import { TileIndex } from './tile-index.ts';
import type { TileKey } from './tile-key.ts';
import { tileWorldRect } from './tile-key.ts';

interface CacheEntry {
  /** The canonical address this entry was stored under; also the LRU key. */
  readonly tile: TileKey;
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
 * `entries` answers "which bitmap is at this address?" in three map probes;
 * `order` holds the same canonical address objects in recency order. Neither
 * builds a string or a packed key, so a lookup allocates nothing.
 */
export class TileCache {
  private readonly entries = new TileIndex<CacheEntry>();
  private readonly order = new Map<TileKey, CacheEntry>();
  private readonly pinned = new TileIndex<true>();
  private budgetBytes: number;
  private bytes = 0;
  private hits = 0;
  private misses = 0;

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
    const entry = this.entries.get(key);
    if (entry === undefined) {
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    // Re-insert the canonical address to move it to the most-recent end.
    this.order.delete(entry.tile);
    this.order.set(entry.tile, entry);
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
    return this.entries.has(key);
  }

  /**
   * Inserts a tile, replacing and closing any previous bitmap for that address.
   *
   * @param key - The tile address.
   * @param bitmap - The rendered tile.
   */
  set(key: TileKey, bitmap: ImageBitmap): void {
    this.remove(key);
    // Freeze the address: the caller's object is short-lived and the cache keys
    // recency by identity, so a fresh object would make the same tile look new.
    const tile: TileKey = { i: key.i, j: key.j, lod: key.lod };
    const bytes = bitmap.width * bitmap.height * 4;
    const entry: CacheEntry = { tile, bitmap, bytes };
    this.entries.set(tile, entry);
    this.order.set(tile, entry);
    this.bytes += bytes;
    this.evictToBudget();
  }

  /**
   * Removes and closes one tile.
   *
   * @param key - The tile address.
   */
  delete(key: TileKey): void {
    this.remove(key);
  }

  /**
   * Removes and closes one tile by address, if it is resident.
   *
   * A pin survives the removal: pins are taken once per frame on the *address*,
   * and replacing or deleting a tile within that frame must not make the address
   * evictable again (the original number-keyed cache had the same rule).
   */
  private remove(key: TileKey): void {
    const entry = this.entries.get(key);
    if (entry === undefined) {
      return;
    }
    this.entries.delete(entry.tile);
    this.order.delete(entry.tile);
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
    for (const [tile, entry] of this.order) {
      if (tile.lod <= lod || !worldRectIntersects(tileWorldRect(tile), dirtyWorld)) {
        continue;
      }
      this.entries.delete(tile);
      this.order.delete(tile);
      this.pinned.delete(tile);
      this.bytes -= entry.bytes;
      entry.bitmap.close();
      dropped.push(tile);
    }
    return dropped;
  }

  /** Removes and closes every tile. Used on teardown and device-loss recovery. */
  clear(): void {
    for (const entry of this.order.values()) {
      entry.bitmap.close();
    }
    this.order.clear();
    this.entries.clear();
    this.pinned.clear();
    this.bytes = 0;
  }

  /**
   * Pins a tile so it cannot be evicted during the current frame.
   *
   * @param tile - The tile address.
   */
  pin(tile: TileKey): void {
    this.pinned.set(tile, true);
  }

  /**
   * Releases a pin taken by {@link pin}.
   *
   * @param tile - The tile address.
   */
  unpin(tile: TileKey): void {
    this.pinned.delete(tile);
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
    return this.order.size;
  }

  /** Bytes currently held. */
  byteSize(): number {
    return this.bytes;
  }

  /** Hit/miss counters for the HUD. */
  stats(): CacheStats {
    const lookups = this.hits + this.misses;
    return {
      size: this.order.size,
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
    for (const [tile, entry] of this.order) {
      if (this.bytes <= this.budgetBytes) {
        return;
      }
      if (this.pinned.has(tile)) {
        continue;
      }
      this.entries.delete(tile);
      this.order.delete(tile);
      this.bytes -= entry.bytes;
      entry.bitmap.close();
    }
  }
}
