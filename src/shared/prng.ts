/**
 * A seeded PRNG for deterministic generation (AGENTS.md §6, plan §4.2).
 *
 * `Math.random()` is banned in render and model paths because the same document
 * must render identically on every device and after every reload. Anything that
 * needs randomness — brush jitter, synthetic benchmark documents, test fixtures —
 * takes an `Rng` seeded from a stored value instead.
 *
 * This is mulberry32: 32 bits of state, two multiplies per draw, and good enough
 * statistical quality for jitter and fixtures. It is not cryptographic and must
 * never be used for one; names, IDs, and anything security-relevant use
 * `crypto.getRandomValues`.
 */

export interface Rng {
  /** Next float in `[0, 1)`. */
  next(): number;
  /** Next integer in `[min, max]`, inclusive. */
  int(min: number, max: number): number;
  /** Next float in `[min, max]`. */
  range(min: number, max: number): number;
}

/**
 * Creates a deterministic generator.
 *
 * A fractional or non-finite seed is normalized to a 32-bit integer, so `1.5`
 * and `1` are distinct streams and a `NaN` seed still produces a usable one
 * rather than propagating through every downstream calculation.
 *
 * @param seed - Any number; identical seeds yield identical sequences.
 * @returns The generator, holding its own independent state.
 */
export function seededRandom(seed: number): Rng {
  let state = normalizeSeed(seed);

  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };

  return {
    next,
    int(min: number, max: number): number {
      const low = Math.ceil(Math.min(min, max));
      const high = Math.floor(Math.max(min, max));
      return low + Math.floor(next() * (high - low + 1));
    },
    range(min: number, max: number): number {
      return min + next() * (max - min);
    },
  };
}

/**
 * Folds any number into a non-zero 32-bit integer state.
 *
 * The fractional part is mixed in rather than discarded: `Math.trunc` would map
 * 1.5 and 1 to the same stream, which silently gives two "different" fixture
 * seeds the same geometry. Splitting the value into mantissa and fraction and
 * mixing both keeps them apart.
 */
function normalizeSeed(seed: number): number {
  if (!Number.isFinite(seed)) {
    return 0x9e3779b9;
  }
  const whole = Math.trunc(seed);
  const fraction = seed - whole;
  const mixed =
    Math.imul(whole | 0, 0x9e3779b1) +
    Math.imul(Math.round(fraction * 4_294_967_296) | 0, 0x85ebca6b);
  const wrapped = mixed | 0;
  // mulberry32 with a zero state still works, but a zero seed is a common
  // accident; offset it so the first draws are not suspiciously round.
  return wrapped === 0 ? 0x1b873593 : wrapped;
}
