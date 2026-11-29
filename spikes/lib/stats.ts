/**
 * Percentile statistics for spike measurements.
 *
 * Spikes are allowed to be untested and ugly (AGENTS.md §2.2), but the numbers
 * they produce drive plan decisions, so the maths is kept honest: every
 * percentile uses linear interpolation between order statistics and the sample
 * count is always reported alongside.
 */

export interface Summary {
  readonly count: number;
  readonly min: number;
  readonly p50: number;
  readonly p95: number;
  readonly max: number;
  readonly mean: number;
}

/**
 * Summarises a sample as min/p50/p95/max/mean.
 *
 * @param samples - Raw measurements. An empty array yields an all-zero summary.
 * @returns The summary, with `count` telling the reader how much to trust it.
 */
export function summarise(samples: readonly number[]): Summary {
  if (samples.length === 0) {
    return { count: 0, min: 0, p50: 0, p95: 0, max: 0, mean: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  let total = 0;
  for (const value of sorted) {
    total += value;
  }
  return {
    count: sorted.length,
    min: sorted[0] ?? 0,
    p50: percentile(sorted, 50),
    p95: percentile(sorted, 95),
    max: sorted[sorted.length - 1] ?? 0,
    mean: total / sorted.length,
  };
}

/**
 * Linear-interpolated percentile over an already-sorted array.
 *
 * @param sorted - Ascending sample values.
 * @param p - Percentile in 0..100.
 * @returns The interpolated value at `p`.
 */
export function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const clampedP = Math.min(100, Math.max(0, p)) / 100;
  const index = clampedP * (sorted.length - 1);
  const lower = Math.floor(index);
  const upper = Math.ceil(index);
  const lowerValue = sorted[lower] ?? 0;
  const upperValue = sorted[upper] ?? lowerValue;
  return lowerValue + (upperValue - lowerValue) * (index - lower);
}

/** Fixed-point formatting so CSV output is stable and diffable. */
export function fixed(value: number, digits = 2): string {
  return value.toFixed(digits);
}
