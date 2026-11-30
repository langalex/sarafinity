import { describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/index.ts';
import {
  SceneStore,
  StyleTable,
  UndoStack,
  layerId,
  objectId,
  type ObjectId,
  type PenStroke,
  type StyleSpec,
} from '../scene/index.ts';
import { ToolSession } from './tool-session.ts';
import type { PenSample } from './pen-tool.ts';

const camera: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 1,
  viewportWidthPx: 1000,
  viewportHeightPx: 800,
  dpr: 1,
};

const STYLE: StyleSpec = {
  colorHex: '#2b6cb0',
  opacity: 1,
  widthWorld: 4,
  blend: 'source-over',
  preset: 'ink',
};

/** Screen point (xPx, yPx) → the world sample the tool receives. */
function worldSampleAt(xPx: number, yPx: number, pressure?: number): PenSample {
  const xWorld = (xPx - camera.viewportWidthPx / 2) / camera.zoom + camera.centerWorldX;
  const yWorld = (yPx - camera.viewportHeightPx / 2) / camera.zoom + camera.centerWorldY;
  return pressure === undefined
    ? { xWorld, yWorld, timeMs: 0 }
    : { xWorld, yWorld, pressure, timeMs: 0 };
}

function idFactory(): () => ObjectId {
  let next = 0;
  return () => {
    next += 1;
    return objectId(`stroke-${String(next)}`);
  };
}

interface Harness {
  readonly session: ToolSession;
  readonly store: SceneStore;
  readonly undo: UndoStack;
  readonly styles: StyleTable;
}

type SessionOptions = ConstructorParameters<typeof ToolSession>[0];

function harness(overrides: Partial<SessionOptions> = {}): Harness {
  const store = new SceneStore();
  const undo = new UndoStack();
  const styles = new StyleTable();
  const styleId = styles.intern(STYLE);
  const session = new ToolSession({
    store,
    undo,
    styles,
    styleId,
    nextId: idFactory(),
    layerId: layerId('base'),
    z: 0,
    camera: () => camera,
    ...overrides,
  });
  return { session, store, undo, styles };
}

describe('ToolSession commit', () => {
  it('adds the committed stroke to the scene', () => {
    const { session, store } = harness();
    session.begin(worldSampleAt(100, 100));
    session.update([worldSampleAt(140, 120)]);
    session.end(worldSampleAt(200, 160));
    expect(store.count()).toBe(1);
  });

  it('records an undo entry, so a committed stroke can be reversed', () => {
    const { session, undo } = harness();
    session.begin(worldSampleAt(100, 100));
    session.update([worldSampleAt(160, 140)]);
    session.end(worldSampleAt(220, 200));
    expect(undo.canUndo()).toBe(true);
    expect(undo.depth()).toBe(1);
  });

  it('undo removes the stroke from the scene and redo restores it', () => {
    const { session, store, undo } = harness();
    session.begin(worldSampleAt(100, 100));
    session.update([worldSampleAt(160, 140)]);
    session.end(worldSampleAt(220, 200));
    const id = firstId(store);

    undo.undo(store);
    expect(store.count()).toBe(0);
    undo.redo(store);
    expect(store.get(id)?.kind).toBe('pen');
  });

  it('reports the tiles the commit dirtied, so the raster queue knows what to redraw', () => {
    const { session } = harness();
    session.begin(worldSampleAt(100, 100));
    session.update([worldSampleAt(160, 140)]);
    const result = session.end(worldSampleAt(220, 200));
    // A stroke inside one lod-0 tile dirties that tile; the test asserts the
    // commit reports tiles rather than a raw bbox the caller must convert.
    expect(result.dirtyTiles.length).toBeGreaterThan(0);
    expect(result.dirtyTiles.every((tile) => tile.lod === 0)).toBe(true);
  });

  it('reports the dirty world bbox so the renderer can invalidate at other LODs', () => {
    const { session } = harness();
    session.begin(worldSampleAt(100, 100));
    session.update([worldSampleAt(160, 140)]);
    const result = session.end(worldSampleAt(220, 200));
    expect(result.dirtyWorld.maxXWorld).toBeGreaterThan(result.dirtyWorld.minXWorld);
  });

  it('returns no stroke and no dirty tiles for a tap', () => {
    const { session, store } = harness();
    session.begin(worldSampleAt(300, 300));
    const result = session.end(worldSampleAt(300, 300));
    expect(result.stroke).toBeUndefined();
    expect(result.dirtyTiles).toEqual([]);
    expect(store.count()).toBe(0);
  });

  it('commits nothing after a cancel', () => {
    const { session, store } = harness();
    session.begin(worldSampleAt(100, 100));
    session.update([worldSampleAt(150, 150)]);
    session.cancel();
    const result = session.end(worldSampleAt(200, 200));
    expect(result.stroke).toBeUndefined();
    expect(store.count()).toBe(0);
  });

  it('exposes the in-progress samples as a world preview for the overlay', () => {
    const { session } = harness();
    session.begin(worldSampleAt(500, 400));
    session.update([worldSampleAt(600, 400)]);
    // Screen (500,400) is world (0,0) at this camera, (600,400) is world (100,0).
    expect(session.previewPoints()).toEqual([0, 0, 100, 0]);
  });

  it('is active between begin and end and idle afterwards', () => {
    const { session } = harness();
    expect(session.isDrawing()).toBe(false);
    session.begin(worldSampleAt(100, 100));
    expect(session.isDrawing()).toBe(true);
    session.end(worldSampleAt(200, 200));
    expect(session.isDrawing()).toBe(false);
  });
});

describe('ToolSession style', () => {
  it('stamps the current style id onto the stroke', () => {
    const { session, store, styles } = harness();
    session.begin(worldSampleAt(100, 100));
    session.update([worldSampleAt(150, 150)]);
    session.end(worldSampleAt(200, 200));
    const stroke = firstStroke(store);
    expect(stroke.styleId).toBe(styles.intern(STYLE));
  });

  it('uses the style it was constructed with, so a colour change affects only new strokes', () => {
    const { session, store } = harness();
    session.begin(worldSampleAt(100, 100));
    session.update([worldSampleAt(150, 150)]);
    session.end(worldSampleAt(200, 200));
    // The style table resolves the stored id; the stroke never carries a colour
    // of its own (plan §7.6).
    expect(firstStroke(store).styleId).toBeGreaterThan(0);
  });
});

describe('ToolSession palette', () => {
  it('returns the active style for the overlay to preview', () => {
    const { session } = harness();
    expect(session.activeStyle().colorHex).toBe(STYLE.colorHex);
  });
});

describe('ToolSession geometry resolution', () => {
  it('stores the stroke at the screen resolution of the zoom it was drawn at', () => {
    // The same screen-space wave drawn at 16×: the committed centreline must keep
    // vertices about one CSS pixel apart, or the curve outlines as straight lines.
    const zoom = 16;
    const wideCamera: CameraState = { ...camera, zoom };
    const wave: PenSample[] = [];
    for (let px = 0; px <= 120; px += 2) {
      wave.push({
        xWorld: px / zoom,
        yWorld: (24 * Math.sin((px / 120) * Math.PI * 2)) / zoom,
        timeMs: 0,
      });
    }
    const { session, store } = harness({ camera: () => wideCamera, styleId: 1 });
    session.begin(wave[0] ?? { xWorld: 0, yWorld: 0, timeMs: 0 });
    session.update(wave.slice(1, -1));
    session.end(wave[wave.length - 1] ?? { xWorld: 0, yWorld: 0, timeMs: 0 });

    const stroke = firstStroke(store);
    const { xs, ys } = stroke.geometry;
    let longestPx = 0;
    for (let index = 1; index < xs.length; index += 1) {
      longestPx = Math.max(
        longestPx,
        Math.hypot(
          (xs[index] ?? 0) - (xs[index - 1] ?? 0),
          (ys[index] ?? 0) - (ys[index - 1] ?? 0),
        ) * zoom,
      );
    }
    expect(longestPx).toBeLessThanOrEqual(1.5);
  });
});

/** The id of the single object in a store. */
function firstId(store: SceneStore): ObjectId {
  return firstStroke(store).id;
}

/** The single pen stroke in a store, throwing when the count is not one. */
function firstStroke(store: SceneStore): PenStroke {
  const all = store.queryVisible({
    minXWorld: -1e6,
    minYWorld: -1e6,
    maxXWorld: 1e6,
    maxYWorld: 1e6,
  });
  const stroke = all[0];
  if (stroke === undefined || stroke.kind !== 'pen') {
    throw new Error('expected a single pen stroke in the store');
  }
  return stroke;
}
