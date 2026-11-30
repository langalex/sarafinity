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
 *   stroke, its moves append samples, its up commits. A pen outranks touch, so
 *   it takes over a touch stroke rather than being blocked by one.
 * - **A palm while the pen draws is not input.** It is tracked for the gesture
 *   recognizer's bookkeeping but never cancels the stroke (plan §8.2).
 * - **A finger draws when the tool draws, and pans only on the Hand tool.**
 *   Modifier-free one-finger input is the tool's when the tool is a drawing
 *   tool; M2's tool is the pen and there is no Hand tool, so a finger tap is
 *   ink. A second *finger* is **always** a gesture: it cancels the stroke in
 *   progress (palm rejection) rather than smearing ink.
 * - **A mouse draws with the button held.** Mouse input never pans implicitly;
 *   panning is wheel or keyboard.
 * - **A lost pointer or a `pointercancel` voids the stroke**, but only for the
 *   pointer that was drawing. A dangling stroke is worse than no stroke: it
 *   looks like the app ignored the pen lift.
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
   * Cleared permanently when a second *touch* lands: the rest of the gesture is
   * a camera gesture, and no later sample of it may start ink. Re-armed when
   * every pointer lifts, so the next gesture is judged afresh.
   */
  private drawingEnabled = true;
  /**
   * Whether the pointer that started the current stroke is a stylus.
   *
   * A pen stroke outranks touch entirely: a palm landing mid-sentence must not
   * cancel it (plan §8.2). Only a touch pointer that began the stroke yields to
   * a later one, which is the palm-rejection / two-finger-gesture transition.
   */
  private drawingWithPen = false;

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
    if (sample.pointerType === 'pen') {
      return this.penDown(sample);
    }
    if (this.drawingPointerId !== null) {
      return this.touchDownWhileDrawing();
    }
    if (!this.drawingEnabled) {
      // The gesture that lost the stroke is still down; a further press must not
      // start a new one mid-pinch.
      return true;
    }
    this.beginStroke(sample);
    return false;
  }

  /** A stylus press: the pen always draws and outranks any touch stroke. */
  private penDown(sample: ToolPointerSample): boolean {
    if (this.drawingPointerId === sample.id) {
      return false;
    }
    // A touch stroke belongs to the palm that started it; the pen supersedes it.
    if (this.host.isDrawing()) {
      this.host.cancel();
    }
    this.drawingEnabled = true;
    this.drawingWithPen = true;
    this.beginStroke(sample);
    return false;
  }

  /** A touch press while something is already drawing. */
  private touchDownWhileDrawing(): boolean {
    if (this.drawingWithPen) {
      // A palm landing mid-sentence is not input, for the tool or the camera.
      // Its later moves and lift are ignored until it leaves the glass. The
      // recognizer also ignores it: it never tracks a touch press while a pen
      // owns the gesture, so this needs no bookkeeping of its own.
      return false;
    }
    // A second *touch* is a camera gesture: void the stroke first, then hand the
    // rest of the gesture to the recognizer (plan §8.2).
    if (this.host.isDrawing()) {
      this.host.cancel();
    }
    this.drawingEnabled = false;
    this.drawingPointerId = null;
    this.host.requestFrame();
    return true;
  }

  /** Starts the stroke a pointer owns. */
  private beginStroke(sample: ToolPointerSample): void {
    this.drawingPointerId = sample.id;
    this.host.begin(this.host.toWorld(sample.xPx, sample.yPx, sample.pressure));
    this.host.requestFrame();
  }

  /**
   * Handles a pointer-move, appending every coalesced sample.
   *
   * A move from a pointer that is not drawing belongs to the camera whenever no
   * stroke is active. That includes a gesture that was *disarmed* by a second
   * finger: returning `false` there (treating the move as tool input) is what
   * once made an iPad pinch do nothing — the stroke was voided, but neither
   * finger's movement ever reached the recognizer, so the camera stayed still.
   * While a stroke *is* active, another pointer's move is hover input and must
   * not pan the canvas out from under the ink.
   *
   * @param sample - The pointer sample, with its coalesced batch.
   * @returns True when the gesture recognizer should also process it.
   */
  pointerMove(sample: ToolPointerSample): boolean {
    if (this.drawingPointerId !== sample.id) {
      // A palm's move while a pen stroke is active is neither ink nor camera:
      // the pen owns the canvas (plan §8.2). With no stroke active, a non-drawing
      // pointer's move belongs to the camera — including the fingers of a pinch
      // that took over from a touch stroke.
      return this.drawingPointerId === null && !this.drawingWithPen;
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
      // A palm's lift is not camera input either; with no pen stroke active a
      // non-drawing pointer's lift is.
      return this.drawingPointerId === null && !this.drawingWithPen;
    }
    this.host.end(this.host.toWorld(sample.xPx, sample.yPx, sample.pressure));
    this.drawingPointerId = null;
    this.drawingWithPen = false;
    this.host.requestFrame();
    return false;
  }

  /**
   * Handles a `pointercancel` or a lost capture, voiding any stroke.
   *
   * @param pointerId - The cancelled pointer, when the platform reports one. A
   *   palm's cancellation must not void the pen's stroke, so the id is matched
   *   against the drawing pointer. Omitting it voids any stroke, which is the
   *   correct interpretation of the old argument-less call.
   * @returns True when the gesture recognizer should also cancel.
   */
  pointerCancel(pointerId?: number): boolean {
    if (pointerId !== undefined && this.drawingPointerId !== pointerId) {
      // A pointer that was not drawing (a palm cancelled by the OS, say) cannot
      // void ink. It is still a camera cancel: the recognizer forgets it.
      return true;
    }
    if (this.drawingPointerId !== null) {
      this.host.cancel();
      this.drawingPointerId = null;
      this.drawingWithPen = false;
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
    this.drawingWithPen = false;
  }

  /** The pointer id currently drawing, or `null`. */
  activePointer(): number | null {
    return this.drawingPointerId;
  }
}
