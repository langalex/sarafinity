/**
 * Runtime refresh-rate detection and frame-budget derivation.
 *
 * Plan §2.2: do not hard-code 16.6 ms. Measure the display's actual cadence and
 * budget `1000 / measuredRefresh`, so a 120 Hz ProMotion iPad gets 8.3 ms and a
 * thermally throttled one degrades rather than drops frames.
 */

/** A valid refresh rate must land inside this band; anything else is a stall. */
const MIN_REFRESH_HZ = 20;
const MAX_REFRESH_HZ = 240;

/** Display refresh rates are effectively powers-of-two fractions of 120 Hz. */
const CANONICAL_REFRESH_HZ = [24, 30, 48, 60, 90, 120, 144, 240] as const;

export interface RefreshRateSample {
  /** Timestamp of the frame, in ms (a `requestAnimationFrame` argument). */
  readonly timestampMs: number;
}

/**
 * Derives a refresh rate from consecutive frame timestamps.
 *
 * Uses the median positive delta so a single dropped frame or a long task does
 * not skew the estimate, then snaps to the nearest canonical rate when the
 * measurement is close enough that the true display rate is unambiguous.
 *
 * @param timestamps - Frame timestamps in ms, oldest first.
 * @returns The detected refresh rate in Hz, or `undefined` when fewer than two
 *   timestamps are supplied or no delta falls inside the plausible band.
 */
export function detectRefreshRate(timestampsMs: readonly number[]): number | undefined {
  const deltas: number[] = [];
  for (let i = 1; i < timestampsMs.length; i += 1) {
    const previous = timestampsMs[i - 1];
    const current = timestampsMs[i];
    if (previous === undefined || current === undefined) {
      continue;
    }
    const delta = current - previous;
    if (delta > 0) {
      deltas.push(delta);
    }
  }
  if (deltas.length === 0) {
    return undefined;
  }

  const measuredHz = 1000 / median(deltas);
  if (!Number.isFinite(measuredHz)) {
    return undefined;
  }
  if (measuredHz < MIN_REFRESH_HZ || measuredHz > MAX_REFRESH_HZ) {
    return undefined;
  }
  return snapToCanonical(measuredHz);
}

/**
 * The per-frame time budget in milliseconds for a measured refresh rate.
 *
 * @param refreshHz - A detected refresh rate in Hz.
 * @returns The budget in ms, or `undefined` when the rate is not plausible.
 */
export function frameBudgetMs(refreshHz: number): number | undefined {
  if (!Number.isFinite(refreshHz) || refreshHz < MIN_REFRESH_HZ || refreshHz > MAX_REFRESH_HZ) {
    return undefined;
  }
  return 1000 / refreshHz;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  if (upper === undefined) {
    return Number.NaN;
  }
  if (sorted.length % 2 === 1) {
    return upper;
  }
  const lower = sorted[middle - 1];
  return lower === undefined ? upper : (lower + upper) / 2;
}

/**
 * Snaps a measured rate to a canonical display rate within a 10% tolerance.
 *
 * A 60 Hz panel measured at 59.7 Hz should report 60, not 59.7 — the budget and
 * any telemetry keyed off the rate must be stable across runs.
 */
function snapToCanonical(measuredHz: number): number {
  let best = measuredHz;
  let bestError = Number.POSITIVE_INFINITY;
  for (const candidate of CANONICAL_REFRESH_HZ) {
    const error = Math.abs(candidate - measuredHz) / candidate;
    if (error < bestError) {
      bestError = error;
      best = candidate;
    }
  }
  return bestError <= 0.1 ? best : measuredHz;
}
