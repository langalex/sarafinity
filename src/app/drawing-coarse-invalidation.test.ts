import { beforeEach, describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/index.ts';
import type { PenSample } from '../tools/index.ts';
import type { WorldRect } from '../shared/index.ts';
import { createDrawingSession, type DrawingSession } from './drawing.ts';
import type { TileProducer } from './dirty-tile-queue.ts';

/**
 * Editing at one zoom and then changing zoom (plan §5.2, ADR 0004/0011).
 *
 * With the tile pyramid clamped at lod 0, a commit's ideal LOD was the finest
 * level that could ever be resident, so "invalidate the ideal LOD and its
 * ancestors" was complete: nothing finer could exist. Extending the pyramid
 * below lod 0 breaks that premise. An edit made while zoomed out is rasterized
 * into coarse tiles; a resident lod-0 tile of the same region then still holds
 * the pre-edit bitmap, and zooming back in composites it as a fallback — stale
 * ink that looks like the stroke never landed.
 *
 * These tests pin the correction: every edit reports its dirty rect and ideal
 * LOD, and the sink drops resident finer tiles covering that rect. They are
 * dropped, not re-rasterized eagerly, because the next camera move that reveals
 * them will rebuild them from the current scene (ADR 0004's lazy rule).
 */

const BASE_CAMERA: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 1,
  viewportWidthPx: 1000,
  viewportHeightPx: 800,
  dpr: 1,
};

/** The camera the session reads; each test sets the zoom it needs. */
let camera: CameraState;

beforeEach(() => {
  camera = { ...BASE_CAMERA };
});

function toWorld(xPx: number, yPx: number, pressure: number | undefined): PenSample {
  const xWorld = (xPx - camera.viewportWidthPx / 2) / camera.zoom;
  const yWorld = (yPx - camera.viewportHeightPx / 2) / camera.zoom;
  return pressure === undefined
    ? { xWorld, yWorld, timeMs: 0 }
    : { xWorld, yWorld, pressure, timeMs: 0 };
}

interface Invalidation {
  readonly rect: WorldRect;
  readonly lod: number;
}

interface Harness {
  readonly session: DrawingSession;
  /** Every invalidation the queue reported, in call order. */
  readonly invalidations: Invalidation[];
}

function harness(): Harness {
  const invalidations: Invalidation[] = [];
  const rasterizer: TileProducer = { rasterize: (tile) => ({ tile }) };
  const session = createDrawingSession({
    camera: () => camera,
    requestFrame: () => undefined,
    toWorld,
    rasterizer,
    onTile: () => undefined,
    onInvalidate: (rect, lod) => {
      invalidations.push({ rect, lod });
    },
  });
  return { session, invalidations };
}

/** Commits one short horizontal stroke across the viewport centre. */
function drawStroke(session: DrawingSession): void {
  session.router.pointerDown({ id: 1, xPx: 400, yPx: 400, pointerType: 'pen', isDown: true });
  session.router.pointerMove({
    id: 1,
    xPx: 500,
    yPx: 400,
    pointerType: 'pen',
    isDown: true,
    coalesced: [],
  });
  session.router.pointerUp({ id: 1, xPx: 600, yPx: 400, pointerType: 'pen', isDown: false });
}

describe('an edit reports its dirty rect and ideal LOD', () => {
  it('reports a coarse LOD when the camera is zoomed out', () => {
    const { session, invalidations } = harness();
    camera = { ...camera, zoom: 0.25 };
    drawStroke(session);
    expect(invalidations).toHaveLength(1);
    expect(invalidations[0]?.lod).toBe(-2);
  });

  it('reports the stroke bbox, so the sink knows which fine tiles to drop', () => {
    const { session, invalidations } = harness();
    camera = { ...camera, zoom: 0.25 };
    drawStroke(session);
    const rect = invalidations[0]?.rect;
    expect(rect).toBeDefined();
    if (rect === undefined) {
      return;
    }
    expect(rect.maxXWorld).toBeGreaterThan(rect.minXWorld);
    expect(rect.maxYWorld).toBeGreaterThan(rect.minYWorld);
  });

  it('reports lod 0 at 1x zoom', () => {
    const { session, invalidations } = harness();
    drawStroke(session);
    expect(invalidations[0]?.lod).toBe(0);
  });

  it('reports nothing for a tap, which commits nothing', () => {
    const { session, invalidations } = harness();
    session.router.pointerDown({ id: 1, xPx: 500, yPx: 400, pointerType: 'pen', isDown: true });
    session.router.pointerUp({ id: 1, xPx: 500, yPx: 400, pointerType: 'pen', isDown: false });
    expect(invalidations).toEqual([]);
  });
});
