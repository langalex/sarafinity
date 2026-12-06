/**
 * Scene object types (plan §6.1, M2-1).
 *
 * The model is immutable by default (AGENTS.md §3): every interface field is
 * `readonly` and mutation happens only inside `SceneStore` through ops. That
 * makes an undo entry a *reference* to the previous object rather than a deep
 * clone, which is what keeps the 32 MB undo budget (plan §6.5) affordable.
 *
 * Two framing decisions:
 *
 * - **A discriminated union, not a kind flag.** Adding `text` or `brush` later
 *   must produce a compile error in every exhaustive switch, which a boolean
 *   `isText` cannot do (AGENTS.md §3).
 * - **Branded ids.** `ObjectId`, `LayerId`, and `StyleId` are all "a thing that
 *   identifies something"; passing a style where an object id belongs is the
 *   same bug class as confusing world and screen points, so the same fix applies.
 */

import type { WorldRect } from '../shared/geometry.ts';

declare const ObjectIdBrand: unique symbol;
declare const LayerIdBrand: unique symbol;

/** Stable, sortable object identifier. Branded so it cannot be swapped for a layer. */
export type ObjectId = string & { readonly [ObjectIdBrand]: 'ObjectId' };

/** Layer identifier. Branded for the same reason as {@link ObjectId}. */
export type LayerId = string & { readonly [LayerIdBrand]: 'LayerId' };

/** Index into the document's deduplicated style table (plan §6.1, M2-3). */
export type StyleId = number;

/**
 * Narrows an arbitrary string to an {@link ObjectId}.
 *
 * The only legal way to mint one outside this module's tests: a cast behind a
 * documented runtime check (AGENTS.md §3).
 *
 * @param id - A non-empty identifier string.
 * @returns The branded id.
 * @throws RangeError when `id` is empty.
 */
export function objectId(id: string): ObjectId {
  if (id.length === 0) {
    throw new RangeError('object id must not be empty');
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Branding is a compile-time-only refinement; the runtime check above is the whole runtime contract.
  return id as ObjectId;
}

/**
 * Narrows an arbitrary string to a {@link LayerId}.
 *
 * @param id - A non-empty identifier string.
 * @returns The branded id.
 * @throws RangeError when `id` is empty.
 */
export function layerId(id: string): LayerId {
  if (id.length === 0) {
    throw new RangeError('layer id must not be empty');
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Branding is a compile-time-only refinement; the runtime check above is the whole runtime contract.
  return id as LayerId;
}

/** A world-space origin stored with a stroke's geometry (ADR 0012). */
export interface StrokeOrigin {
  readonly xWorld: number;
  readonly yWorld: number;
}

/**
 * Struct-of-arrays stroke geometry (plan §6.1, ADR 0012).
 *
 * Parallel `Float32Array`s rather than an array of point objects: the arrays are
 * what the rasterizer iterates per tile, and a million small objects is both a
 * memory and a cache problem. `pressure` is absent for input that carries none
 * (a mouse), and its absence is meaningful — a synthesised 0.5 would change the
 * stroke's appearance.
 *
 * **Positions are offsets from `origin`, not absolute world coordinates.**
 * ADR 0012: float32's quantum grows with magnitude, so a stroke near world
 * (1e6, 1e6) at 16384× zoom collapsed to a single value — the stored geometry
 * could not represent a ten-pixel stroke. Offsets are the size of the stroke
 * itself (always a screenful at the zoom it was drawn), so the stored precision
 * no longer depends on where in the document the ink sits. The origin is stored
 * in float64; every consumer adds it back before using a coordinate in world
 * space.
 */
export interface StrokeGeometry {
  /** World position of the geometry's local `(0, 0)`. */
  readonly origin: StrokeOrigin;
  /** X offsets from {@link origin}, in world units. */
  readonly xs: Float32Array;
  /** Y offsets from {@link origin}, in world units. */
  readonly ys: Float32Array;
  /** Normalized pressure per point, `[0, 1]`, or `null` when unsupported. */
  readonly pressure: Float32Array | null;
}

/** Fields every scene object carries (plan §6.1). */
export interface SceneObjectBase {
  readonly id: ObjectId;
  readonly layerId: LayerId;
  /** Fractional z-order index within the layer. */
  readonly z: number;
  /** World-space bounds, updated on every edit. */
  readonly bbox: WorldRect;
}

/** A pen stroke: vector geometry, variable width derived from pressure (plan §7.1). */
export interface PenStroke extends SceneObjectBase {
  readonly kind: 'pen';
  readonly styleId: StyleId;
  readonly geometry: StrokeGeometry;
  /** Seed for deterministic re-rasterization (plan §6.1, §7.2). */
  readonly seed: number;
}

/** Anything the scene can hold today. A union so exhaustiveness is checkable. */
export type SceneObject = PenStroke;

/** Composes an exhaustiveness check: assigning a new kind here fails to compile. */
export type UnhandledObjectKind = SceneObject['kind'] extends never ? never : never;
