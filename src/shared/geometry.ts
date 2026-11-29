/**
 * World-space rectangles, shared by camera, render, and scene (plan §5.1).
 *
 * `shared/` holds pure, dependency-free primitives only (AGENTS.md §7), so this
 * module imports nothing. Rectangles are immutable values; every operation
 * returns a new one.
 *
 * The coordinate suffix is deliberate: a world rect and a screen rect are both
 * four numbers, and confusing them is the geometry bug class branded types exist
 * to prevent (AGENTS.md §3).
 */

export interface WorldRect {
  readonly minXWorld: number;
  readonly minYWorld: number;
  readonly maxXWorld: number;
  readonly maxYWorld: number;
}

/**
 * The canonical empty rectangle, used as the identity of {@link worldRectUnion}.
 *
 * Its min corner is above its max corner, so {@link isEmptyWorldRect} recognizes
 * it and unions ignore it. Do not test it for intersection: an empty rect is
 * "nowhere", not "everything".
 */
export const EMPTY_WORLD_RECT: WorldRect = {
  minXWorld: Number.POSITIVE_INFINITY,
  minYWorld: Number.POSITIVE_INFINITY,
  maxXWorld: Number.NEGATIVE_INFINITY,
  maxYWorld: Number.NEGATIVE_INFINITY,
};

/**
 * Builds a rectangle from two arbitrary corners.
 *
 * A drag gesture supplies corners in whichever order the user moved, so the min
 * and max are derived rather than required from the caller.
 *
 * @param x0World - One corner's x.
 * @param y0World - One corner's y.
 * @param x1World - The opposite corner's x.
 * @param y1World - The opposite corner's y.
 * @returns The normalized rectangle.
 */
export function worldRectFromCorners(
  x0World: number,
  y0World: number,
  x1World: number,
  y1World: number,
): WorldRect {
  return {
    minXWorld: Math.min(x0World, x1World),
    minYWorld: Math.min(y0World, y1World),
    maxXWorld: Math.max(x0World, x1World),
    maxYWorld: Math.max(y0World, y1World),
  };
}

/**
 * Reports whether a rectangle has no area to draw.
 *
 * A zero-area rect (a point or a straight line) is **not** empty: it can still
 * describe a hairline stroke, and treating it as empty would cull valid ink.
 * Only an inverted rect is empty.
 *
 * @param rect - The rectangle to test.
 * @returns True when the rect has `min > max` on either axis.
 */
export function isEmptyWorldRect(rect: WorldRect): boolean {
  return rect.minXWorld > rect.maxXWorld || rect.minYWorld > rect.maxYWorld;
}

/**
 * Returns the smallest rectangle covering both inputs.
 *
 * @param a - Any rectangle, including {@link EMPTY_WORLD_RECT}.
 * @param b - Any rectangle, including {@link EMPTY_WORLD_RECT}.
 * @returns The union rect.
 */
export function worldRectUnion(a: WorldRect, b: WorldRect): WorldRect {
  return {
    minXWorld: Math.min(a.minXWorld, b.minXWorld),
    minYWorld: Math.min(a.minYWorld, b.minYWorld),
    maxXWorld: Math.max(a.maxXWorld, b.maxXWorld),
    maxYWorld: Math.max(a.maxYWorld, b.maxYWorld),
  };
}

/**
 * Reports whether two rectangles share any area.
 *
 * Touching edges count as intersecting, deliberately: an object whose bbox ends
 * exactly on a tile boundary must be drawn into the neighbouring tile too, or a
 * one-pixel seam appears along tile edges (plan §5.2, M1-7).
 *
 * @param a - The first rectangle.
 * @param b - The second rectangle.
 * @returns True when the rects overlap or touch.
 */
export function worldRectIntersects(a: WorldRect, b: WorldRect): boolean {
  return (
    a.minXWorld <= b.maxXWorld &&
    a.maxXWorld >= b.minXWorld &&
    a.minYWorld <= b.maxYWorld &&
    a.maxYWorld >= b.minYWorld
  );
}

/**
 * Grows a rectangle by a uniform world-space padding on every side.
 *
 * Used for tile overscan (plan §5.2) and for slack when invalidating tiles whose
 * content has antialiased edges just outside the geometric bbox.
 *
 * @param rect - The rectangle to grow.
 * @param paddingWorld - Padding in world units; negative shrinks.
 * @returns The expanded rect, or the empty sentinel if the input was empty.
 */
export function expandWorldRect(rect: WorldRect, paddingWorld: number): WorldRect {
  if (isEmptyWorldRect(rect)) {
    return EMPTY_WORLD_RECT;
  }
  return {
    minXWorld: rect.minXWorld - paddingWorld,
    minYWorld: rect.minYWorld - paddingWorld,
    maxXWorld: rect.maxXWorld + paddingWorld,
    maxYWorld: rect.maxYWorld + paddingWorld,
  };
}
