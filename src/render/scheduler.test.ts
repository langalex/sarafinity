import { describe, expect, it } from 'vite-plus/test';
import { FrameScheduler, type FrameHost } from './scheduler.ts';

/**
 * A manual frame host: nothing runs until the test pumps `runFrame`, so the
 * scheduler's wake/idle behaviour is observable without timers (AGENTS.md §8.2 —
 * tests are deterministic, no sleeps).
 */
class ManualFrameHost implements FrameHost {
  requestCount = 0;
  private pending: ((timestampMs: number) => void) | null = null;
  private clockMs = 0;

  request(_callback: (timestampMs: number) => void): void {
    this.requestCount += 1;
    this.pending = _callback;
  }

  cancel(): void {
    this.pending = null;
  }

  get isScheduled(): boolean {
    return this.pending !== null;
  }

  /** Advances the clock by `deltaMs` and runs the pending callback, if any. */
  runFrame(deltaMs = 16.7): boolean {
    const callback = this.pending;
    if (callback === null) {
      return false;
    }
    this.pending = null;
    this.clockMs += deltaMs;
    callback(this.clockMs);
    return true;
  }
}

function build(): { host: ManualFrameHost; scheduler: FrameScheduler; frames: number[] } {
  const host = new ManualFrameHost();
  const frames: number[] = [];
  const scheduler = new FrameScheduler({
    request: (callback) => {
      host.request(callback);
    },
    cancel: () => {
      host.cancel();
    },
    onFrame: (timestampMs) => {
      frames.push(timestampMs);
    },
  });
  return { host, scheduler, frames };
}

describe('FrameScheduler', () => {
  it('does not schedule a frame until something requests one', () => {
    const { host } = build();
    expect(host.isScheduled).toBe(false);
    expect(host.requestCount).toBe(0);
  });

  it('runs the frame callback once per scheduled frame', () => {
    const { host, scheduler, frames } = build();
    scheduler.requestFrame();
    host.runFrame();
    expect(frames).toHaveLength(1);
  });

  it('is idempotent: repeated requests within a frame schedule one rAF (plan §4.2 inv. 2)', () => {
    const { host, scheduler, frames } = build();
    for (let i = 0; i < 50; i += 1) {
      scheduler.requestFrame();
    }
    expect(host.requestCount).toBe(1);
    host.runFrame();
    expect(frames).toHaveLength(1);
  });

  it('stops scheduling once idle, so a static document burns no CPU (plan §4.2 inv. 9)', () => {
    const { host, scheduler } = build();
    scheduler.requestFrame();
    host.runFrame();
    // Nothing requested another frame, so no rAF is outstanding.
    expect(host.isScheduled).toBe(false);
    expect(host.requestCount).toBe(1);
  });

  it('keeps animating while a frame asks for the next one', () => {
    const { host, scheduler } = build();
    let ran = 0;
    let remaining = 3;
    scheduler.setFrameHandler(() => {
      ran += 1;
      remaining -= 1;
      if (remaining > 0) {
        scheduler.requestFrame();
      }
    });
    scheduler.requestFrame();
    host.runFrame();
    host.runFrame();
    host.runFrame();
    expect(ran).toBe(3);
    expect(host.isScheduled).toBe(false);
  });

  it('wakes from idle on a request', () => {
    const { host, scheduler } = build();
    scheduler.requestFrame();
    host.runFrame();
    expect(host.isScheduled).toBe(false);
    scheduler.requestFrame();
    expect(host.isScheduled).toBe(true);
  });

  it('reports frame timings so the HUD can show p50/p95', () => {
    const { host, scheduler } = build();
    // The first frame has no predecessor, so it records no delta; four frames
    // yield three timing samples.
    for (const deltaMs of [0, 8, 10, 30]) {
      scheduler.requestFrame();
      host.runFrame(deltaMs);
    }
    const stats = scheduler.stats();
    expect(stats.sampleCount).toBe(3);
    expect(stats.p50Ms).toBe(10);
    // p95 of three samples interpolates toward the max.
    expect(stats.p95Ms).toBeGreaterThanOrEqual(10);
    expect(stats.maxMs).toBe(30);
    expect(stats.overBudgetCount).toBeGreaterThanOrEqual(1);
  });

  it('uses the injected budget for over-budget counting rather than a hard-coded 16.6', () => {
    const host = new ManualFrameHost();
    const scheduler = new FrameScheduler({
      request: (callback) => {
        host.request(callback);
      },
      cancel: () => {
        host.cancel();
      },
      onFrame: () => undefined,
      budgetMs: 8.34,
    });
    // Two frames: the first establishes the baseline timestamp.
    scheduler.requestFrame();
    host.runFrame(0);
    scheduler.requestFrame();
    host.runFrame(10);
    expect(scheduler.stats().overBudgetCount).toBe(1);
  });

  it('reports whether another frame is already queued', () => {
    // The HUD relies on this to flush its final readout before the loop idles; a
    // throttled skip on the last frame would leave a stale value on screen.
    const { host, scheduler } = build();
    expect(scheduler.isFrameScheduled()).toBe(false);
    scheduler.requestFrame();
    expect(scheduler.isFrameScheduled()).toBe(true);
    host.runFrame();
    expect(scheduler.isFrameScheduled()).toBe(false);
  });

  it('reports a scheduled frame when the handler asks for another', () => {
    const { host, scheduler } = build();
    scheduler.setFrameHandler(() => {
      scheduler.requestFrame();
    });
    scheduler.requestFrame();
    host.runFrame();
    expect(scheduler.isFrameScheduled()).toBe(true);
  });

  it('reports zero samples before the first frame', () => {
    const { scheduler } = build();
    const stats = scheduler.stats();
    expect(stats.sampleCount).toBe(0);
    expect(stats.p50Ms).toBe(0);
    expect(stats.p95Ms).toBe(0);
  });

  it('bounds the timing ring so a long session does not grow memory', () => {
    const { host, scheduler } = build();
    for (let i = 0; i < 1000; i += 1) {
      scheduler.requestFrame();
      host.runFrame();
    }
    expect(scheduler.stats().sampleCount).toBeLessThanOrEqual(240);
  });

  it('updates the budget when the measured refresh rate changes (thermal drop)', () => {
    const { host, scheduler } = build();
    scheduler.setBudgetMs(16.68);
    scheduler.requestFrame();
    host.runFrame(12);
    expect(scheduler.stats().overBudgetCount).toBe(0);
    scheduler.setBudgetMs(8.34);
    scheduler.requestFrame();
    host.runFrame(12);
    expect(scheduler.stats().overBudgetCount).toBe(1);
  });

  it('does not re-enter a frame while one is running', () => {
    const host = new ManualFrameHost();
    let depth = 0;
    let maxDepth = 0;
    const scheduler = new FrameScheduler({
      request: (callback) => {
        host.request(callback);
      },
      cancel: () => {
        host.cancel();
      },
      onFrame: () => {
        depth += 1;
        maxDepth = Math.max(maxDepth, depth);
        // A subsystem requesting a frame mid-frame must not recurse.
        scheduler.requestFrame();
        depth -= 1;
      },
    });
    scheduler.requestFrame();
    host.runFrame();
    expect(maxDepth).toBe(1);
    expect(host.requestCount).toBe(2);
  });

  it('can be stopped, cancelling an outstanding frame', () => {
    const { host, scheduler, frames } = build();
    scheduler.requestFrame();
    scheduler.stop();
    expect(host.isScheduled).toBe(false);
    expect(frames).toHaveLength(0);
  });

  it('a stopped scheduler ignores further requests until restarted', () => {
    const { host, scheduler, frames } = build();
    scheduler.stop();
    scheduler.requestFrame();
    expect(host.isScheduled).toBe(false);
    scheduler.start();
    scheduler.requestFrame();
    host.runFrame();
    expect(frames).toHaveLength(1);
  });
});
