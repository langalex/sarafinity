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
  coalesced: readonly CoalescedSample[] = [],
): ToolPointerSample {
  return { id, xPx: x, yPx: y, pointerType: 'pen', isDown: true, coalesced };
}

function up(id: number, x: number, y: number): ToolPointerSample {
  return { id, xPx: x, yPx: y, pointerType: 'pen', isDown: false };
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
      move(1, 30, 30, [
        { xPx: 10, yPx: 10 },
        { xPx: 20, yPx: 20 },
        { xPx: 30, yPx: 30 },
      ]),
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
  it('cancels the stroke when a second pointer lands, and hands the gesture to the camera', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0));
    router.pointerMove(move(1, 10, 10));
    const consumed = router.pointerDown(down(2, 100, 100, { type: 'touch' }));
    expect(host.log).toContain('cancel');
    // True: the second finger belongs to the gesture recognizer, which starts a pinch.
    expect(consumed).toBe(true);
  });

  it('disables drawing for the rest of the gesture once a pinch has taken over', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0));
    router.pointerDown(down(2, 100, 100, { type: 'touch' }));
    // A third pointer lands mid-pinch; it must not start ink.
    router.pointerDown(down(3, 200, 200, { type: 'touch' }));
    expect(host.log.filter((entry) => entry === 'begin')).toHaveLength(1);
  });

  it('re-arms drawing after every pointer lifts, so one palm does not disable the tool', () => {
    const host = fakeHost();
    const router = new ToolInputRouter(host);
    router.pointerDown(down(1, 0, 0));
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
