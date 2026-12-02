/**
 * Triple-tap detection for the perf HUD (plan §10.1).
 *
 * The HUD is a debug affordance with no visible trigger: this is the touch path
 * that reveals it on an iPad with no keyboard, where the `?hud=1` URL is
 * unreachable once the app is installed. A triple-tap is three taps within a
 * time window and a small movement radius; anything slower or wider is a drag
 * or a stray tap and must not fire.
 *
 * Determinism (AGENTS.md §1 rule 6): every timestamp is the caller's
 * `event.timeStamp`, passed in. This module never reads `Date.now()`, so the
 * tests drive it with plain numbers.
 *
 * Pure data in, boolean out — the adapter that attaches DOM listeners lives in
 * the composition root, where the HUD it toggles already lives.
 */

/** A pointer position and the event's `timeStamp`, in CSS pixels and ms. */
export interface TapSample {
  readonly xPx: number;
  readonly yPx: number;
  readonly timestampMs: number;
}

export type TapPhase = 'down' | 'up';

/** Maximum time from the first tap to the third, in milliseconds. */
const DEFAULT_WINDOW_MS = 400;
/** Maximum movement, in CSS pixels, for a press and its release to count as a tap. */
const DEFAULT_SLOP_PX = 24;

/** The anchor of the current sequence: where it started and when it last tapped. */
interface Sequence {
  /** First tap of the sequence; every tap must stay within slop of it. */
  readonly xPx: number;
  readonly yPx: number;
  /** Timestamp of the most recent tap, for the inter-tap gap. */
  lastTapMs: number;
}

/**
 * Counts taps and reports the third.
 *
 * A tap is a press and release at the same place; only the release can complete
 * one, so a press the user drags away does not count. The sequence restarts
 * whenever a tap is too late or lands too far from the first, which is what keeps
 * three separate taps anywhere on the canvas from opening the HUD.
 */
export class TripleTapDetector {
  private readonly windowMs: number;
  private readonly slopPx: number;
  /** Current sequence; `null` between sequences and after firing. */
  private sequence: Sequence | null = null;
  /** Completed taps in the current sequence, 1..3. */
  private tapCount = 0;
  private press: TapSample | null = null;

  /**
   * @param windowMs - Longest acceptable span from first tap to third.
   * @param slopPx - Largest movement, per tap, that still counts as a tap.
   */
  constructor(windowMs: number = DEFAULT_WINDOW_MS, slopPx: number = DEFAULT_SLOP_PX) {
    this.windowMs = windowMs;
    this.slopPx = slopPx;
  }

  /**
   * Folds one pointer phase into the count.
   *
   * @param sample - Position and timestamp from the event.
   * @param phase - Whether this is a press or a release.
   * @returns True exactly on the release that completes a triple tap. The
   *   sequence has reset by then, so a fourth tap starts over.
   */
  apply(sample: TapSample, phase: TapPhase): boolean {
    if (phase === 'down') {
      this.press = sample;
      return false;
    }
    return this.release(sample);
  }

  /** Counts a release, if it completed a stationary tap within the window. */
  private release(sample: TapSample): boolean {
    const press = this.press;
    this.press = null;
    // A release that moved away from its press was a drag, not a tap.
    if (press === null || !within(press, sample, this.slopPx)) {
      return false;
    }
    return this.commitTap(sample);
  }

  /**
   * Advances the sequence and returns true when this tap was the third.
   *
   * The window is the maximum gap between **consecutive** taps, and every tap
   * must stay within slop of the sequence's first, so three taps held loosely
   * together still count while three slow or scattered taps do not.
   */
  private commitTap(sample: TapSample): boolean {
    const sequence = this.sequence;
    if (sequence === null || this.isStale(sequence, sample)) {
      // A late or distant tap begins a new sequence rather than extending one.
      this.sequence = { xPx: sample.xPx, yPx: sample.yPx, lastTapMs: sample.timestampMs };
      this.tapCount = 1;
      return false;
    }
    sequence.lastTapMs = sample.timestampMs;
    this.tapCount += 1;
    if (this.tapCount < 3) {
      return false;
    }
    // Reset on firing so a continuing sequence cannot fire on every later tap.
    this.sequence = null;
    this.tapCount = 0;
    return true;
  }

  /** Whether `sample` is too late or too far to extend `sequence`. */
  private isStale(sequence: Sequence, sample: TapSample): boolean {
    return (
      sample.timestampMs - sequence.lastTapMs > this.windowMs ||
      !within(sequence, sample, this.slopPx)
    );
  }
}

/**
 * Whether two positions are within `slopPx` of each other.
 *
 * @returns True when the straight-line distance is at most `slopPx`.
 */
function within(
  a: { readonly xPx: number; readonly yPx: number },
  b: { readonly xPx: number; readonly yPx: number },
  slopPx: number,
): boolean {
  return Math.hypot(b.xPx - a.xPx, b.yPx - a.yPx) <= slopPx;
}
