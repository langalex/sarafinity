/**
 * Seeded PRNG for spike fixtures (mulberry32).
 *
 * Every spike that generates synthetic geometry uses this and records its seed,
 * so an R1 run and an R2 run measure the *same* document. A run whose numbers
 * cannot be reproduced is not evidence.
 */

export interface Rng {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform in [min, max). */
  range(min: number, max: number): number;
  /** Uniform integer in [min, max]. */
  int(min: number, max: number): number;
}

/**
 * Builds a deterministic generator.
 *
 * @param seed - Any 32-bit integer; record it next to the results.
 * @returns A generator whose sequence is fully determined by `seed`.
 */
export function createRng(seed: number): Rng {
  let state = seed >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  return {
    next,
    range: (min, max) => min + next() * (max - min),
    int: (min, max) => Math.floor(min + next() * (max - min + 1)),
  };
}

/**
 * Parses a seed from a query string, falling back to a fixed default.
 *
 * @param raw - The `seed` parameter, if any.
 * @returns A 32-bit integer seed. The default is stable across runs.
 */
export function parseSeed(raw: string | null): number {
  const DEFAULT_SEED = 42;
  if (raw === null) {
    return DEFAULT_SEED;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed >>> 0 : DEFAULT_SEED;
}

/**
 * Reads an integer query parameter with clamping and a default.
 *
 * Spike pages are driven entirely by the URL so a run can be reproduced from
 * the address bar — that is what makes on-device results reportable.
 *
 * @param params - The page's query string.
 * @param name - Parameter name.
 * @param fallback - Used when absent or unparseable.
 * @param min - Lower clamp.
 * @param max - Upper clamp.
 * @returns The clamped integer.
 */
export function intParam(
  params: URLSearchParams,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = params.get(name);
  if (raw === null) {
    return fallback;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, parsed));
}
