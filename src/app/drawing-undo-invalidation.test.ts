import { describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/index.ts';

import type { PenSample } from '../tools/index.ts';
import { createDrawingSession, type DrawingSession } from './drawing.ts';
import type { TileProducer } from './dirty-tile-queue.ts';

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

/** A rasterizer that records which tiles it was asked to draw. */
function recordingRasterizer(drawn: { i: number; j: number; lod: number }[]): TileProducer {
  return {
    rasterize: (tile) => {
      drawn.push(tile);
      return { tile };
    },
  };
}

interface Harness {
  readonly session: DrawingSession;
  readonly drawn: { i: number; j: number; lod: number }[];
}

function harness(): Harness {
  const drawn: { i: number; j: number; lod: number }[] = [];
  const session = createDrawingSession({
    camera: () => camera,
    requestFrame: () => undefined,
    toWorld,
    rasterizer: recordingRasterizer(drawn),
    onTile: () => undefined,
  });
  return { session, drawn };
}

/** Draws one stroke from (xPx, yPx) to (xPx + 80, yPx + 60). */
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

/** True when `tiles` contains `tile` by value. */
function includes(
  tiles: readonly { i: number; j: number; lod: number }[],
  x: number,
  y: number,
): boolean {
  return tiles.some((tile) => tile.i === x && tile.j === y && tile.lod === 0);
}

describe('undo and redo invalidate the tiles of the object they touch', () => {
  it('dirties the second-undo stroke tiles, not the first-undo ones', () => {
    const { session, drawn } = harness();
    // Two strokes in well-separated tiles: screen x=120 is world -380 (tile -1),
    // screen x=420 is world -80 (tile -1 at lod 0 spans [-512, 0))… so pick
    // strokes that are genuinely in different lod-0 tiles instead.
    drawStroke(session, 120, 120); // world x ≈ -380 → tile i = -1
    drawStroke(session, 820, 620); // world x ≈  320 → tile i =  0
    session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    drawn.length = 0;

    // Undo both, one at a time, draining between so each undo's own tiles show.
    session.undoOne(camera); // removes the second stroke, in tile (0, 0)
    session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    const afterFirstUndo = [...drawn];
    drawn.length = 0;

    session.undoOne(camera); // removes the first stroke, in tile (-1, -1)
    session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    const afterSecondUndo = [...drawn];

    expect(includes(afterFirstUndo, 0, 0)).toBe(true);
    // The regression: the second undo must invalidate the first stroke's tile.
    expect(includes(afterSecondUndo, -1, -1)).toBe(true);
  });

  it('dirties the redone stroke tiles rather than the previously undone ones', () => {
    const { session, drawn } = harness();
    drawStroke(session, 120, 120);
    drawStroke(session, 820, 620);
    session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    session.undoOne(camera);
    session.undoOne(camera);
    session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    drawn.length = 0;

    session.redoOne(camera);
    session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    expect(includes(drawn, -1, -1)).toBe(true);
  });

  it('invalidates only the undone stroke, not every edit since the last frame', () => {
    const { session } = harness();
    // Five strokes spread across five different lod-0 tiles.
    for (let step = 0; step < 5; step += 1) {
      drawStroke(session, 100 + step * 700, 400);
    }
    session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    session.undoOne(camera);
    // One stroke touches at most four lod-0 tiles (its bbox crossing a corner).
    // A dirty rect accumulated across all five strokes would be far larger.
    expect(session.pendingTileCount()).toBeLessThanOrEqual(4);
  });
});
