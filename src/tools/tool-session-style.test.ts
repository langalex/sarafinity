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

/**
 * Style changes come from the tray (M2-11, M2-14), which by construction is used
 * between gestures. These tests pin the rule plan §7.6 states — "Changing the
 * active colour affects only the overlay preview and new strokes" — so a settings
 * change can never rewrite ink already committed.
 */

const camera: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 1,
  viewportWidthPx: 1000,
  viewportHeightPx: 800,
  dpr: 1,
};

const INK: StyleSpec = {
  colorHex: '#1A1A1A',
  opacity: 1,
  widthWorld: 4,
  blend: 'source-over',
  preset: 'ink',
};

const MARKER: StyleSpec = {
  colorHex: '#F5C518',
  opacity: 0.4,
  widthWorld: 12,
  blend: 'multiply',
  preset: 'marker',
};

function sample(xWorld: number, yWorld: number, pressure?: number): PenSample {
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
  readonly styles: StyleTable;
  readonly inkId: number;
  readonly markerId: number;
}

function harness(): Harness {
  const store = new SceneStore();
  const undo = new UndoStack();
  const styles = new StyleTable();
  const inkId = styles.intern(INK);
  const markerId = styles.intern(MARKER);
  const session = new ToolSession({
    store,
    undo,
    styles,
    styleId: inkId,
    nextId: idFactory(),
    layerId: layerId('base'),
    z: 0,
    camera: () => camera,
  });
  return { session, store, styles, inkId, markerId };
}

/** Commits one straight stroke and returns it. */
function drawStroke(session: ToolSession, store: SceneStore, yWorld: number): PenStroke {
  session.begin(sample(0, yWorld));
  session.update([sample(50, yWorld)]);
  session.end(sample(100, yWorld));
  return lastStroke(store);
}

/** The most recently added pen stroke. */
function lastStroke(store: SceneStore): PenStroke {
  const all = store.queryVisible({
    minXWorld: -1e6,
    minYWorld: -1e6,
    maxXWorld: 1e6,
    maxYWorld: 1e6,
  });
  const pen = all.filter((object): object is PenStroke => object.kind === 'pen');
  const stroke = pen[pen.length - 1];
  if (stroke === undefined) {
    throw new Error('expected a stroke in the store');
  }
  return stroke;
}

describe('ToolSession style changes (M2-14)', () => {
  it('stamps the new style on the next stroke', () => {
    const { session, store, markerId } = harness();
    session.setStyleId(markerId);
    expect(drawStroke(session, store, 0).styleId).toBe(markerId);
  });

  it('leaves already-committed strokes on their original style', () => {
    const { session, store, inkId, markerId } = harness();
    const first = drawStroke(session, store, 0);
    session.setStyleId(markerId);
    drawStroke(session, store, 40);
    // Plan §7.6: a colour change must never alter existing artwork.
    expect(first.styleId).toBe(inkId);
  });

  it('reports the active style so the overlay previews the colour about to be drawn', () => {
    const { session, markerId } = harness();
    expect(session.activeStyle().colorHex).toBe(INK.colorHex);
    session.setStyleId(markerId);
    expect(session.activeStyle().colorHex).toBe(MARKER.colorHex);
  });

  it('cancels a stroke in flight rather than re-styling it midway', () => {
    const { session, store, markerId } = harness();
    // The tray is a between-gestures control. A style change during a gesture is
    // a caller mistake, and the honest response is to discard the stroke that
    // would otherwise be half one style and half another.
    session.begin(sample(0, 0));
    session.update([sample(50, 0)]);
    session.setStyleId(markerId);
    expect(session.isDrawing()).toBe(false);
    session.end(sample(100, 0));
    expect(store.count()).toBe(0);
  });

  it('rejects a style id that was never interned, rather than committing an unrenderable stroke', () => {
    const { session } = harness();
    expect(() => {
      session.setStyleId(99);
    }).toThrow(/not in the table/);
  });

  it('cancels nothing when the style changes between strokes', () => {
    const { session, store, markerId } = harness();
    drawStroke(session, store, 0);
    session.setStyleId(markerId);
    expect(session.isDrawing()).toBe(false);
    expect(store.count()).toBe(1);
  });
});
