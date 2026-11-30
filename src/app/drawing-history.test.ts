import { describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/index.ts';
import type { PenSample } from '../tools/index.ts';
import { createDrawingSession, type DrawingSession } from './drawing.ts';

/**
 * The history-state signal chrome subscribes to (M2-1, the undo buttons).
 *
 * The buttons are a pure mirror of `canUndo`/`canRedo`, and the scene must not be
 * polled per frame (AGENTS.md §10) nor owned by a framework (AGENTS.md §7). So
 * the session forwards the undo stack's change notifications, and the bar only
 * writes the DOM when the state it shows actually changed.
 */

const camera: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 1,
  viewportWidthPx: 1000,
  viewportHeightPx: 800,
  dpr: 1,
};

function toWorld(xPx: number, yPx: number, pressure: number | undefined): PenSample {
  const xWorld = (xPx - camera.viewportWidthPx / 2) / camera.zoom;
  const yWorld = (yPx - camera.viewportHeightPx / 2) / camera.zoom;
  return pressure === undefined
    ? { xWorld, yWorld, timeMs: 0 }
    : { xWorld, yWorld, pressure, timeMs: 0 };
}

function harness(): DrawingSession {
  return createDrawingSession({
    camera: () => camera,
    requestFrame: () => undefined,
    toWorld,
    rasterizer: { rasterize: (tile) => ({ tile }) },
    onTile: () => undefined,
  });
}

/** Commits one stroke from (xPx, yPx) to (xPx + 80, yPx + 60). */
function drawStroke(session: DrawingSession, xPx: number, yPx: number): void {
  session.router.pointerDown({ id: 1, xPx, yPx, pointerType: 'pen', isDown: true });
  session.router.pointerMove({
    id: 1,
    xPx: xPx + 40,
    yPx: yPx + 30,
    pointerType: 'pen',
    isDown: true,
    coalesced: [],
  });
  session.router.pointerUp({
    id: 1,
    xPx: xPx + 80,
    yPx: yPx + 60,
    pointerType: 'pen',
    isDown: false,
  });
}

describe('DrawingSession history state', () => {
  it('reports nothing to undo or redo on a fresh document', () => {
    const session = harness();
    expect(session.canUndo()).toBe(false);
    expect(session.canRedo()).toBe(false);
  });

  it('reports an undo available after a commit', () => {
    const session = harness();
    drawStroke(session, 200, 200);
    expect(session.canUndo()).toBe(true);
    expect(session.canRedo()).toBe(false);
  });

  it('swaps undo for redo when the commit is undone', () => {
    const session = harness();
    drawStroke(session, 200, 200);
    session.undoOne(camera);
    expect(session.canUndo()).toBe(false);
    expect(session.canRedo()).toBe(true);
  });

  it('notifies a subscriber when a commit makes undo available', () => {
    const session = harness();
    let notifications = 0;
    session.subscribeHistory(() => {
      notifications += 1;
    });
    drawStroke(session, 200, 200);
    expect(notifications).toBe(1);
  });

  it('notifies a subscriber when undo and redo move the history', () => {
    const session = harness();
    drawStroke(session, 200, 200);
    let notifications = 0;
    session.subscribeHistory(() => {
      notifications += 1;
    });
    session.undoOne(camera);
    session.redoOne(camera);
    expect(notifications).toBe(2);
  });

  it('stays silent when undo is refused during a gesture', () => {
    // The bar must not re-render on a no-op: the buttons did not change state,
    // and the undo never happened.
    const session = harness();
    drawStroke(session, 200, 200);
    session.router.pointerDown({ id: 2, xPx: 300, yPx: 300, pointerType: 'pen', isDown: true });
    let notifications = 0;
    session.subscribeHistory(() => {
      notifications += 1;
    });
    expect(session.undoOne(camera)).toBe(false);
    expect(notifications).toBe(0);
  });

  it('stops notifying after unsubscribe', () => {
    const session = harness();
    let notifications = 0;
    const unsubscribe = session.subscribeHistory(() => {
      notifications += 1;
    });
    unsubscribe();
    drawStroke(session, 200, 200);
    expect(notifications).toBe(0);
  });
});
