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

import {
  clearOverlay,
  drawEraserCursor,
  drawOverlayStroke,
  idealLod,
  type FrameScheduler,
  type Renderer,
} from '../render/index.ts';
import { detectRefreshRate, frameBudgetMs } from '../perf/index.ts';
import type { PerfHud } from '../perf/hud.ts';
import type { AppState } from './app-boot.ts';
import type { DrawingSession } from './drawing.ts';

/** Frames sampled at boot to measure the display cadence (plan §2.2). */
const REFRESH_SAMPLE_FRAMES = 30;
/** Budget assumed until the refresh rate is measured. */
const DEFAULT_BUDGET_MS = 1000 / 60;
/** Main-thread milliseconds per frame the dirty-tile rasterizer may use. */
const DIRTY_RASTER_BUDGET_MS = 4;

export interface FrameBodyOptions {
  readonly state: AppState;
  readonly cache: { size(): number; byteSize(): number; stats(): { hitRate: number } };
  readonly hud: PerfHud;
  readonly renderer: Renderer;
  readonly sceneCtx: CanvasRenderingContext2D;
  readonly scheduler: FrameScheduler;
  /** Rasterizes any visible tile that is not resident yet. */
  readonly ensureVisibleTiles: () => void;
  /** The drawing session, when the pen is mounted. */
  readonly drawing?: DrawingSession;
  /** The overlay canvas context, required together with `drawing`. */
  readonly overlayCtx?: CanvasRenderingContext2D;
  /**
   * Starts a debounced autosave when one is due. Called once per frame; the
   * write itself runs off the frame (it is a worker append), and this call only
   * decides *when* to start it (plan §9.4).
   */
  readonly pollPersistence?: () => void;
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

    // Order matters (plan §5.5): dirty tiles first (edited ink takes precedence
    // over newly revealed ones), then any newly revealed tiles, then composite,
    // then the overlay. A tile produced this frame is composited this frame.
    const dirtyDrained = drainDirty(options, timestampMs);
    if (dirtyDrained > 0 || (options.drawing?.pendingTileCount() ?? 0) > 0) {
      // More dirty tiles remain; ask for the next frame rather than stalling.
      scheduler.requestFrame();
    }
    ensureVisibleTiles();
    renderer.render(sceneCtx, state.camera);
    drawOverlay(options);
    // Autosave is polled after the frame's draw work: a pending write started
    // here never delays this frame's input-to-ink, and the debounce means a
    // stroke in progress does not flush mid-gesture (plan §9.4).
    options.pollPersistence?.();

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
 * Rasterizes dirty tiles up to the frame budget.
 *
 * The deadline is derived from `timestampMs`, which the browser supplies as the
 * frame's start time. `performance.now()` would be a second clock and drift from
 * it across a frame boundary.
 *
 * @returns The number of tiles rasterized.
 */
function drainDirty(options: FrameBodyOptions, timestampMs: number): number {
  const drawing = options.drawing;
  if (drawing === undefined) {
    return 0;
  }
  const deadline = timestampMs + DIRTY_RASTER_BUDGET_MS;
  const drained = drawing.drainDirtyTiles(deadline, timestampMs);
  if (drained > 0) {
    // New tile content landed this frame; composite it.
    options.scheduler.requestFrame();
  }
  return drained;
}

/**
 * Draws the in-progress stroke or the eraser cursor on the overlay, or clears it.
 *
 * The overlay is redrawn only when a stroke is in progress or an eraser is
 * active; otherwise it is cleared, which is a no-op cost but keeps a cancelled
 * stroke from lingering (plan §4.2 invariant 3: the overlay never forces tile
 * work).
 */
function drawOverlay(options: FrameBodyOptions): void {
  const { drawing, overlayCtx, state } = options;
  if (drawing === undefined || overlayCtx === undefined) {
    return;
  }
  clearOverlay(overlayCtx, state.camera);
  if (drawing.activeTool() === 'eraser') {
    // Plan §7.3: the erase-radius cursor is shown while the eraser is active.
    // The pointer sets its position through the session; this draws whatever
    // position is current, so the cursor lags the pointer by at most one frame
    // (plan §7.5).
    const point = drawing.eraserCursor();
    if (point !== undefined) {
      drawEraserCursor(
        overlayCtx,
        state.camera,
        { xWorld: point.xWorld, yWorld: point.yWorld, radiusWorld: drawing.eraserRadiusWorld() },
        drawing.eraserOverInk(point),
      );
    }
    return;
  }
  if (drawing.isDrawing()) {
    drawOverlayStroke(overlayCtx, state.camera, {
      pointsWorld: drawing.previewPoints(),
      style: drawing.activeStyle(),
      pressures: drawing.previewPressures(),
    });
  }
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
