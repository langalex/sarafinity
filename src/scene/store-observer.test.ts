import { describe, expect, it } from 'vite-plus/test';
import { layerId, objectId, type PenStroke } from './types.ts';
import type { SceneOp } from './ops.ts';
import { SceneStore } from './store.ts';
import { UndoStack } from './undo.ts';

const BBOX = { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 };

function stroke(id: string): PenStroke {
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId('base'),
    z: 0,
    bbox: BBOX,
    styleId: 1,
    seed: 0,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([0, 10]),
      ys: new Float32Array([0, 10]),
      pressure: null,
    },
  };
}

describe('SceneStore.observeEdits', () => {
  it('reports an add through apply as an add op', () => {
    const store = new SceneStore();
    const seen: SceneOp[] = [];
    store.observeEdits((op) => seen.push(op));
    store.apply({ kind: 'add', object: stroke('a') });
    expect(seen).toEqual([{ kind: 'add', object: stroke('a') }]);
  });

  it('reports a remove through apply as a remove op', () => {
    const store = new SceneStore();
    store.add(stroke('a'));
    const seen: SceneOp[] = [];
    store.observeEdits((op) => seen.push(op));
    store.apply({ kind: 'remove', id: objectId('a') });
    expect(seen).toEqual([{ kind: 'remove', id: objectId('a') }]);
  });

  it('reports a direct add and a direct remove', () => {
    const store = new SceneStore();
    const seen: SceneOp[] = [];
    store.observeEdits((op) => seen.push(op));
    store.add(stroke('a'));
    store.remove(objectId('a'));
    expect(seen.map((op) => op.kind)).toEqual(['add', 'remove']);
  });

  it('reports nothing for a remove of an absent id, because nothing changed', () => {
    const store = new SceneStore();
    const seen: SceneOp[] = [];
    store.observeEdits((op) => seen.push(op));
    store.remove(objectId('missing'));
    expect(seen).toEqual([]);
  });

  it('reports undo and redo, which is what makes history persistable', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    const seen: SceneOp[] = [];
    store.observeEdits((op) => seen.push(op));
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    undo.undo(store);
    undo.redo(store);
    expect(seen.map((op) => op.kind)).toEqual(['add', 'remove', 'add']);
  });

  it('stops reporting after the detach function runs', () => {
    const store = new SceneStore();
    const seen: SceneOp[] = [];
    const detach = store.observeEdits((op) => seen.push(op));
    store.add(stroke('a'));
    detach();
    store.add(stroke('b'));
    expect(seen).toHaveLength(1);
  });

  it('keeps other observers running when one detaches', () => {
    const store = new SceneStore();
    const first: SceneOp[] = [];
    const second: SceneOp[] = [];
    const detachFirst = store.observeEdits((op) => first.push(op));
    store.observeEdits((op) => second.push(op));
    store.add(stroke('a'));
    detachFirst();
    store.add(stroke('b'));
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(2);
  });
});
