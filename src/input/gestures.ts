/**
 * Pointer gesture arbitration (plan §8.2, §8.3; M1-3).
 *
 * Rules, all of which the tests pin down:
 *
 * - **One finger pans.** The Hand tool is the default; a single touch drags the
 *   canvas.
 * - **A second finger cancels the first gesture and starts a pinch.** This is
 *   palm rejection for the *stroke*: a palm landing mid-stroke must void the
 *   stroke rather than drag the camera and smear ink. The caller gets an explicit
 *   `cancel` and resets its overlay.
 * - **A pen owns the gesture.** While a stylus is down, touch input is ignored
 *   entirely, so a resting hand cannot pinch the canvas mid-sentence.
 * - **A third pointer is ignored**, so a dropped-then-re-added finger cannot
 *   restart the pinch mid-gesture and translate the document.
 *
 * Everything here is pure data in, pure data out: no DOM, no allocation of
 * listeners. The adapter in `attach.ts` does the wiring.
 */

export interface PointerSample {
  readonly id: number;
  readonly xPx: number;
  readonly yPx: number;
  readonly pointerType: 'touch' | 'pen' | 'mouse';
  readonly isDown: boolean;
}

export type CancelReason = 'second-pointer' | 'pointercancel' | 'lost-capture';

export type GestureUpdate =
  | { readonly kind: 'none' }
  | { readonly kind: 'pan'; readonly deltaXPx: number; readonly deltaYPx: number }
  | {
      readonly kind: 'pinch';
      /** Scale relative to the previous update; 1 means no zoom change. */
      readonly scale: number;
      /** Midpoint of the two pointers, in CSS pixels. */
      readonly focalXPx: number;
      readonly focalYPx: number;
      /** How far the midpoint moved since the previous update. */
      readonly deltaXPx: number;
      readonly deltaYPx: number;
    }
  | { readonly kind: 'cancel'; readonly reason: CancelReason };

/** A cancel update; a named constant because several paths return it. */
export function cancelUpdate(reason: CancelReason): GestureUpdate {
  return { kind: 'cancel', reason };
}

interface ActivePointer {
  xPx: number;
  yPx: number;
  readonly pointerType: PointerSample['pointerType'];
}

const NO_UPDATE: GestureUpdate = { kind: 'none' };

/**
 * Tracks down pointers and turns their movement into pan/pinch updates.
 *
 * Call `apply` for every pointer event and `cancel` for OS interruptions. The
 * recognizer keeps only positions, so it allocates nothing per frame.
 */
export class GestureRecognizer {
  private readonly active = new Map<number, ActivePointer>();
  private lastMidpoint: { xPx: number; yPx: number } | null = null;
  private lastDistance = 0;
  private gestureOwner: PointerSample['pointerType'] | null = null;

  /**
   * Folds one pointer event into the gesture state.
   *
   * @param sample - The pointer position and phase.
   * @returns The gesture implied by this event.
   */
  apply(sample: PointerSample): GestureUpdate {
    if (!sample.isDown) {
      return this.release(sample.id);
    }
    const existing = this.active.get(sample.id);
    if (existing === undefined) {
      return this.press(sample);
    }
    return this.drag(sample);
  }

  /**
   * Aborts the current gesture.
   *
   * @param reason - Why the gesture ended abnormally.
   * @returns A `cancel` update, always.
   */
  cancel(reason: CancelReason): GestureUpdate {
    this.reset();
    return cancelUpdate(reason);
  }

  /** Number of pointers currently down. */
  pointerCount(): number {
    return this.active.size;
  }

  /** The pointer type that owns the current gesture, if any. */
  activePointerType(): PointerSample['pointerType'] | undefined {
    return this.gestureOwner ?? undefined;
  }

  private press(sample: PointerSample): GestureUpdate {
    const owner = this.gestureOwner;
    if (owner === 'pen' && sample.pointerType !== 'pen') {
      // A palm while the stylus is down is not input.
      return NO_UPDATE;
    }
    if (this.active.size >= 2) {
      // A third pointer must not restart the pinch.
      return NO_UPDATE;
    }
    if (this.active.size === 1 && sample.pointerType === 'pen') {
      return NO_UPDATE;
    }
    if (this.active.size === 1) {
      // Second finger: void the pan and hand over to a pinch.
      this.active.set(sample.id, {
        xPx: sample.xPx,
        yPx: sample.yPx,
        pointerType: sample.pointerType,
      });
      this.seedPinch();
      return cancelUpdate('second-pointer');
    }
    this.active.set(sample.id, {
      xPx: sample.xPx,
      yPx: sample.yPx,
      pointerType: sample.pointerType,
    });
    this.gestureOwner = sample.pointerType;
    return NO_UPDATE;
  }

  private drag(sample: PointerSample): GestureUpdate {
    const pointer = this.active.get(sample.id);
    if (pointer === undefined) {
      return NO_UPDATE;
    }
    const deltaXPx = sample.xPx - pointer.xPx;
    const deltaYPx = sample.yPx - pointer.yPx;
    pointer.xPx = sample.xPx;
    pointer.yPx = sample.yPx;

    if (this.active.size === 1) {
      return { kind: 'pan', deltaXPx, deltaYPx };
    }
    return this.pinch();
  }

  private release(id: number): GestureUpdate {
    if (!this.active.has(id)) {
      return NO_UPDATE;
    }
    this.active.delete(id);
    if (this.active.size === 0) {
      this.reset();
      return NO_UPDATE;
    }
    // Dropping to one finger re-seeds the baseline for whichever finger remains,
    // so the next event does not report a scale jump from a stale distance.
    this.seedPinch();
    return cancelUpdate('second-pointer');
  }

  private pinch(): GestureUpdate {
    // Destructured without an intermediate array: this runs on every pointer
    // move during a pinch, and the hot path must not allocate (plan §4.2
    // invariant 6).
    const [first, second] = this.active.values();
    if (first === undefined || second === undefined) {
      return NO_UPDATE;
    }
    const focalXPx = (first.xPx + second.xPx) / 2;
    const focalYPx = (first.yPx + second.yPx) / 2;
    const distance = Math.hypot(second.xPx - first.xPx, second.yPx - first.yPx);
    const previous = this.lastMidpoint ?? { xPx: focalXPx, yPx: focalYPx };
    const scale = this.lastDistance > 0 && distance > 0 ? distance / this.lastDistance : 1;
    this.lastMidpoint = { xPx: focalXPx, yPx: focalYPx };
    this.lastDistance = distance;
    return {
      kind: 'pinch',
      scale,
      focalXPx,
      focalYPx,
      deltaXPx: focalXPx - previous.xPx,
      deltaYPx: focalYPx - previous.yPx,
    };
  }

  private seedPinch(): void {
    const [first, second] = this.active.values();
    if (first === undefined || second === undefined) {
      this.lastMidpoint = null;
      this.lastDistance = 0;
      return;
    }
    this.lastMidpoint = {
      xPx: (first.xPx + second.xPx) / 2,
      yPx: (first.yPx + second.yPx) / 2,
    };
    this.lastDistance = Math.hypot(second.xPx - first.xPx, second.yPx - first.yPx);
  }

  private reset(): void {
    this.active.clear();
    this.lastMidpoint = null;
    this.lastDistance = 0;
    this.gestureOwner = null;
  }
}
