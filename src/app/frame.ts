/**
 * The per-frame body (plan §5.5).
 *
 * Extracted from `main.ts` so the composition root stays readable and this can
 * be reasoned about as the single frame step: sample the refresh rate while
 * booting, rasterize missing tiles, composite, update the HUD, and stop.
 *
 * What this deliberately does *not* do: schedule another frame unconditionally.
 * It requests one only while the refresh sample is still filling; after that it
 * relies on input to wake the loop (plan §4.2 invariant 9 — idle means no
 * frames).
 */

import { idealLod, type FrameScheduler, type Renderer } from '../render/index.ts';
import { detectRefreshRate, frameBudgetMs } from '../perf/index.ts';
import type { PerfHud } from '../perf/hud.ts';
import type { AppState } from './main.ts';

/** Frames sampled at boot to measure the display cadence (plan §2.2). */
const REFRESH_SAMPLE_FRAMES = 30;
/** Budget assumed until the refresh rate is measured. */
const DEFAULT_BUDGET_MS = 1000 / 60;

export interface FrameBodyOptions {
  readonly state: AppState;
  readonly cache: { size(): number; byteSize(): number; stats(): { hitRate: number } };
  readonly hud: PerfHud;
  readonly renderer: Renderer;
  readonly sceneCtx: CanvasRenderingContext2D;
  readonly scheduler: FrameScheduler;
  /** Rasterizes any visible tile that is not resident yet. */
  readonly ensureVisibleTiles: () => void;
}

/** The sample accumulator plus the measured rate, kept out of the closure body. */
interface RefreshSampler {
  readonly samples: number[];
  hz: number | undefined;
}

/**
 * Builds the frame callback.
 *
 * @param options - Collaborators, injected so this is testable without a real app.
 * @returns The function `FrameScheduler` calls once per frame.
 */
export function createFrameBody(options: FrameBodyOptions): (timestampMs: number) => void {
  const { state, cache, hud, renderer, sceneCtx, scheduler, ensureVisibleTiles } = options;
  const sampler: RefreshSampler = { samples: [], hz: undefined };

  return (timestampMs: number): void => {
    if (sampleRefresh(sampler, timestampMs, scheduler)) {
      // Keep the loop alive only long enough to finish the sample.
      scheduler.requestFrame();
    }

    ensureVisibleTiles();
    renderer.render(sceneCtx, state.camera);

    const stats = scheduler.stats();
    const cacheStats = cache.stats();
    // If nothing queued another frame, this is the last one before the loop
    // idles; a throttled skip here would leave a stale readout on screen.
    const isFinalFrame = !scheduler.isFrameScheduled();
    hud.update(
      {
        refreshHz: sampler.hz,
        budgetMs: budgetFor(sampler.hz),
        p50Ms: stats.p50Ms,
        p95Ms: stats.p95Ms,
        maxMs: stats.maxMs,
        overBudgetCount: stats.overBudgetCount,
        tileCount: cache.size(),
        cacheBytes: cache.byteSize(),
        hitRate: cacheStats.hitRate,
        fallbackCount: 0,
        zoom: state.camera.zoom,
        lod: idealLod(state.camera),
      },
      timestampMs,
      isFinalFrame,
    );
  };
}

/**
 * Collects boot frames and applies the measured budget when sampling finishes.
 *
 * @param sampler - Accumulator, mutated in place.
 * @param timestampMs - This frame's rAF timestamp.
 * @param scheduler - Receives the derived budget.
 * @returns True while still sampling.
 */
function sampleRefresh(
  sampler: RefreshSampler,
  timestampMs: number,
  scheduler: FrameScheduler,
): boolean {
  if (sampler.samples.length >= REFRESH_SAMPLE_FRAMES) {
    return false;
  }
  sampler.samples.push(timestampMs);
  if (sampler.samples.length < REFRESH_SAMPLE_FRAMES) {
    return true;
  }
  sampler.hz = detectRefreshRate(sampler.samples);
  scheduler.setBudgetMs(budgetFor(sampler.hz));
  return false;
}

/**
 * The budget for a measured rate, falling back to 60 Hz when none was detected.
 *
 * `frameBudgetMs` returns `undefined` for an implausible rate, so the fallback
 * lives here rather than being re-derived at each call site.
 *
 * @param hz - Detected refresh rate, or `undefined`.
 * @returns A usable budget in milliseconds.
 */
function budgetFor(hz: number | undefined): number {
  if (hz === undefined) {
    return DEFAULT_BUDGET_MS;
  }
  return frameBudgetMs(hz) ?? DEFAULT_BUDGET_MS;
}
