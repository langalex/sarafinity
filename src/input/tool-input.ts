/**
 * Routing pointer events to the active tool (plan §7, §8.2; M2-4).
 *
 * Input has two mutually exclusive consumers: the camera (pan/pinch) and the
 * tool (ink). Deciding between them is the arbitration logic plan §8.2
 * specifies, and it lives here rather than in `attach.ts` so the rules are
 * testable without a DOM and so a gesture handler never grows a tool
 * dependency it only sometimes uses.
 *
 * The rules, all of which the tests pin down:
 *
 * - **A pen always draws.** A stylus owns the pointer: its down begins a
 *   stroke, its moves append samples, its up commits.
 * - **A finger draws when the tool draws, and pans only on the Hand tool.**
 *   Modifier-free one-finger input is the tool's when the tool is a drawing
 *   tool; M2's tool is the pen and there is no Hand tool, so a finger tap is
 *   ink. A second finger is **always** a gesture: it cancels the stroke in
 *   progress (palm rejection) rather than smearing ink.
 * - **A mouse draws with the button held.** Mouse input never pans implicitly;
 *   panning is wheel or keyboard.
 * - **A lost pointer or a `pointercancel` voids the stroke.** A dangling stroke
 *   is worse than no stroke: it looks like the app ignored the pen lift.
 *
 * This module is pure routing over a small host interface. It does not know
 * about tiles, canvases, or the camera's geometry — only screen→world, which it
 * delegates to a callback.
 */

import type { PointerSample } from './gestures.ts';
import type { PenSample } from '../tools/index.ts';

/** What the router is allowed to do; the app supplies the real implementations. */
export interface ToolHost {
  /** Folds screen pixels into a world sample. */
  readonly toWorld: (xPx: number, yPx: number, pressure: number | undefined) => PenSample;
  /** Starts a stroke. */
  readonly begin: (sample: PenSample) => void;
  /** Appends a coalesced batch. */
  readonly update: (samples: readonly PenSample[]) => void;
  /** Commits at this sample. */
  readonly end: (sample: PenSample) => void;
  /** Discards the stroke in progress. */
  readonly cancel: () => void;
  /** True while a stroke is being collected. */
  readonly isDrawing: () => boolean;
  /** Asks for the next frame, so the overlay redraws. */
  readonly requestFrame: () => void;
}

/** A pointer sample that also carries pressure and a coalesced batch. */
export interface ToolPointerSample extends PointerSample {
  /** Normalized `[0, 1]`, or `undefined` for input without pressure. */
  readonly pressure?: number;
  /** Every coalesced move since the last flush, oldest first. */
  readonly coalesced?: readonly CoalescedSample[];
}

/** One coalesced pointer position, in CSS pixels. */
export interface CoalescedSample {
  readonly xPx: number;
  readonly yPx: number;
  readonly pressure?: number;
}

/**
 * Decides whether a pointer sample belongs to the tool or the camera, and
 * forwards it.
 *
 * The return value tells the caller whether the gesture recognizer should also
 * see the event. That coupling is the crux of arbitration: a stroke must not
 * also pan the camera, and a pinch must not also draw.
 */
export class ToolInputRouter {
  private readonly host: ToolHost;
  /** The pointer id currently drawing, or `null`. */
  private drawingPointerId: number | null = null;
  /**
   * Whether a stroke is allowed to start for the current gesture.
   *
   * Cleared permanently when a second pointer lands: the rest of the gesture is
   * a camera gesture, and no later sample of it may start ink. Re-armed when
   * every pointer lifts, so the next gesture is judged afresh.
   */
  private drawingEnabled = true;

  constructor(host: ToolHost) {
    this.host = host;
  }

  /**
   * Handles a pointer-down.
   *
   * @param sample - The pointer sample with pressure.
   * @returns True when the gesture recognizer should process it as well. Always
   *   false for the pointer that started drawing, and false once a stroke is in
   *   progress.
   */
  pointerDown(sample: ToolPointerSample): boolean {
    if (this.drawingPointerId !== null) {
      // A second pointer is a camera gesture: void the stroke first (plan §8.2).
      if (this.host.isDrawing()) {
        this.host.cancel();
      }
      this.drawingEnabled = false;
      this.drawingPointerId = null;
      this.host.requestFrame();
      return true;
    }
    if (!this.drawingEnabled) {
      // The gesture that lost the stroke is still down; a further press must not
      // start a new one mid-pinch.
      return true;
    }
    this.drawingPointerId = sample.id;
    this.host.begin(this.host.toWorld(sample.xPx, sample.yPx, sample.pressure));
    this.host.requestFrame();
    return false;
  }

  /**
   * Handles a pointer-move, appending every coalesced sample.
   *
   * @param sample - The pointer sample, with its coalesced batch.
   * @returns True when the gesture recognizer should also process it.
   */
  pointerMove(sample: ToolPointerSample): boolean {
    if (this.drawingPointerId !== sample.id) {
      return this.drawingPointerId === null && this.drawingEnabled;
    }
    const batch = sample.coalesced ?? [];
    const samples = batch.map((point) => this.host.toWorld(point.xPx, point.yPx, point.pressure));
    if (samples.length === 0) {
      // A move with no coalesced payload: use the event position itself, so a
      // platform that does not implement `getCoalescedEvents` still draws.
      samples.push(this.host.toWorld(sample.xPx, sample.yPx, sample.pressure));
    }
    this.host.update(samples);
    this.host.requestFrame();
    return false;
  }

  /**
   * Handles a pointer-up, committing the stroke.
   *
   * @param sample - The pointer sample with pressure.
   * @returns True when the gesture recognizer should also process it.
   */
  pointerUp(sample: ToolPointerSample): boolean {
    if (this.drawingPointerId !== sample.id) {
      return this.drawingPointerId === null && this.drawingEnabled;
    }
    this.host.end(this.host.toWorld(sample.xPx, sample.yPx, sample.pressure));
    this.drawingPointerId = null;
    this.host.requestFrame();
    return false;
  }

  /**
   * Handles a `pointercancel` or a lost capture, voiding any stroke.
   *
   * @returns True when the gesture recognizer should also cancel.
   */
  pointerCancel(): boolean {
    if (this.drawingPointerId !== null) {
      this.host.cancel();
      this.drawingPointerId = null;
      this.drawingEnabled = true;
      this.host.requestFrame();
    }
    return true;
  }

  /**
   * Re-arms drawing after every pointer has lifted.
   *
   * Called when the gesture recognizer reports zero active pointers. Without
   * this, one palm landing would disable ink for the rest of the session.
   */
  releaseAll(): void {
    this.drawingPointerId = null;
    this.drawingEnabled = true;
  }

  /** The pointer id currently drawing, or `null`. */
  activePointer(): number | null {
    return this.drawingPointerId;
  }
}
