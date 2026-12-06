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

/** A store holding `a` and `b`, plus the inverses of removing both. */
function clearedScene(): {
  readonly store: SceneStore;
  readonly undo: UndoStack;
  readonly inverses: readonly SceneOp[];
} {
  const store = new SceneStore();
  const undo = new UndoStack();
  store.add(stroke('a'));
  store.add(stroke('b'));
  const inverses: SceneOp[] = [
    store.apply({ kind: 'remove', id: objectId('a') }),
    store.apply({ kind: 'remove', id: objectId('b') }),
  ];
  return { store, undo, inverses };
}

describe('UndoStack.pushGroup', () => {
  it('records one history entry that reverses every op in the group', () => {
    const { store, undo, inverses } = clearedScene();
    undo.pushGroup(inverses);
    expect(undo.depth()).toBe(1);
    expect(undo.undo(store)).toBe(true);
    expect(store.count()).toBe(2);
    expect(undo.canUndo()).toBe(false);
  });

  it('re-applies the whole group on redo', () => {
    const { store, undo, inverses } = clearedScene();
    undo.pushGroup(inverses);
    undo.undo(store);
    expect(undo.redo(store)).toBe(true);
    expect(store.count()).toBe(0);
    expect(undo.canRedo()).toBe(false);
  });

  it('applies the group in reverse order, so a dependent sequence unwinds correctly', () => {
    // The edits are "add a" then "remove a", whose inverses are "remove a" then
    // "add a". Undoing the burst must apply the inverses newest-first: add `a`
    // and then remove it, leaving the store empty. Applying them in the given
    // order would remove nothing (it is absent) and then add it back.
    const store = new SceneStore();
    const undo = new UndoStack();
    undo.pushGroup([
      { kind: 'remove', id: objectId('a') },
      { kind: 'add', object: stroke('a') },
    ]);
    expect(undo.undo(store)).toBe(true);
    expect(store.count()).toBe(0);
  });

  it('redoes a dependent sequence in forward order', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    undo.pushGroup([
      { kind: 'remove', id: objectId('a') },
      { kind: 'add', object: stroke('a') },
    ]);
    undo.undo(store);
    expect(undo.redo(store)).toBe(true);
    expect(store.count()).toBe(0);
  });

  it('treats an empty group as no change', () => {
    const undo = new UndoStack();
    let notifications = 0;
    undo.subscribe(() => {
      notifications += 1;
    });
    undo.pushGroup([]);
    expect(undo.depth()).toBe(0);
    expect(notifications).toBe(0);
  });

  it('counts every op in the group against the retained-geometry budget', () => {
    const store = new SceneStore();
    store.add(stroke('a'));
    store.add(stroke('b'));
    // Each 2-point stroke retains 16 bytes of SoA arrays plus the 16-byte
    // float64 origin (ADR 0012); the group holds both.
    const undo = new UndoStack({ maxRetainedBytes: 1000 });
    undo.pushGroup([
      store.apply({ kind: 'remove', id: objectId('a') }),
      store.apply({ kind: 'remove', id: objectId('b') }),
    ]);
    expect(undo.retainedBytes()).toBe(64);
  });

  it('counts a group as one entry against the entry limit', () => {
    const store = new SceneStore();
    const undo = new UndoStack({ maxEntries: 1 });
    undo.pushGroup([
      { kind: 'add', object: stroke('a') },
      { kind: 'add', object: stroke('b') },
    ]);
    expect(undo.depth()).toBe(1);
    undo.pushGroup([{ kind: 'add', object: stroke('c') }]);
    expect(undo.depth()).toBe(1);
    // The older group was evicted whole; undoing leaves only the newer op.
    expect(undo.undo(store)).toBe(true);
    expect(store.get(objectId('c'))).toBeDefined();
    expect(store.get(objectId('a'))).toBeUndefined();
  });

  it('reports the op count of the next undo and redo entries', () => {
    const { store, undo, inverses } = clearedScene();
    expect(undo.undoOpCount()).toBe(0);
    expect(undo.redoOpCount()).toBe(0);
    undo.pushGroup(inverses);
    expect(undo.undoOpCount()).toBe(2);
    undo.undo(store);
    expect(undo.undoOpCount()).toBe(0);
    expect(undo.redoOpCount()).toBe(2);
  });

  it('reports one op for a single push', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    expect(undo.undoOpCount()).toBe(1);
  });

  it('discards the redo branch when a group is pushed after an undo', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    undo.undo(store);
    expect(undo.canRedo()).toBe(true);
    undo.pushGroup([{ kind: 'add', object: stroke('b') }]);
    expect(undo.canRedo()).toBe(false);
  });
});
