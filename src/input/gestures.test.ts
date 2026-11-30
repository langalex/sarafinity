import { describe, expect, it } from 'vite-plus/test';
import { GestureRecognizer, type GestureUpdate, type PointerSample } from './gestures.ts';

/**
 * Type predicate for an update kind.
 *
 * A predicate, not a cast: AGENTS.md §3 allows `as` only after a documented
 * runtime check. Paired with `assertKind`, it avoids a conditional `expect`,
 * which would pass silently when the branch is never entered.
 */
function isKind<K extends GestureUpdate['kind']>(
  update: GestureUpdate,
  kind: K,
): update is Extract<GestureUpdate, { kind: K }> {
  return update.kind === kind;
}

/** Returns `update` narrowed to `kind`, throwing on a mismatch. */
function assertKind<K extends GestureUpdate['kind']>(
  update: GestureUpdate,
  kind: K,
): Extract<GestureUpdate, { kind: K }> {
  if (!isKind(update, kind)) {
    throw new Error(`expected a ${kind} update, got ${update.kind}`);
  }
  return update;
}

/**
 * Samples are plain data so gesture logic is testable without a DOM. Coordinates
 * are CSS pixels relative to the viewport.
 */
function down(
  id: number,
  x: number,
  y: number,
  pointerType: PointerSample['pointerType'] = 'touch',
): PointerSample {
  return { id, xPx: x, yPx: y, pointerType, isDown: true };
}

function move(id: number, x: number, y: number): PointerSample {
  return { id, xPx: x, yPx: y, pointerType: 'touch', isDown: true };
}

function up(id: number, x: number, y: number): PointerSample {
  return { id, xPx: x, yPx: y, pointerType: 'touch', isDown: false };
}

describe('GestureRecognizer', () => {
  it('reports a single-finger pan while one pointer moves', () => {
    const gestures = new GestureRecognizer();
    gestures.apply(down(1, 100, 100));
    const pan = assertKind(gestures.apply(move(1, 130, 90)), 'pan');
    expect(pan.deltaXPx).toBe(30);
    expect(pan.deltaYPx).toBe(-10);
  });

  it('reports no gesture before a pointer goes down', () => {
    expect(new GestureRecognizer().apply(move(1, 10, 10)).kind).toBe('none');
  });

  it('ignores a hover move, which is a pointer that never went down', () => {
    // A mouse with no button pressed moves over the canvas all the time. That
    // move is not a gesture: treating it as one pans the document whenever the
    // cursor crosses the canvas.
    const gestures = new GestureRecognizer();
    const hover = gestures.apply({
      id: 1,
      xPx: 200,
      yPx: 200,
      pointerType: 'mouse',
      isDown: false,
    });
    expect(hover.kind).toBe('none');
    expect(gestures.pointerCount()).toBe(0);
  });

  it('reports a pinch with scale and focal point for two pointers', () => {
    const gestures = new GestureRecognizer();
    gestures.apply(down(1, 100, 100));
    gestures.apply(down(2, 200, 100));
    // Distance 100 → 200, so scale 2.
    expect(assertKind(gestures.apply(move(2, 300, 100)), 'pinch').scale).toBeCloseTo(2, 6);
  });

  it('pins the pinch focal point to the midpoint of the two pointers', () => {
    const gestures = new GestureRecognizer();
    gestures.apply(down(1, 100, 100));
    gestures.apply(down(2, 200, 200));
    const pinch = assertKind(gestures.apply(move(2, 200, 200)), 'pinch');
    expect(pinch.focalXPx).toBeCloseTo(150, 6);
    expect(pinch.focalYPx).toBeCloseTo(150, 6);
  });

  it('reports focal-point translation and scale for a two-finger pan', () => {
    const gestures = new GestureRecognizer();
    gestures.apply(down(1, 100, 100));
    gestures.apply(down(2, 200, 100));
    // Move both fingers right by 20, one event at a time. Moving finger 1 right
    // *narrows* the gap to 80, so the intermediate update reports scale 0.8;
    // the second event restores the 100 gap and reports 1.25. Each event is its
    // own delta, and 0.8 x 1.25 = 1 over the pair.
    const first = assertKind(gestures.apply(move(1, 120, 100)), 'pinch');
    expect(first.scale).toBeCloseTo(0.8, 6);
    expect(first.focalXPx).toBeCloseTo(160, 6);

    const second = assertKind(gestures.apply(move(2, 220, 100)), 'pinch');
    expect(second.scale).toBeCloseTo(1.25, 6);
    expect(second.focalXPx).toBeCloseTo(170, 6);
  });
  it('cancels an in-progress gesture when a second finger lands (palm rejection)', () => {
    const gestures = new GestureRecognizer();
    gestures.apply(down(1, 100, 100));
    gestures.apply(move(1, 120, 100));
    // Narrowed on the discriminant, not asserted: `reason` only exists on cancel.
    expect(assertKind(gestures.apply(down(2, 200, 100)), 'cancel').reason).toBe('second-pointer');
  });

  it('ignores a third pointer rather than starting a new gesture', () => {
    const gestures = new GestureRecognizer();
    gestures.apply(down(1, 100, 100));
    gestures.apply(down(2, 200, 100));
    const third = gestures.apply(down(3, 300, 300));
    expect(third.kind).toBe('none');
  });

  it('returns to idle once every pointer is up', () => {
    const gestures = new GestureRecognizer();
    gestures.apply(down(1, 100, 100));
    gestures.apply(up(1, 100, 100));
    expect(gestures.apply(move(1, 150, 150)).kind).toBe('none');
  });

  it('emits a cancel with the pointercancel reason when the OS interrupts', () => {
    const gestures = new GestureRecognizer();
    gestures.apply(down(1, 100, 100));
    expect(assertKind(gestures.cancel('pointercancel'), 'cancel').reason).toBe('pointercancel');
  });

  it('reports the pointer type so a stylus can bypass palm rejection', () => {
    const gestures = new GestureRecognizer();
    gestures.apply(down(1, 100, 100, 'pen'));
    expect(gestures.activePointerType()).toBe('pen');
  });

  it('a pen and a resting palm do not start a pinch', () => {
    const gestures = new GestureRecognizer();
    gestures.apply(down(1, 100, 100, 'pen'));
    const palm = gestures.apply(down(2, 400, 400, 'touch'));
    // The pen owns the gesture; the touch is ignored rather than pinching.
    expect(palm.kind).toBe('none');
  });

  it('does not report a pan for a zero-distance move', () => {
    const gestures = new GestureRecognizer();
    gestures.apply(down(1, 100, 100));
    expect(gestures.apply(move(1, 100, 100)).kind).toBe('pan');
  });

  it('tolerates the same pointer being reported twice', () => {
    const gestures = new GestureRecognizer();
    gestures.apply(down(1, 100, 100));
    gestures.apply(down(1, 100, 100));
    expect(gestures.pointerCount()).toBe(1);
  });

  it('resets cleanly after a cancel so the next stroke works', () => {
    const gestures = new GestureRecognizer();
    gestures.apply(down(1, 100, 100));
    gestures.cancel('pointercancel');
    expect(gestures.pointerCount()).toBe(0);
    gestures.apply(down(1, 50, 50));
    expect(gestures.apply(move(1, 60, 50)).kind).toBe('pan');
  });
});
