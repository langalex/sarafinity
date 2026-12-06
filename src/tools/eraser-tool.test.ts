import { describe, expect, it } from 'vite-plus/test';
import {
  SceneStore,
  StyleTable,
  UndoStack,
  layerId,
  objectId,
  type ObjectId,
  type PenStroke,
  type StyleId,
} from '../scene/index.ts';
import { EraserTool } from './eraser-tool.ts';

const STYLE_SPEC = {
  colorHex: '#1a1a1a',
  opacity: 1,
  widthWorld: 10,
  blend: 'source-over',
  preset: 'ink',
} as const;

/** A straight horizontal stroke from `(0, 0)` to `(100, 0)` at style `styleId`. */
function line(id: string, styleId: StyleId, overrides: Partial<PenStroke> = {}): PenStroke {
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId('base'),
    z: 0,
    bbox: { minXWorld: 0, minYWorld: -5, maxXWorld: 100, maxYWorld: 5 },
    styleId,
    seed: 0,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([0, 100]),
      ys: new Float32Array([0, 0]),
      pressure: null,
    },
    ...overrides,
  };
}

interface Harness {
  readonly tool: EraserTool;
  readonly store: SceneStore;
  readonly undo: UndoStack;
  readonly styles: StyleTable;
  readonly removed: readonly ObjectId[];
}

type EraserOptions = ConstructorParameters<typeof EraserTool>[0];

function harness(overrides: Partial<EraserOptions> = {}): Harness {
  const store = new SceneStore();
  const undo = new UndoStack();
  const styles = new StyleTable();
  const removed: ObjectId[] = [];
  const tool = new EraserTool({
    store,
    undo,
    styles,
    radiusWorld: 5,
    onErase: (ids) => {
      removed.push(...ids);
    },
    ...overrides,
  });
  return { tool, store, undo, styles, removed };
}

describe('EraserTool', () => {
  it('removes the stroke under the probe and reports it', () => {
    const { tool, store, styles, removed } = harness();
    store.add(line('a', styles.intern(STYLE_SPEC)));
    tool.eraseAt({ xWorld: 50, yWorld: 0 });
    expect(store.count()).toBe(0);
    expect(removed).toEqual([objectId('a')]);
  });

  it('leaves a stroke the probe does not reach', () => {
    const { tool, store, styles, removed } = harness();
    store.add(line('a', styles.intern(STYLE_SPEC)));
    // Ink reaches y = 5 and the radius is 5, so y = 10.1 is clear.
    tool.eraseAt({ xWorld: 50, yWorld: 10.1 });
    expect(store.count()).toBe(1);
    expect(removed).toEqual([]);
  });

  it('records the removal as one undoable edit', () => {
    const { tool, store, styles, undo } = harness();
    store.add(line('a', styles.intern(STYLE_SPEC)));
    tool.eraseAt({ xWorld: 50, yWorld: 0 });
    expect(undo.canUndo()).toBe(true);
    expect(undo.undo(store)).toBe(true);
    expect(store.count()).toBe(1);
  });

  it('erases every stroke the probe touches in one gesture sample', () => {
    const { tool, store, styles, removed } = harness();
    const styleId = styles.intern(STYLE_SPEC);
    store.add(line('a', styleId));
    store.add(
      line('b', styleId, {
        bbox: { minXWorld: 0, minYWorld: -1, maxXWorld: 100, maxYWorld: 9 },
        geometry: {
          origin: { xWorld: 0, yWorld: 0 },
          xs: new Float32Array([0, 100]),
          ys: new Float32Array([4, 4]),
          pressure: null,
        },
      }),
    );
    // A radius of 5 at y = 2 reaches both parallel centrelines.
    tool.eraseAt({ xWorld: 50, yWorld: 2 });
    expect(store.count()).toBe(0);
    expect([...removed].sort()).toEqual([objectId('a'), objectId('b')]);
  });

  it('does not remove the same stroke twice when a drag reports overlapping probes', () => {
    const { tool, store, styles, undo } = harness();
    store.add(line('a', styles.intern(STYLE_SPEC)));
    tool.eraseAt({ xWorld: 50, yWorld: 0 });
    tool.eraseAt({ xWorld: 51, yWorld: 0 });
    tool.eraseAt({ xWorld: 52, yWorld: 0 });
    expect(store.count()).toBe(0);
    // One undo entry, not three: the stroke left the scene on the first sample.
    expect(undo.depth()).toBe(1);
  });

  it('erases nothing over empty canvas and adds no undo entry', () => {
    const { tool, store, styles, undo } = harness();
    store.add(line('a', styles.intern(STYLE_SPEC)));
    tool.eraseAt({ xWorld: 500, yWorld: 500 });
    expect(store.count()).toBe(1);
    expect(undo.canUndo()).toBe(false);
  });

  it('uses the stroke style width, not a nominal width, to decide a touch', () => {
    const { tool, store, styles } = harness({ radiusWorld: 1 });
    const thin = styles.intern({ ...STYLE_SPEC, widthWorld: 2 });
    const thick = styles.intern({ ...STYLE_SPEC, widthWorld: 40 });
    store.add(
      line('thin', thin, { bbox: { minXWorld: 0, minYWorld: -1, maxXWorld: 100, maxYWorld: 1 } }),
    );
    store.add(
      line('thick', thick, {
        bbox: { minXWorld: 0, minYWorld: -20, maxXWorld: 100, maxYWorld: 20 },
      }),
    );
    // At y = 8 the thick stroke's ink reaches and the thin one's does not.
    tool.eraseAt({ xWorld: 50, yWorld: 8 });
    expect(store.get(objectId('thin'))).toBeDefined();
    expect(store.get(objectId('thick'))).toBeUndefined();
  });

  it('re-reads a live radius per probe, so a size change takes effect mid-session', () => {
    // M2-14: the settings bar's size slider feeds a callback, not a captured
    // number. A far stroke is out of reach of a 5-unit probe and inside a 40-unit
    // one, and both must be judged against the radius current at that probe.
    let radius = 5;
    const { tool, store, styles } = harness({ radiusWorld: () => radius });
    // A centreline at y = 30, i.e. 30 units from the probe at the origin.
    store.add(
      line('far', styles.intern(STYLE_SPEC), {
        bbox: { minXWorld: 0, minYWorld: 25, maxXWorld: 100, maxYWorld: 35 },
        geometry: {
          origin: { xWorld: 0, yWorld: 0 },
          xs: new Float32Array([0, 100]),
          ys: new Float32Array([30, 30]),
          pressure: null,
        },
      }),
    );
    expect(tool.wouldEraseAt({ xWorld: 50, yWorld: 0 })).toBe(false);
    radius = 40;
    expect(tool.wouldEraseAt({ xWorld: 50, yWorld: 0 })).toBe(true);
  });

  it('rejects a live radius that becomes unusable rather than erasing nothing', () => {
    // A callback is the only way a bad radius can appear after construction
    // (a corrupt setting or a non-finite zoom); it must fail loudly at the probe.
    const { tool } = harness({ radiusWorld: () => Number.NaN });
    expect(() => tool.eraseAt({ xWorld: 0, yWorld: 0 })).toThrow(RangeError);
  });

  it('rejects a non-finite probe instead of erasing nothing silently', () => {
    const { tool } = harness();
    expect(() => tool.eraseAt({ xWorld: Number.NaN, yWorld: 0 })).toThrow(RangeError);
  });

  it('reports whether a probe would erase anything without mutating the scene', () => {
    const { tool, store, styles } = harness();
    store.add(line('a', styles.intern(STYLE_SPEC)));
    expect(tool.wouldEraseAt({ xWorld: 50, yWorld: 0 })).toBe(true);
    expect(tool.wouldEraseAt({ xWorld: 500, yWorld: 500 })).toBe(false);
    expect(store.count()).toBe(1);
  });

  it('reports the world bbox of what it removed, for tile invalidation', () => {
    const { tool, store, styles } = harness();
    store.add(line('a', styles.intern(STYLE_SPEC)));
    tool.eraseAt({ xWorld: 50, yWorld: 0 });
    const dirty = store.takeDirty();
    expect(dirty).toEqual({ minXWorld: 0, minYWorld: -5, maxXWorld: 100, maxYWorld: 5 });
  });
});
