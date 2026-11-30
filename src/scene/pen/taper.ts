/**
 * Explicit end taper and cap styles (plan §7.1, M2-6).
 *
 * Plan §7.1 gives the width law as
 * `width = baseWidth × f(pressure) × taper(time/distance)` and says to "close the
 * caps with round or flat joins". Pressure was already implemented; this module is
 * the other two factors, kept out of `outline.ts` so that file stays under the
 * AGENTS.md §6 size limit and so the arithmetic here is testable on its own.
 *
 * **Taper is a distance ramp from each end**, not a time ramp. Plan §7.1 allows
 * either; distance is the one that is deterministic and independent of sampling
 * rate, which matters because the same stroke must rasterize identically at every
 * LOD and after a reload (plan §4.2 invariant 6). A time-based taper would make
 * the stroke's shape depend on how fast the user drew and on how many coalesced
 * samples the browser delivered.
 *
 * Two boundaries worth stating:
 *
 * - **Taper multiplies pressure, it does not replace it.** A pencil's pressure
 *   taper and an end taper both narrow the same point; taking the minimum would
 *   make an explicit taper invisible on a light-pressure stroke.
 * - **A taper may reach zero width at the tip.** That is a point, not a bug: the
 *   two rim vertices meet, which draws as a sharp tip. It is clamped at zero so
 *   the outline can never invert.
 */

/** How a stroke's ends are closed. */
export type CapStyle = 'round' | 'flat';

/**
 * An end taper: shrink the width toward one or both ends over a fraction of the
 * stroke's length.
 */
export interface TaperOptions {
  /**
   * Fraction of the stroke's length, from each tapered end, over which the width
   * ramps from zero to full. `0.5` means the middle is the only full-width point.
   */
  readonly end: number;
  /**
   * Which ends taper. `'both'` (the default) fades in and out, `'out'` keeps the
   * start full and fades at the end — the common pen stroke — and `'in'` fades in.
   */
  readonly direction?: 'in' | 'out' | 'both';
}

/** Report whether a value is a cap style, for boundary data. */
export function isCapStyle(value: unknown): value is CapStyle {
  return value === 'round' || value === 'flat';
}

/**
 * Validates a taper, throwing on data the builder cannot honour.
 *
 * @param taper - The taper to validate.
 * @throws RangeError when the fraction is outside `[0, 1]` or the direction is
 *   not one of the three accepted values.
 */
export function assertValidTaper(taper: TaperOptions): void {
  if (!Number.isFinite(taper.end) || taper.end < 0 || taper.end > 1) {
    throw new RangeError(`taper: end must be in [0, 1], got ${String(taper.end)}`);
  }
  const direction = taper.direction ?? 'both';
  if (direction !== 'in' && direction !== 'out' && direction !== 'both') {
    throw new RangeError(`taper: unknown direction ${String(direction)}`);
  }
}

/**
 * The taper multiplier at a point, given its position along the stroke.
 *
 * @param index - Index of the centreline point.
 * @param pointCount - Total number of centreline points.
 * @param taper - The taper, already validated.
 * @returns A multiplier in `[0, 1]`; full width in the middle, zero at a tapered
 *   tip.
 */
export function taperFactorAt(index: number, pointCount: number, taper: TaperOptions): number {
  if (pointCount < 2) {
    return 1;
  }
  // Position along the stroke in [0, 1].
  const t = index / (pointCount - 1);
  const direction = taper.direction ?? 'both';
  let factor = 1;
  if (taper.end > 0) {
    if (direction === 'in' || direction === 'both') {
      // Ramp up from the start over the first `end` fraction.
      factor = Math.min(factor, Math.min(1, t / taper.end));
    }
    if (direction === 'out' || direction === 'both') {
      // Ramp down toward the end over the last `end` fraction.
      factor = Math.min(factor, Math.min(1, (1 - t) / taper.end));
    }
  }
  // Clamp to non-negative: a float excursion below zero would invert the outline.
  return Math.max(0, factor);
}
