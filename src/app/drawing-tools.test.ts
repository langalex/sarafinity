import { describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/index.ts';
import type { PenSample } from '../tools/index.ts';
import { createDrawingSession, type DrawingSession } from './drawing.ts';

const camera: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 1,
  viewportWidthPx: 1000,
  viewportHeightPx: 800,
  dpr: 1,
};

function toWorld(xPx: number, yPx: number, pressure: number | undefined): PenSample {
  const xWorld = xPx - camera.viewportWidthPx / 2;
  const yWorld = yPx - camera.viewportHeightPx / 2;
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

/** Draws one committed stroke from (xPx, yPx) to (xPx + 80, yPx + 60). */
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

describe('DrawingSession tool selection', () => {
  it('starts on the pen', () => {
    expect(harness().activeTool()).toBe('pen');
  });

  it('switches the active tool and reports it', () => {
    const session = harness();
    session.setTool('eraser');
    expect(session.activeTool()).toBe('eraser');
  });

  it('draws with the pen after switching back from the eraser', () => {
    const session = harness();
    session.setTool('eraser');
    session.setTool('pen');
    drawStroke(session, 400, 400);
    expect(session.store.count()).toBe(1);
  });

  it('erases on a drag instead of drawing when the eraser is active', () => {
    const session = harness();
    drawStroke(session, 400, 400);
    expect(session.store.count()).toBe(1);
    session.setTool('eraser');
    // Drag across the middle of the committed stroke.
    session.router.pointerDown({ id: 2, xPx: 440, yPx: 430, pointerType: 'pen', isDown: true });
    session.router.pointerMove({
      id: 2,
      xPx: 445,
      yPx: 435,
      pointerType: 'pen',
      isDown: true,
      coalesced: [],
    });
    session.router.pointerUp({ id: 2, xPx: 450, yPx: 440, pointerType: 'pen', isDown: false });
    expect(session.store.count()).toBe(0);
  });

  it('queues the erased stroke tiles for re-rasterization', () => {
    const session = harness();
    drawStroke(session, 400, 400);
    session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    session.setTool('eraser');
    session.router.pointerDown({ id: 2, xPx: 440, yPx: 430, pointerType: 'pen', isDown: true });
    session.router.pointerUp({ id: 2, xPx: 440, yPx: 430, pointerType: 'pen', isDown: false });
    expect(session.pendingTileCount()).toBeGreaterThan(0);
  });

  it('undoes an erase back to the original stroke', () => {
    const session = harness();
    drawStroke(session, 400, 400);
    session.setTool('eraser');
    session.router.pointerDown({ id: 2, xPx: 440, yPx: 430, pointerType: 'pen', isDown: true });
    session.router.pointerUp({ id: 2, xPx: 440, yPx: 430, pointerType: 'pen', isDown: false });
    expect(session.store.count()).toBe(0);
    expect(session.undoOne(camera)).toBe(true);
    expect(session.store.count()).toBe(1);
  });

  it('cancels an in-progress pen stroke when the tool switches', () => {
    const session = harness();
    session.router.pointerDown({ id: 1, xPx: 400, yPx: 400, pointerType: 'pen', isDown: true });
    session.router.pointerMove({
      id: 1,
      xPx: 440,
      yPx: 430,
      pointerType: 'pen',
      isDown: true,
      coalesced: [],
    });
    session.setTool('eraser');
    expect(session.isDrawing()).toBe(false);
    session.router.pointerUp({ id: 1, xPx: 460, yPx: 450, pointerType: 'pen', isDown: false });
    expect(session.store.count()).toBe(0);
  });

  it('reports whether the eraser probe is over ink, for the cursor', () => {
    const session = harness();
    // The stroke runs world (-100, 0) → (-20, 60); its midpoint is (-60, 30).
    drawStroke(session, 400, 400);
    session.setTool('eraser');
    expect(session.eraserOverInk({ xWorld: -60, yWorld: 30 })).toBe(true);
    expect(session.eraserOverInk({ xWorld: 900, yWorld: 900 })).toBe(false);
  });

  it('reports the eraser radius for the cursor', () => {
    expect(harness().eraserRadiusWorld()).toBeGreaterThan(0);
  });
});
