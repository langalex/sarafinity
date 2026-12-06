/**
 * An exact `TileKey → value` index for the cache and the raster queue.
 *
 * A packed numeric key used to identify a tile (`lod | i | j` in one safe
 * integer). That layout cannot address the deep-zoom pyramid (ADR 0012): at
 * lod 16 a tile spans `1/128` world units, so a document point at 1e6 is tile
 * 128,000,000 on that axis. Two indices of that size plus the lod need 61 bits,
 * and a JavaScript number is exact only to 53 — a packed key would silently
 * alias two distinct tiles onto one bitmap.
 *
 * The index therefore keys by `(lod, i, j)` in three nested `Map`s. Every
 * component stays an exact integer, no string is built on a lookup, and the
 * hot path (`get`/`has`) allocates nothing: three map probes and no key
 * construction. Storage is one `TileKey` per entry, which the caller already
 * holds.
 *
 * `undefined` is not a storable value; `has` can therefore answer with `get`.
 */

import type { TileKey } from './tile-key.ts';

export class TileIndex<T> {
  private readonly byLod = new Map<number, Map<number, Map<number, T>>>();
  private count = 0;

  /**
   * Looks up a tile address.
   *
   * @param tile - The address.
   * @returns The stored value, or `undefined`.
   */
  get(tile: TileKey): T | undefined {
    return this.byLod.get(tile.lod)?.get(tile.i)?.get(tile.j);
  }

  /**
   * Reports whether an address is present.
   *
   * @param tile - The address.
   * @returns True when a value is stored.
   */
  has(tile: TileKey): boolean {
    return this.get(tile) !== undefined;
  }

  /**
   * Stores a value at an address, replacing any previous one.
   *
   * @param tile - The address.
   * @param value - The value; must not be `undefined`.
   */
  set(tile: TileKey, value: T): void {
    let byI = this.byLod.get(tile.lod);
    if (byI === undefined) {
      byI = new Map();
      this.byLod.set(tile.lod, byI);
    }
    let byJ = byI.get(tile.i);
    if (byJ === undefined) {
      byJ = new Map();
      byI.set(tile.i, byJ);
    }
    if (!byJ.has(tile.j)) {
      this.count += 1;
    }
    byJ.set(tile.j, value);
  }

  /**
   * Removes one address.
   *
   * Empty inner maps are pruned so a long pan cannot leak one map per tile row
   * it has ever visited.
   *
   * @param tile - The address.
   * @returns True when something was removed.
   */
  delete(tile: TileKey): boolean {
    const byI = this.byLod.get(tile.lod);
    const byJ = byI?.get(tile.i);
    if (byI === undefined || byJ === undefined || !byJ.delete(tile.j)) {
      return false;
    }
    if (byJ.size === 0) {
      byI.delete(tile.i);
    }
    if (byI.size === 0) {
      this.byLod.delete(tile.lod);
    }
    this.count -= 1;
    return true;
  }

  /** Removes every entry. */
  clear(): void {
    this.byLod.clear();
    this.count = 0;
  }

  /** Number of stored addresses. */
  size(): number {
    return this.count;
  }

  /**
   * Iterates every address and value.
   *
   * Allocates one `TileKey` per entry, so it belongs on eviction, invalidation,
   * and teardown paths — never in the per-frame lookup path.
   *
   * @returns An iterator in lod-then-i-then-j order.
   */
  *entries(): IterableIterator<[TileKey, T]> {
    for (const [lod, byI] of this.byLod) {
      for (const [i, byJ] of byI) {
        for (const [j, value] of byJ) {
          yield [{ i, j, lod }, value];
        }
      }
    }
  }
}
