import { describe, expect, it } from 'vite-plus/test';
import { TripleTapDetector, type TapSample } from './triple-tap.ts';

/** A pointer position at a given `event.timeStamp`, in CSS pixels. */
function at(xPx: number, yPx: number, timestampMs: number): TapSample {
  return { xPx, yPx, timestampMs };
}

/** Applies a full tap (down then up at the same place) and reports whether it fired. */
function tap(detector: TripleTapDetector, sample: TapSample): boolean {
  detector.apply(sample, 'down');
  return detector.apply(sample, 'up');
}

describe('TripleTapDetector', () => {
  it('does not fire for a single tap', () => {
    const detector = new TripleTapDetector();
    expect(tap(detector, at(100, 100, 0))).toBe(false);
  });

  it('fires on the third tap when the taps are close in time and place', () => {
    const detector = new TripleTapDetector();
    expect(tap(detector, at(100, 100, 0))).toBe(false);
    expect(tap(detector, at(102, 99, 120))).toBe(false);
    expect(tap(detector, at(101, 101, 240))).toBe(true);
  });

  it('starts over when the gap between taps exceeds the window', () => {
    const detector = new TripleTapDetector();
    expect(tap(detector, at(100, 100, 0))).toBe(false);
    // 500 ms is beyond the 400 ms window: the first tap is forgotten, this is a
    // new first tap.
    expect(tap(detector, at(100, 100, 500))).toBe(false);
    // Another full window later: still a new sequence, not the third tap.
    expect(tap(detector, at(100, 100, 1000))).toBe(false);
  });

  it('counts a gap exactly at the window boundary', () => {
    const detector = new TripleTapDetector();
    expect(tap(detector, at(100, 100, 0))).toBe(false);
    expect(tap(detector, at(100, 100, 400))).toBe(false);
    expect(tap(detector, at(100, 100, 800))).toBe(true);
  });

  it('measures the window between consecutive taps, not first to third', () => {
    const detector = new TripleTapDetector();
    expect(tap(detector, at(100, 100, 0))).toBe(false);
    // Each gap is 350 ms: three taps held loosely still count as a triple tap.
    expect(tap(detector, at(100, 100, 350))).toBe(false);
    expect(tap(detector, at(100, 100, 700))).toBe(true);
  });

  it('starts over when a tap lands beyond the slop from the first tap', () => {
    const detector = new TripleTapDetector();
    expect(tap(detector, at(100, 100, 0))).toBe(false);
    // 40 px away is a drag across the canvas, not part of the same triple tap.
    expect(tap(detector, at(140, 100, 100))).toBe(false);
    expect(tap(detector, at(141, 100, 200))).toBe(false);
  });

  it('does not count a release that moved beyond the slop from its press', () => {
    const detector = new TripleTapDetector();
    detector.apply(at(100, 100, 0), 'down');
    detector.apply(at(160, 100, 50), 'up');
    detector.apply(at(100, 100, 100), 'down');
    detector.apply(at(100, 100, 120), 'up');
    // Only one real tap so far; a fourth would be needed to fire.
    expect(tap(detector, at(100, 100, 200))).toBe(false);
  });

  it('ignores a release with no preceding press', () => {
    const detector = new TripleTapDetector();
    expect(detector.apply(at(100, 100, 0), 'up')).toBe(false);
  });

  it('requires three fresh taps after firing', () => {
    const detector = new TripleTapDetector();
    tap(detector, at(100, 100, 0));
    tap(detector, at(100, 100, 100));
    expect(tap(detector, at(100, 100, 200))).toBe(true);
    // The sequence reset on firing: these two are a new first and second tap.
    expect(tap(detector, at(100, 100, 300))).toBe(false);
    expect(tap(detector, at(100, 100, 400))).toBe(false);
    expect(tap(detector, at(100, 100, 500))).toBe(true);
  });
});
