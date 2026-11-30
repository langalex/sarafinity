import { describe, expect, it } from 'vite-plus/test';
import type { PenSample } from '../tools/index.ts';
import {
  ToolInputRouter,
  type CoalescedSample,
  type ToolHost,
  type ToolPointerSample,
} from './tool-input.ts';

interface FakeHost extends ToolHost {
  readonly log: string[];
  readonly world: PenSample[];
  /** Set while a stroke is being collected. */
  drawing: boolean;
}

/** A host that records calls, so the routing decisions are observable. */
function fakeHost(): FakeHost {
  const log: string[] = [];
  const world: PenSample[] = [];
  const host: FakeHost = {
    log,
    world,
    drawing: false,
    toWorld: (xPx, yPx, pressure) => {
      const sample: PenSample =
        pressure === undefined
          ? { xWorld: xPx, yWorld: yPx, timeMs: 0 }
          : { xWorld: xPx, yWorld: yPx, pressure, timeMs: 0 };
      world.push(sample);
      return sample;
    },
    begin: () => {
      log.push('begin');
      host.drawing = true;
    },
    update: (samples) => {
      log.push(`update:${String(samples.length)}`);
    },
    end: () => {
      log.push('end');
      host.drawing = false;
    },
    cancel: () => {
      log.push('cancel');
      host.drawing = false;
    },
    isDrawing: () => host.drawing,
    requestFrame: () => {
      log.push('frame');
    },
  };
  return host;
}

function down(
  id: number,
  x: number,
  y: number,
  options: { type?: ToolPointerSample['pointerType']; pressure?: number } = {},
): ToolPointerSample {
  const base = { id, xPx: x, yPx: y, pointerType: options.type ?? 'pen', isDown: true };
  return options.pressure === undefined ? base : { ...base, pressure: options.pressure };
}

function move(
  id: number,
  x: number,
  y: number,
  options: {
    readonly coalesced?: readonly CoalescedSample[];
    readonly type?: ToolPointerSample['pointerType'];
  } = {},
): ToolPointerSample {
  return {
    id,
    xPx: x,
    yPx: y,
    pointerType: options.type ?? 'pen',
    isDown: true,
    coalesced: options.coalesced ?? [],
  };
}

function up(
  id: number,
  x: number,
  y: number,
  type: ToolPointerSample['pointerType'] = 'pen',
): ToolPointerSample {
  return { id, xPx: x, yPx: y, pointerType: type, isDown: false };
}

describe('ToolInputRouter stroke lifecycle', () => {
  it('begins a stroke on a pen down and consumes the event', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    const consumed = router.pointerDown(down(1, 10, 20));
    expect(host.log).toContain('begin');
    // False: the gesture recognizer must not also arm a camera pan for the pen.
    expect(consumed).toBe(false);
  });

  it('appends a coalesced batch on a move and never treats it as a camera pan', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0));
    const consumed = router.pointerMove(
      move(1, 30, 30, {
        coalesced: [
          { xPx: 10, yPx: 10 },
          { xPx: 20, yPx: 20 },
          { xPx: 30, yPx: 30 },
        ],
      }),
    );
    expect(host.log).toContain('update:3');
    expect(consumed).toBe(false);
  });

  it('falls back to the event position when the batch is empty', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0));
    router.pointerMove(move(1, 15, 15));
    expect(host.log).toContain('update:1');
  });

  it('commits on up and stops consuming further moves for that pointer', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0));
    router.pointerMove(move(1, 10, 10));
    expect(router.pointerUp(up(1, 20, 20))).toBe(false);
    expect(host.log).toContain('end');
    expect(host.drawing).toBe(false);
  });

  it('requests a frame on every event so the overlay stays live', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0));
    router.pointerMove(move(1, 5, 5));
    router.pointerUp(up(1, 10, 10));
    expect(host.log.filter((entry) => entry === 'frame')).toHaveLength(3);
  });
});

describe('ToolInputRouter palm rejection', () => {
  it('cancels a touch stroke when a second finger lands, and hands the gesture to the camera', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    // A finger draws (the pen tool is active, so a touch draws too).
    router.pointerDown(down(1, 0, 0, { type: 'touch' }));
    router.pointerMove(move(1, 10, 10, { type: 'touch' }));
    const consumed = router.pointerDown(down(2, 100, 100, { type: 'touch' }));
    expect(host.log).toContain('cancel');
    // True: the second finger belongs to the gesture recognizer, which starts a pinch.
    expect(consumed).toBe(true);
  });

  it('disables drawing for the rest of the gesture once a pinch has taken over', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0, { type: 'touch' }));
    router.pointerDown(down(2, 100, 100, { type: 'touch' }));
    // A third pointer lands mid-pinch; it must not start ink.
    router.pointerDown(down(3, 200, 200, { type: 'touch' }));
    expect(host.log.filter((entry) => entry === 'begin')).toHaveLength(1);
  });

  it('re-arms drawing after every pointer lifts, so one palm does not disable the tool', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0, { type: 'touch' }));
    router.pointerDown(down(2, 100, 100, { type: 'touch' }));
    router.releaseAll();
    router.pointerDown(down(4, 50, 50));
    expect(host.log.filter((entry) => entry === 'begin')).toHaveLength(2);
  });

  it('voids the stroke on pointercancel', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0));
    expect(router.pointerCancel()).toBe(true);
    expect(host.log).toContain('cancel');
    expect(host.drawing).toBe(false);
  });

  it('does nothing on cancel when no stroke is active', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerCancel();
    expect(host.log).not.toContain('cancel');
  });
});

describe('ToolInputRouter pen ownership', () => {
  it('does not let a resting palm cancel a pen stroke', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    // The Pencil goes down and draws.
    router.pointerDown(down(1, 0, 0));
    router.pointerMove(move(1, 10, 10));
    // A palm lands on the glass, as it does under every writing hand. It is
    // neither ink nor camera input while the pen owns the gesture.
    expect(router.pointerDown(down(2, 100, 100, { type: 'touch' }))).toBe(false);
    expect(host.log).not.toContain('cancel');
    // And the pen keeps drawing.
    expect(router.pointerMove(move(1, 20, 20))).toBe(false);
  });

  it('lets the pen take over a stroke a palm started', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    // The heel of the hand lands first and begins a touch stroke.
    router.pointerDown(down(2, 100, 100, { type: 'touch' }));
    expect(host.log).toContain('begin');
    // The Pencil then lands. It must cancel the touch stroke and draw.
    expect(router.pointerDown(down(1, 50, 50))).toBe(false);
    expect(host.log).toContain('cancel');
    expect(host.log.filter((entry) => entry === 'begin')).toHaveLength(2);
  });

  it('ignores palm moves and lifts for the rest of the pen stroke', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0));
    router.pointerDown(down(2, 100, 100, { type: 'touch' }));
    // Neither the palm's move nor its lift may start, end, or void ink.
    router.pointerMove(move(2, 120, 120, { type: 'touch' }));
    router.pointerUp(up(2, 120, 120, 'touch'));
    expect(host.log.filter((entry) => entry === 'begin' || entry === 'end')).toHaveLength(1);
    expect(host.log).not.toContain('cancel');
  });

  it('does not void the pen stroke when a palm is cancelled by the OS', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0));
    router.pointerDown(down(2, 100, 100, { type: 'touch' }));
    // A `pointercancel` for the palm's id must not reach the pen's stroke.
    router.pointerCancel(2);
    expect(host.log).not.toContain('cancel');
    expect(router.activePointer()).toBe(1);
  });

  it('voids the stroke when the drawing pointer itself is cancelled', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0));
    router.pointerCancel(1);
    expect(host.log).toContain('cancel');
    expect(router.activePointer()).toBeNull();
  });
});

describe('ToolInputRouter camera gestures after a second pointer', () => {
  it('lets both fingers drive the gesture recognizer once a pinch takes over', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 100, 100, { type: 'touch' }));
    // The second finger lands: it is the camera's, and it also voids the stroke.
    expect(router.pointerDown(down(2, 200, 100, { type: 'touch' }))).toBe(true);
    // Every later move must reach the recognizer too. Swallowing these is what
    // made a pinch on an iPad do nothing: the stroke was voided, but the camera
    // never saw a scale or focal delta, so the document sat still.
    expect(router.pointerMove(move(1, 120, 100, { type: 'touch' }))).toBe(true);
    expect(router.pointerMove(move(2, 220, 100, { type: 'touch' }))).toBe(true);
    expect(router.pointerUp(up(1, 120, 100, 'touch'))).toBe(true);
  });

  it('keeps the gesture recognizer fed after the drawing pointer lifts mid-pinch', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 100, 100, { type: 'touch' }));
    router.pointerDown(down(2, 200, 100, { type: 'touch' }));
    // Finger 1 was the pointer that began the stroke; its release must still be
    // a camera event, or the pinch baseline is never re-seeded.
    expect(router.pointerUp(up(1, 100, 100, 'touch'))).toBe(true);
    expect(router.pointerMove(move(2, 260, 100, { type: 'touch' }))).toBe(true);
  });

  it('does not re-enable drawing until every pointer lifts', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0, { type: 'touch' }));
    router.pointerDown(down(2, 100, 100, { type: 'touch' }));
    router.pointerUp(up(1, 0, 0, 'touch'));
    // One finger is still down, so a new press is still camera input rather
    // than ink.
    expect(router.pointerDown(down(3, 150, 150, { type: 'touch' }))).toBe(true);
    expect(host.log.filter((entry) => entry === 'begin')).toHaveLength(1);
  });

  it('re-arms drawing once the last pointer of a pinch lifts', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0, { type: 'touch' }));
    router.pointerDown(down(2, 100, 100, { type: 'touch' }));
    router.pointerUp(up(1, 0, 0, 'touch'));
    router.pointerUp(up(2, 100, 100, 'touch'));
    router.releaseAll();
    router.pointerDown(down(4, 50, 50));
    expect(host.log.filter((entry) => entry === 'begin')).toHaveLength(2);
  });
});

describe('ToolInputRouter pointer ownership', () => {
  it('ignores a move from a pointer that is not the drawing one', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0));
    // A hover move with no button from a different id must not append ink.
    router.pointerMove(move(99, 500, 500));
    expect(host.log).not.toContain('update:1');
  });

  it('reports the pointer that is drawing', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    expect(router.activePointer()).toBeNull();
    router.pointerDown(down(7, 0, 0));
    expect(router.activePointer()).toBe(7);
    router.pointerUp(up(7, 10, 10));
    expect(router.activePointer()).toBeNull();
  });

  it('passes pressure through to the world sample', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0, { pressure: 0.4 }));
    expect(host.world[0]?.pressure).toBe(0.4);
  });

  it('passes absent pressure through as absent, so a mouse stroke stays flat', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0, { type: 'mouse' }));
    expect(host.world[0]?.pressure).toBeUndefined();
  });
});
