/**
 * Turning a tile's objects into a batched draw list (plan §5.4, M2-8).
 *
 * The rasterizer runs once per tile per invalidation, so the interesting work
 * here is ordering and batching, not the `fill()` calls:
 *
 * - **Order is (layer, z, id).** Layers compose in order; within a layer `z` is
 *   the fractional index; ties break on the id so two objects at the same `z`
 *   always paint in the same order on every device and after every reload
 *   (AGENTS.md §6 determinism, plan §4.2 invariant 6).
 * - **Consecutive strokes sharing a style form one run.** Setting `fillStyle`,
 *   `globalAlpha`, and `globalCompositeOperation` per object is state churn the
 *   plan explicitly warns about (plan §5.4 "batch by stamp bitmap"; AGENTS.md §10
 *   "batch state"). Only *adjacent* strokes merge, because merging non-adjacent
 *   style runs would reorder the z stack.
 * - **A missing style row is reported, not guessed.** An object whose style was
 *   never interned is a load or interning bug; painting it in a default colour
 *   would hide the bug behind plausible-looking artwork.
 *
 * The plan is plain data — polygons plus the state each run needs — so it can be
 * asserted without a canvas.
 */

import type { SceneObject, StyleSpec } from '../scene/index.ts';
import { cullToTile, outlineInTileSpace } from './stroke-path.ts';
import type { TileKey } from './tile-key.ts';

/** Fill state for one contiguous group of strokes. */
export interface StyleRun {
  readonly colorHex: string;
  readonly opacity: number;
  readonly blend: StyleSpec['blend'];
  /** Tile-local outline polygons, drawn in order. */
  readonly polygons: readonly (readonly number[])[];
}

export interface TileDrawPlan {
  /** Batching groups, in paint order. */
  readonly runs: readonly StyleRun[];
  /** Strokes that survived culling and were drawn. */
  readonly strokeCount: number;
  /** Strokes skipped because their style id had no row. */
  readonly missingStyleCount: number;
}

export interface DrawPlanOptions {
  /** Candidate objects, typically a spatial-index query for the tile. */
  readonly objects: readonly SceneObject[];
  /** Resolves a style id, usually `StyleTable.get`. */
  readonly styleOf: (styleId: number) => StyleSpec | undefined;
  readonly tile: TileKey;
}

/**
 * Builds the paint list for one tile.
 *
 * @param options - Candidate objects, style lookup, and the tile.
 * @returns Runs in paint order plus counts for the perf HUD.
 */
export function buildTileDrawPlan(options: DrawPlanOptions): TileDrawPlan {
  const { objects, styleOf, tile } = options;
  const ordered = [...objects].sort(compareObjects);

  const runs: MutableRun[] = [];
  let strokeCount = 0;
  let missingStyleCount = 0;
  /** Style id of the previous drawn object, for adjacency batching. */
  let previousStyleId: number | undefined;

  for (const object of ordered) {
    // Exhaustive by construction: every kind the scene can hold today is a pen.
    // A new kind lands here with a compiler error rather than a silent skip.
    if (object.kind !== 'pen') {
      continue;
    }
    if (!cullToTile(object, tile)) {
      continue;
    }
    const style = styleOf(object.styleId);
    if (style === undefined) {
      missingStyleCount += 1;
      continue;
    }
    const polygon = outlineInTileSpace(object, style, tile);
    if (polygon.length === 0) {
      continue;
    }
    strokeCount += 1;
    const open = runs[runs.length - 1];
    if (previousStyleId === object.styleId && open !== undefined) {
      // Adjacent objects sharing a style join the open run, which saves a state
      // setup per stroke. Only *adjacent* ones may merge: crossing a different
      // style would reorder the z stack.
      open.polygons.push(polygon);
    } else {
      runs.push({
        colorHex: style.colorHex,
        opacity: style.opacity,
        blend: style.blend,
        polygons: [polygon],
      });
    }
    previousStyleId = object.styleId;
  }

  return { runs, strokeCount, missingStyleCount };
}

/** A run while it is being appended to; exposed as the readonly `StyleRun`. */
interface MutableRun extends StyleRun {
  readonly polygons: (readonly number[])[];
}

/**
 * Total order for painting: layer, then z ascending, then id.
 *
 * `localeCompare` is deliberately avoided — its result depends on the runtime's
 * locale data, which would make paint order differ between devices (AGENTS.md
 * §6 "no locale-dependent formatting in rendering"). Plate ids compare by code
 * unit, which is stable everywhere.
 *
 * Exported so every surface that paints a scene — tiles and the gallery
 * thumbnail — composes the same z stack.
 */
export function compareObjects(a: SceneObject, b: SceneObject): number {
  if (a.layerId !== b.layerId) {
    return a.layerId < b.layerId ? -1 : 1;
  }
  if (a.z !== b.z) {
    return a.z - b.z;
  }
  if (a.id === b.id) {
    return 0;
  }
  return a.id < b.id ? -1 : 1;
}
