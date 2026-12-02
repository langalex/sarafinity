/**
 * Public surface of the `perf` module (plan §4.1).
 *
 * Instrumentation that must exist before the features (plan §10.1). Render code
 * may import this; this module imports nothing.
 */

export { detectRefreshRate, frameBudgetMs, type RefreshRateSample } from './refresh-rate.ts';
export { TripleTapDetector, type TapPhase, type TapSample } from './triple-tap.ts';
