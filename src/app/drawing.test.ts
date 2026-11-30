import { describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/index.ts';
import type { TileKey } from '../render/index.ts';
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

/** Screen (xPx, yPx) → the world sample the app's `toWorld` would produce. */
function toWorld(xPx: number, yPx: number, pressure: number | undefined): PenSample {
  const xWorld = (xPx - camera.viewportWidthPx / 2) / camera.zoom + camera.centerWorldX;
  const yWorld = (yPx - camera.viewportHeightPx / 2) / camera.zoom + camera.centerWorldY;
  return pressure === undefined
    ? { xWorld, yWorld, timeMs: 0 }
    : { xWorld, yWorld, pressure, timeMs: 0 };
}

/**
 * A counting stub rasterizer.
 *
 * `ImageBitmap` cannot be constructed under the `node` test environment, and the
 * session never reads the tile payload — it only decides *when* a tile is
 * produced. The stub therefore returns an opaque sentinel and counts the tiles,
 * which is exactly the contract the queueing and budget rules depend on.
 */
function countingRasterizer(): TileProducer & { readonly count: () => number } {
  let produced = 0;
  return {
    count: () => produced,
    rasterize: () => {
      produced += 1;
      return { tileProduced: produced };
    },
  };
}

interface Harness {
  readonly session: DrawingSession;
  readonly landed: TileKey[];
  readonly frames: number;
}

/** Builds a session whose rasterized tiles are recorded rather than cached. */
function harness(): Harness {
  const landed: TileKey[] = [];
  let frames = 0;
  const session = createDrawingSession({
    camera: () => camera,
    requestFrame: () => {
      frames += 1;
    },
    toWorld,
    rasterizer: countingRasterizer(),
    onTile: (tile) => {
      landed.push(tile);
    },
  });
  return {
    session,
    landed,
    get frames() {
      return frames;
    },
  };
}

describe('DrawingSession commit', () => {
  it('adds a committed stroke to the store', () => {
    const { session } = harness();
    session.router.pointerDown({ id: 1, xPx: 500, yPx: 400, pointerType: 'pen', isDown: true });
    session.router.pointerMove({
      id: 1,
      xPx: 540,
      yPx: 440,
      pointerType: 'pen',
      isDown: true,
      coalesced: [{ xPx: 520, yPx: 420 }],
    });
    session.router.pointerUp({ id: 1, xPx: 560, yPx: 460, pointerType: 'pen', isDown: false });
    expect(session.store.count()).toBe(1);
  });

  it('queues the tiles the commit dirtied', () => {
    const { session } = harness();
    session.router.pointerDown({ id: 1, xPx: 100, yPx: 100, pointerType: 'pen', isDown: true });
    session.router.pointerMove({
      id: 1,
      xPx: 200,
      yPx: 200,
      pointerType: 'pen',
      isDown: true,
      coalesced: [],
    });
    session.router.pointerUp({ id: 1, xPx: 300, yPx: 300, pointerType: 'pen', isDown: false });
    expect(session.pendingTileCount()).toBeGreaterThan(0);
  });

  it('draining the queue rasterizes tiles and hands them to the cache sink', () => {
    const { session, landed } = harness();
    session.router.pointerDown({ id: 1, xPx: 100, yPx: 100, pointerType: 'pen', isDown: true });
    session.router.pointerMove({
      id: 1,
      xPx: 200,
      yPx: 200,
      pointerType: 'pen',
      isDown: true,
      coalesced: [],
    });
    session.router.pointerUp({ id: 1, xPx: 300, yPx: 300, pointerType: 'pen', isDown: false });
    const queued = session.pendingTileCount();
    const drained = session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    expect(drained).toBe(queued);
    expect(landed.length).toBe(queued);
    expect(session.pendingTileCount()).toBe(0);
  });

  it('stops at the deadline rather than rasterizing the whole queue in one frame', () => {
    const { session } = harness();
    // A long stroke across many tiles at a far camera centre dirties several.
    session.router.pointerDown({ id: 1, xPx: 0, yPx: 0, pointerType: 'pen', isDown: true });
    session.router.pointerMove({
      id: 1,
      xPx: 900,
      yPx: 700,
      pointerType: 'pen',
      isDown: true,
      coalesced: [{ xPx: 300, yPx: 200 }],
    });
    session.router.pointerUp({ id: 1, xPx: 990, yPx: 790, pointerType: 'pen', isDown: false });
    const queued = session.pendingTileCount();
    expect(queued).toBeGreaterThan(1);
    // A deadline already in the past drains nothing.
    expect(session.drainDirtyTiles(0, Number.POSITIVE_INFINITY)).toBe(0);
    expect(session.pendingTileCount()).toBe(queued);
  });

  it('deduplicates a tile queued twice by two edits', () => {
    const { session } = harness();
    drawStroke(session, 100, 100);
    const afterFirst = session.pendingTileCount();
    // A second identical stroke in the same tile must not double the queue.
    drawStroke(session, 100, 100);
    expect(session.pendingTileCount()).toBe(afterFirst);
  });

  it('asks for a frame on commit so the ink appears without a camera move', () => {
    const handle = harness();
    const before = handle.frames;
    drawStroke(handle.session, 100, 100);
    expect(handle.frames).toBeGreaterThan(before);
  });

  it('does not commit a tap, and queues nothing for it', () => {
    const { session } = harness();
    session.router.pointerDown({ id: 1, xPx: 300, yPx: 300, pointerType: 'pen', isDown: true });
    session.router.pointerUp({ id: 1, xPx: 300, yPx: 300, pointerType: 'pen', isDown: false });
    expect(session.store.count()).toBe(0);
    expect(session.pendingTileCount()).toBe(0);
  });

  it('cancels a touch stroke when a second finger lands, committing nothing', () => {
    const { session } = harness();
    // A finger draws, then a second finger arrives: the stroke becomes the pinch.
    session.router.pointerDown({ id: 1, xPx: 100, yPx: 100, pointerType: 'touch', isDown: true });
    session.router.pointerMove({
      id: 1,
      xPx: 200,
      yPx: 200,
      pointerType: 'touch',
      isDown: true,
      coalesced: [],
    });
    session.router.pointerDown({ id: 2, xPx: 700, yPx: 700, pointerType: 'touch', isDown: true });
    session.router.pointerUp({ id: 1, xPx: 300, yPx: 300, pointerType: 'touch', isDown: false });
    expect(session.store.count()).toBe(0);
  });

  it('commits a pen stroke when a palm lands, because a stylus outranks touch', () => {
    const { session } = harness();
    // Plan §8.2: a palm must never void a sentence the Pencil is writing.
    session.router.pointerDown({ id: 1, xPx: 100, yPx: 100, pointerType: 'pen', isDown: true });
    session.router.pointerMove({
      id: 1,
      xPx: 200,
      yPx: 200,
      pointerType: 'pen',
      isDown: true,
      coalesced: [],
    });
    session.router.pointerDown({ id: 2, xPx: 700, yPx: 700, pointerType: 'touch', isDown: true });
    session.router.pointerUp({ id: 1, xPx: 300, yPx: 300, pointerType: 'pen', isDown: false });
    expect(session.store.count()).toBe(1);
  });
});

describe('DrawingSession undo', () => {
  it('reverses a commit and dirties the tiles it occupied', () => {
    const { session } = harness();
    drawStroke(session, 100, 100);
    // Drain so the undo's queue size is measured from a clean slate.
    session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    expect(session.undoOne(camera)).toBe(true);
    expect(session.store.count()).toBe(0);
    expect(session.pendingTileCount()).toBeGreaterThan(0);
  });

  it('re-applies an undone commit', () => {
    const { session } = harness();
    drawStroke(session, 100, 100);
    session.undoOne(camera);
    expect(session.redoOne(camera)).toBe(true);
    expect(session.store.count()).toBe(1);
  });

  it('reports nothing to undo on a fresh document', () => {
    const { session } = harness();
    expect(session.undoOne(camera)).toBe(false);
  });

  it('refuses to undo while a pen stroke is in progress', () => {
    // Plan §6.5: "no undo during an active stroke; finish stroke first." Undo
    // cannot reach the stroke being collected, so applying it would remove the
    // previous stroke while new ink is still being drawn — a state the user
    // never asked for and the overlay cannot explain.
    const { session } = harness();
    drawStroke(session, 100, 100);
    session.router.pointerDown({ id: 2, xPx: 300, yPx: 300, pointerType: 'pen', isDown: true });
    session.router.pointerMove({
      id: 2,
      xPx: 400,
      yPx: 400,
      pointerType: 'pen',
      isDown: true,
      coalesced: [],
    });
    expect(session.undoOne(camera)).toBe(false);
    expect(session.store.count()).toBe(1);
  });

  it('refuses to redo while a pen stroke is in progress', () => {
    const { session } = harness();
    drawStroke(session, 100, 100);
    session.undoOne(camera);
    session.router.pointerDown({ id: 2, xPx: 300, yPx: 300, pointerType: 'pen', isDown: true });
    expect(session.redoOne(camera)).toBe(false);
    expect(session.store.count()).toBe(0);
  });

  it('undoes again once the in-progress stroke has been cancelled', () => {
    const { session } = harness();
    drawStroke(session, 100, 100);
    session.router.pointerDown({ id: 2, xPx: 300, yPx: 300, pointerType: 'pen', isDown: true });
    expect(session.undoOne(camera)).toBe(false);
    session.router.pointerCancel(2);
    expect(session.undoOne(camera)).toBe(true);
    expect(session.store.count()).toBe(0);
  });

  it('refuses to undo while an erase gesture is in progress', () => {
    // The eraser applies an op per sample, so its gesture is just as active as
    // a pen stroke and must obey the same rule.
    const { session } = harness();
    drawStroke(session, 100, 100);
    session.setTool('eraser');
    session.router.pointerDown({ id: 3, xPx: 500, yPx: 500, pointerType: 'pen', isDown: true });
    // The undo under test targets the earlier stroke, so the guard must fire
    // before the history is consulted.
    expect(session.undoOne(camera)).toBe(false);
    expect(session.store.count()).toBe(1);
    session.router.pointerUp({ id: 3, xPx: 500, yPx: 500, pointerType: 'pen', isDown: false });
    expect(session.undoOne(camera)).toBe(true);
  });

  it('wakes the frame loop when the undo button changed the scene', () => {
    // The tile queue only queues; it never schedules. The button path must wake
    // the loop exactly as the keyboard path does, or undone ink stays on screen
    // until some unrelated input schedules a frame.
    const harnessed = harness();
    drawStroke(harnessed.session, 100, 100);
    harnessed.session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    const before = harnessed.frames;
    harnessed.session.undoOne(camera);
    expect(harnessed.frames).toBeGreaterThan(before);
  });

  it('does not wake the loop for an undo that changed nothing', () => {
    const harnessed = harness();
    harnessed.session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    const before = harnessed.frames;
    expect(harnessed.session.undoOne(camera)).toBe(false);
    expect(harnessed.frames).toBe(before);
  });

  it('wakes the frame loop when the redo button re-applied an edit', () => {
    const harnessed = harness();
    drawStroke(harnessed.session, 100, 100);
    harnessed.session.undoOne(camera);
    harnessed.session.drainDirtyTiles(Number.POSITIVE_INFINITY, 0);
    const before = harnessed.frames;
    harnessed.session.redoOne(camera);
    expect(harnessed.frames).toBeGreaterThan(before);
  });
});

describe('DrawingSession preview', () => {
  it('exposes the in-progress stroke for the overlay', () => {
    const { session } = harness();
    session.router.pointerDown({ id: 1, xPx: 500, yPx: 400, pointerType: 'pen', isDown: true });
    session.router.pointerMove({
      id: 1,
      xPx: 600,
      yPx: 400,
      pointerType: 'pen',
      isDown: true,
      coalesced: [],
    });
    // Screen (500,400) is world (0,0); (600,400) is world (100,0).
    expect(session.previewPoints()).toEqual([0, 0, 100, 0]);
    expect(session.isDrawing()).toBe(true);
  });

  it('clears the preview on commit', () => {
    const { session } = harness();
    drawStroke(session, 100, 100);
    expect(session.previewPoints()).toEqual([]);
    expect(session.isDrawing()).toBe(false);
  });

  it('exposes the active style for the overlay colour', () => {
    const { session } = harness();
    // The default ink is the palette's Black, whose hex is uppercase in Appendix
    // C. The style table's dedupe key is case-sensitive by design (a lowercase
    // value is a different string), so the case here is asserted rather than
    // normalised away.
    expect(session.activeStyle().colorHex).toMatch(/^#[0-9A-F]{6}$/);
  });
});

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
