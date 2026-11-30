import { describe, expect, it } from 'vite-plus/test';
import {
  toPointerSample,
  toToolSample,
  toWheelInput,
  type CoalescedPointerEventLike,
  type PointerEventLike,
} from './samples.ts';

/** A pointer event with every field defaulted; override what the case is about. */
function pointerEvent(overrides: Partial<PointerEventLike> = {}): PointerEventLike {
  return {
    pointerId: 1,
    offsetX: 10,
    offsetY: 20,
    pointerType: 'mouse',
    pressure: 0,
    buttons: 0,
    ...overrides,
  };
}

/** One coalesced move sample. */
function coalesced(xPx: number, yPx: number): CoalescedPointerEventLike {
  return { offsetX: xPx, offsetY: yPx, pointerType: 'pen', pressure: 0.5 };
}

describe('toPointerSample press state', () => {
  it('reports a press as down', () => {
    const sample = toPointerSample(pointerEvent({ buttons: 1 }), 'down');
    expect(sample.isDown).toBe(true);
  });

  it('reports a release as not down', () => {
    expect(toPointerSample(pointerEvent({ buttons: 0 }), 'up').isDown).toBe(false);
  });

  it('reports a pressed mouse move as down', () => {
    expect(toPointerSample(pointerEvent({ buttons: 1 }), 'move').isDown).toBe(true);
  });

  it('reports a mouse hover as not down, so crossing the canvas never pans', () => {
    // A mouse with no button held still produces pointermove events. Feeding
    // one to the recognizer as a press made the document follow the cursor.
    expect(toPointerSample(pointerEvent({ buttons: 0 }), 'move').isDown).toBe(false);
  });

  it('reports a hovering pen as not down', () => {
    // Apple Pencil hover reports moves with no contact; a hover must not pan.
    const hover = pointerEvent({ pointerType: 'pen', buttons: 0, pressure: 0 });
    expect(toPointerSample(hover, 'move').isDown).toBe(false);
  });

  it('reports a touch move as down, because touch has no hover state', () => {
    // Some Safari versions report `buttons: 0` on a touch move; treating that
    // as a release would drop a pan the user is still making.
    expect(toPointerSample(pointerEvent({ pointerType: 'touch', buttons: 0 }), 'move').isDown).toBe(
      true,
    );
  });
});

describe('toPointerSample normalization', () => {
  it('narrows an unknown pointer type to touch', () => {
    expect(toPointerSample(pointerEvent({ pointerType: 'future-input' }), 'down').pointerType).toBe(
      'touch',
    );
  });

  it('carries the pointer id and the target-relative position', () => {
    const sample = toPointerSample(pointerEvent({ pointerId: 7, offsetX: 3, offsetY: 4 }), 'down');
    expect(sample).toMatchObject({ id: 7, xPx: 3, yPx: 4 });
  });
});

describe('toToolSample payload', () => {
  it('reads coalesced samples on a move only', () => {
    const batch = [coalesced(1, 2)];
    const withBatch = pointerEvent({
      pointerType: 'pen',
      pressure: 0.5,
      getCoalescedEvents: () => batch,
    });
    expect(toToolSample(withBatch, true, true).coalesced).toHaveLength(1);
    // A down must not read the batch: only the event position starts a stroke.
    expect(toToolSample(withBatch, true, false).coalesced).toBeUndefined();
  });

  it('omits pressure for a mouse, whose value is not a width input', () => {
    expect(toToolSample(pointerEvent({ pressure: 0.5 }), true, false).pressure).toBeUndefined();
  });

  it('clamps a pen pressure into [0, 1]', () => {
    expect(
      toToolSample(pointerEvent({ pointerType: 'pen', pressure: 1.4 }), true, false).pressure,
    ).toBe(1);
  });

  it('omits a non-finite pen pressure', () => {
    const event = pointerEvent({ pointerType: 'pen', pressure: Number.NaN });
    expect(toToolSample(event, true, false).pressure).toBeUndefined();
  });
});

describe('toWheelInput normalization', () => {
  it('narrows the DOM delta mode to a readable union', () => {
    const base = { deltaX: 0, deltaY: 0, ctrlKey: false, metaKey: false, offsetX: 0, offsetY: 0 };
    expect(toWheelInput({ ...base, deltaMode: 0 }).deltaMode).toBe('pixel');
    expect(toWheelInput({ ...base, deltaMode: 1 }).deltaMode).toBe('line');
    expect(toWheelInput({ ...base, deltaMode: 2 }).deltaMode).toBe('page');
  });
});
