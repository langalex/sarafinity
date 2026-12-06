import { describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/index.ts';
import type { PenSample } from '../tools/index.ts';
import { layerId, objectId, type SceneOp } from '../scene/index.ts';
import { createDrawingSession, type DrawingSession } from './drawing.ts';

/**
 * Erasing the whole drawing (the "Erase all" button).
 *
 * The decisive behaviours are: every object leaves the scene, the whole clear is
 * **one** undo entry, the tiles are invalidated by flushing the cache rather than
 * by queueing the union of every stroke's bbox (which would enumerate an
 * unbounded tile set), and the store's dirty rect is consumed so a later erase
 * cannot inherit it.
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

interface Harness {
  readonly session: DrawingSession;
  readonly flushes: { count: number };
  readonly frames: { count: number };
}

function harness(): Harness {
  const flushes = { count: 0 };
  const frames = { count: 0 };
  const session = createDrawingSession({
    camera: () => camera,
    requestFrame: () => {
      frames.count += 1;
    },
    toWorld,
    rasterizer: { rasterize: (tile) => ({ tile }) },
    onTile: () => undefined,
    invalidateAllTiles: () => {
      flushes.count += 1;
    },
  });
  return { session, flushes, frames };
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

describe('DrawingSession.eraseAll', () => {
  it('removes every stroke from the scene', () => {
    const { session } = harness();
    drawStroke(session, 100, 100);
    drawStroke(session, 500, 500);
    expect(session.store.count()).toBe(2);
    expect(session.eraseAll()).toBe(true);
    expect(session.store.count()).toBe(0);
  });

  it('records the whole clear as one undo entry', () => {
    const { session } = harness();
    drawStroke(session, 100, 100);
    drawStroke(session, 500, 500);
    const before = session.undo.depth();
    session.eraseAll();
    expect(session.undo.depth()).toBe(before + 1);
  });

  it('restores the whole drawing with a single undo', () => {
    const { session } = harness();
    drawStroke(session, 100, 100);
    drawStroke(session, 500, 500);
    session.eraseAll();
    expect(session.undoOne(camera)).toBe(true);
    expect(session.store.count()).toBe(2);
  });

  it('clears the drawing again with a single redo', () => {
    const { session } = harness();
    drawStroke(session, 100, 100);
    drawStroke(session, 500, 500);
    session.eraseAll();
    session.undoOne(camera);
    expect(session.redoOne(camera)).toBe(true);
    expect(session.store.count()).toBe(0);
  });

  it('flushes every cached tile instead of queueing the union bbox', () => {
    const { session, flushes } = harness();
    // Two strokes in opposite corners of the world: their union bbox covers an
    // enormous tile set at any useful LOD, so a rect-based invalidation would
    // queue millions of tiles.
    drawStroke(session, 20, 20);
    drawStroke(session, 980, 780);
    session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    session.eraseAll();
    expect(flushes.count).toBe(1);
    expect(session.pendingTileCount()).toBe(0);
  });

  it('does not flush the cache for an ordinary undo', () => {
    const { session, flushes } = harness();
    drawStroke(session, 100, 100);
    session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    session.undoOne(camera);
    expect(flushes.count).toBe(0);
    expect(session.pendingTileCount()).toBeGreaterThan(0);
  });

  it('flushes the cache when the clear itself is undone, because the group has no usable rect', () => {
    const { session, flushes } = harness();
    drawStroke(session, 20, 20);
    drawStroke(session, 980, 780);
    session.eraseAll();
    expect(flushes.count).toBe(1);
    expect(session.undoOne(camera)).toBe(true);
    expect(flushes.count).toBe(2);
    expect(session.pendingTileCount()).toBe(0);
  });

  it('consumes the dirty rect the removals produced, so a later erase cannot inherit it', () => {
    const { session } = harness();
    drawStroke(session, 20, 20);
    drawStroke(session, 980, 780);
    session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    session.eraseAll();
    expect(session.store.takeDirty()).toMatchObject({
      minXWorld: Number.POSITIVE_INFINITY,
      minYWorld: Number.POSITIVE_INFINITY,
      maxXWorld: Number.NEGATIVE_INFINITY,
      maxYWorld: Number.NEGATIVE_INFINITY,
    });
  });

  it('reports false and changes nothing on an empty drawing', () => {
    const { session, flushes, frames } = harness();
    const before = frames.count;
    expect(session.eraseAll()).toBe(false);
    expect(session.undo.depth()).toBe(0);
    expect(flushes.count).toBe(0);
    expect(frames.count).toBe(before);
  });

  it('refuses to erase while a gesture is in progress', () => {
    const { session } = harness();
    drawStroke(session, 100, 100);
    session.router.pointerDown({ id: 2, xPx: 300, yPx: 300, pointerType: 'pen', isDown: true });
    expect(session.eraseAll()).toBe(false);
    expect(session.store.count()).toBe(1);
    session.router.pointerCancel(2);
  });

  it('asks for a frame so the flushed tiles are repainted without unrelated input', () => {
    const { session, frames } = harness();
    drawStroke(session, 100, 100);
    const before = frames.count;
    session.eraseAll();
    expect(frames.count).toBeGreaterThan(before);
  });

  it('reports every removal to the edit observer, so the clear is journaled', () => {
    const { session } = harness();
    drawStroke(session, 100, 100);
    drawStroke(session, 500, 500);
    const seen: SceneOp[] = [];
    session.store.observeEdits((op) => seen.push(op));
    session.eraseAll();
    expect(seen).toHaveLength(2);
    expect(seen.every((op) => op.kind === 'remove')).toBe(true);
  });

  it('notifies edit subscribers when an object is applied outside the commit path', () => {
    // A document load adds objects through `store.apply` directly, never through
    // the undo stack. The button's enabled state must still update, or a
    // reloaded drawing shows a permanently disabled "Erase all".
    const { session } = harness();
    let notifications = 0;
    session.subscribeEdits(() => {
      notifications += 1;
    });
    session.store.apply({
      kind: 'add',
      object: {
        kind: 'pen',
        id: objectId('loaded'),
        layerId: layerId('base'),
        z: 0,
        bbox: { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 },
        styleId: 1,
        seed: 0,
        geometry: {
          origin: { xWorld: 0, yWorld: 0 },
          xs: new Float32Array([0, 1]),
          ys: new Float32Array([0, 1]),
          pressure: null,
        },
      },
    });
    expect(notifications).toBe(1);
    expect(session.canEraseAll()).toBe(true);
  });

  it('stops notifying edit subscribers after unsubscribe', () => {
    const { session } = harness();
    let notifications = 0;
    const unsubscribe = session.subscribeEdits(() => {
      notifications += 1;
    });
    unsubscribe();
    drawStroke(session, 100, 100);
    expect(notifications).toBe(0);
  });

  it('reports whether there is anything to erase', () => {
    const { session } = harness();
    expect(session.canEraseAll()).toBe(false);
    drawStroke(session, 100, 100);
    expect(session.canEraseAll()).toBe(true);
    session.eraseAll();
    expect(session.canEraseAll()).toBe(false);
  });
});
