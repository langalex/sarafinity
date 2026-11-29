/**
 * The single rAF loop (plan §4.2 invariant 2, M1-2).
 *
 * Every subsystem that needs the screen to change calls `requestFrame()`; that
 * is the *only* way a frame is scheduled. Nobody calls `requestAnimationFrame`
 * directly, so there is exactly one loop and it stops when idle (invariant 9).
 *
 * The loop deliberately does not know what a camera or a tile is: it owns
 * timing, the idle transition, and frame statistics. That keeps it testable with
 * a fake host and keeps the render policy in the compositor.
 */

/** The rAF surface, injected so tests can drive frames deterministically. */
export interface FrameHost {
  request(callback: (timestampMs: number) => void): void;
  cancel(): void;
}

export interface SchedulerStats {
  /** Samples currently retained in the timing ring. */
  readonly sampleCount: number;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly maxMs: number;
  /** Frames slower than the current budget — the dropped-frame proxy. */
  readonly overBudgetCount: number;
}

export interface SchedulerOptions {
  readonly request: (callback: (timestampMs: number) => void) => void;
  readonly cancel: () => void;
  /** Runs once per frame. May call `requestFrame()` to keep animating. */
  readonly onFrame: (timestampMs: number) => void;
  /** Frame budget in ms; defaults to 60 Hz until the refresh rate is measured. */
  readonly budgetMs?: number;
}

/**
 * Ring size for frame timings.
 *
 * 240 frames is four seconds at 60 Hz: enough for a stable p95 in the HUD,
 * bounded so an all-day session does not grow memory (plan §4.2 invariant 6).
 */
const TIMING_RING = 240;

/** Default budget: one 60 Hz frame, replaced once the real rate is measured. */
const DEFAULT_BUDGET_MS = 1000 / 60;

export class FrameScheduler {
  private readonly host: FrameHost;
  private frameHandler: (timestampMs: number) => void;
  private budgetMs: number;
  private scheduled = false;
  private running = false;
  private inFrame = false;
  /**
   * Whether a frame has run yet. A boolean, not `lastTimestampMs !== 0`: a rAF
   * timestamp of 0 is legal (a fake host starts its clock there), and using 0 as
   * the sentinel would silently drop the second frame's timing sample.
   */
  private hasLastTimestamp = false;
  private lastTimestampMs = 0;
  private readonly deltas = new Float64Array(TIMING_RING);
  private deltaCount = 0;
  private deltaCursor = 0;
  private overBudgetCount = 0;

  constructor(options: SchedulerOptions) {
    this.host = { request: options.request, cancel: options.cancel };
    this.frameHandler = options.onFrame;
    this.budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
    this.running = true;
  }

  /**
   * Requests the next frame. Idempotent: N calls before the frame runs schedule
   * exactly one rAF (invariant 2).
   */
  requestFrame(): void {
    if (this.scheduled || !this.running) {
      return;
    }
    this.scheduled = true;
    this.host.request(this.tick);
  }

  /** Swaps the per-frame handler, e.g. when the app mounts a compositor. */
  setFrameHandler(handler: (timestampMs: number) => void): void {
    this.frameHandler = handler;
  }

  /**
   * Updates the frame budget, typically after refresh-rate detection.
   *
   * @param budgetMs - The new budget in milliseconds; non-finite values reverted.
   */
  setBudgetMs(budgetMs: number): void {
    if (Number.isFinite(budgetMs) && budgetMs > 0) {
      this.budgetMs = budgetMs;
    }
  }

  /** Halts the loop and cancels any outstanding frame. */
  stop(): void {
    this.running = false;
    if (this.scheduled) {
      this.host.cancel();
      this.scheduled = false;
    }
  }

  /** Resumes after {@link stop}. */
  start(): void {
    this.running = true;
  }

  /**
   * Whether another frame is already queued.
   *
   * The HUD uses this to flush its final readout: a throttled HUD that skips
   * its last write, then sees the loop go idle, would display a stale value
   * forever.
   */
  isFrameScheduled(): boolean {
    return this.scheduled;
  }

  /** Frame statistics for the perf HUD (plan §10.1). */
  stats(): SchedulerStats {
    return {
      sampleCount: this.deltaCount,
      p50Ms: this.percentile(50),
      p95Ms: this.percentile(95),
      maxMs: this.maxDelta(),
      overBudgetCount: this.overBudgetCount,
    };
  }

  private readonly tick = (timestampMs: number): void => {
    this.scheduled = false;
    // A subsystem may call requestFrame() from inside onFrame; guard the reentry
    // so two rAFs can never be outstanding for one frame.
    if (this.inFrame) {
      return;
    }
    this.inFrame = true;
    try {
      this.recordFrame(timestampMs);
      this.frameHandler(timestampMs);
    } finally {
      this.inFrame = false;
    }
  };

  private recordFrame(timestampMs: number): void {
    if (this.hasLastTimestamp) {
      const delta = timestampMs - this.lastTimestampMs;
      this.deltas[this.deltaCursor] = delta;
      this.deltaCursor = (this.deltaCursor + 1) % TIMING_RING;
      this.deltaCount = Math.min(this.deltaCount + 1, TIMING_RING);
      if (delta > this.budgetMs) {
        this.overBudgetCount += 1;
      }
    }
    this.hasLastTimestamp = true;
    this.lastTimestampMs = timestampMs;
  }

  private maxDelta(): number {
    let max = 0;
    for (let i = 0; i < this.deltaCount; i += 1) {
      const value = this.deltas[i] ?? 0;
      if (value > max) {
        max = value;
      }
    }
    return max;
  }

  private percentile(p: number): number {
    if (this.deltaCount === 0) {
      return 0;
    }
    const sorted = Array.from(this.deltas.subarray(0, this.deltaCount)).sort((a, b) => a - b);
    const index = (p / 100) * (sorted.length - 1);
    const lower = Math.floor(index);
    const upper = Math.ceil(index);
    const lowerValue = sorted[lower] ?? 0;
    const upperValue = sorted[upper] ?? lowerValue;
    return lowerValue + (upperValue - lowerValue) * (index - lower);
  }
}
