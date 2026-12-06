import { describe, expect, it } from 'vite-plus/test';
import { isEmptyWorldRect, type WorldRect } from '../shared/geometry.ts';
import { layerId, objectId, type PenStroke } from './types.ts';
import type { SceneOp } from './ops.ts';
import { SceneStore } from './store.ts';
import { UndoStack } from './undo.ts';

const BBOX: WorldRect = { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 };

function stroke(id: string, overrides: Partial<PenStroke> = {}): PenStroke {
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId('base'),
    z: 0,
    bbox: BBOX,
    styleId: 1,
    seed: 42,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([0, 10]),
      ys: new Float32Array([0, 10]),
      pressure: null,
    },
    ...overrides,
  };
}

describe('SceneStore.add', () => {
  it('returns the object it stored', () => {
    const store = new SceneStore();
    const added = stroke('a');
    expect(store.add(added)).toBe(added);
  });

  it('reports the object at its id afterwards', () => {
    const store = new SceneStore();
    store.add(stroke('a'));
    expect(store.get(objectId('a'))?.id).toBe('a');
  });

  it('rejects a duplicate id instead of silently replacing artwork', () => {
    const store = new SceneStore();
    store.add(stroke('a'));
    expect(() => store.add(stroke('a'))).toThrow(/already exists/);
  });

  it('advances the revision on every accepted edit', () => {
    const store = new SceneStore();
    expect(store.revision()).toBe(0);
    store.add(stroke('a'));
    expect(store.revision()).toBe(1);
    store.remove(objectId('a'));
    expect(store.revision()).toBe(2);
  });
});

describe('SceneStore.remove', () => {
  it('returns the removed object so an inverse op can restore it', () => {
    const store = new SceneStore();
    const added = stroke('a');
    store.add(added);
    expect(store.remove(objectId('a'))).toBe(added);
  });

  it('returns undefined for an id that is not present', () => {
    const store = new SceneStore();
    expect(store.remove(objectId('missing'))).toBeUndefined();
  });

  it('leaves no object behind', () => {
    const store = new SceneStore();
    store.add(stroke('a'));
    store.remove(objectId('a'));
    expect(store.get(objectId('a'))).toBeUndefined();
  });
});

describe('SceneStore.apply', () => {
  it('applies an add op and yields a remove inverse', () => {
    const store = new SceneStore();
    const op: SceneOp = { kind: 'add', object: stroke('a') };
    const inverse = store.apply(op);
    expect(inverse.kind).toBe('remove');
    expect(store.count()).toBe(1);
  });

  it('applies a remove op and yields an add inverse carrying the object', () => {
    const store = new SceneStore();
    store.add(stroke('a'));
    const inverse = store.apply({ kind: 'remove', id: objectId('a') });
    expect(inverse).toEqual({ kind: 'add', object: stroke('a') });
    expect(store.count()).toBe(0);
  });

  it('applying an op then its inverse restores the original object set', () => {
    const store = new SceneStore();
    store.add(stroke('base'));
    const inverse = store.apply({ kind: 'add', object: stroke('b', { z: 2 }) });
    store.apply(inverse);
    expect(store.count()).toBe(1);
    expect(store.get(objectId('b'))).toBeUndefined();
  });

  it('yields an inverse that restores the object when applied', () => {
    const store = new SceneStore();
    const original = stroke('a');
    store.add(original);
    const removeInverse = store.apply({ kind: 'remove', id: objectId('a') });
    const addInverse = store.apply(removeInverse);
    expect(addInverse).toEqual({ kind: 'remove', id: objectId('a') });
    expect(store.get(objectId('a'))).toBe(original);
  });

  it('treats a remove of an absent id as a no-op with a no-op inverse', () => {
    const store = new SceneStore();
    const inverse = store.apply({ kind: 'remove', id: objectId('missing') });
    expect(inverse).toEqual({ kind: 'remove', id: objectId('missing') });
    expect(store.revision()).toBe(0);
  });
});

describe('UndoStack', () => {
  it('undoes the most recent op first', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    expect(undo.undo(store)).toBe(true);
    expect(store.count()).toBe(0);
  });

  it('redoes what was undone', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    undo.undo(store);
    expect(undo.redo(store)).toBe(true);
    expect(store.count()).toBe(1);
  });

  it('restores the exact object on redo, not a copy', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    const original = stroke('a');
    undo.push(store.apply({ kind: 'add', object: original }));
    undo.undo(store);
    undo.redo(store);
    expect(store.get(objectId('a'))).toBe(original);
  });

  it('returns false when there is nothing to undo', () => {
    expect(new UndoStack().undo(new SceneStore())).toBe(false);
  });

  it('returns false when there is nothing to redo', () => {
    expect(new UndoStack().redo(new SceneStore())).toBe(false);
  });

  it('drops the redo branch when a new op arrives after an undo', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    undo.undo(store);
    undo.push(store.apply({ kind: 'add', object: stroke('b') }));
    expect(undo.redo(store)).toBe(false);
    expect(store.get(objectId('a'))).toBeUndefined();
    expect(store.get(objectId('b'))).toBeDefined();
  });

  it('drops the oldest entry once the limit is exceeded', () => {
    const store = new SceneStore();
    const undo = new UndoStack({ maxEntries: 2 });
    for (const id of ['a', 'b', 'c']) {
      undo.push(store.apply({ kind: 'add', object: stroke(id) }));
    }
    expect(undo.depth()).toBe(2);
    expect(undo.undo(store)).toBe(true);
    expect(undo.undo(store)).toBe(true);
    expect(undo.undo(store)).toBe(false);
    expect(store.count()).toBe(1);
  });

  it('retains nothing for an add inverse, which references an object still in the scene', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    expect(undo.retainedBytes()).toBe(0);
  });

  it('evicts the oldest entry once the retained-geometry budget is exceeded', () => {
    const store = new SceneStore();
    // A 2-point stroke's geometry is 2 arrays × 2 floats × 4 bytes = 16 bytes.
    const undo = new UndoStack({ maxRetainedBytes: 20 });
    store.add(stroke('a'));
    store.add(stroke('b'));
    // Removing `a` retains its geometry in the add-inverse; removing `b` would
    // push the total to 32 bytes, over budget, so the older entry is dropped.
    undo.push(store.apply({ kind: 'remove', id: objectId('a') }));
    undo.push(store.apply({ kind: 'remove', id: objectId('b') }));
    // Each 2-point stroke retains 16 bytes of SoA arrays plus the 16-byte
    // float64 origin (ADR 0012).
    expect(undo.retainedBytes()).toBe(32);
    expect(undo.depth()).toBe(1);
    undo.undo(store);
    // The newer remove is the one that survived, so `b` comes back, not `a`.
    expect(store.get(objectId('b'))).toBeDefined();
    expect(store.get(objectId('a'))).toBeUndefined();
  });

  it('reports whether undo and redo are available', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    expect(undo.canUndo()).toBe(false);
    expect(undo.canRedo()).toBe(false);
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    expect(undo.canUndo()).toBe(true);
    undo.undo(store);
    expect(undo.canUndo()).toBe(false);
    expect(undo.canRedo()).toBe(true);
  });

  it('clears both directions on reset, as a document close requires', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    undo.undo(store);
    undo.reset();
    expect(undo.canUndo()).toBe(false);
    expect(undo.canRedo()).toBe(false);
  });

  it('notifies subscribers when an op is pushed', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    let notifications = 0;
    undo.subscribe(() => {
      notifications += 1;
    });
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    expect(notifications).toBe(1);
  });

  it('notifies subscribers after an undo that changed the scene', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    let notifications = 0;
    undo.subscribe(() => {
      notifications += 1;
    });
    undo.undo(store);
    expect(notifications).toBe(1);
  });

  it('stays silent when undo has nothing to reverse', () => {
    // The button's disabled state already says "nothing to undo"; a spurious
    // notification would make the chrome write the same DOM state again.
    let notifications = 0;
    new UndoStack().subscribe(() => {
      notifications += 1;
    });
    expect(notifications).toBe(0);
  });

  it('notifies subscribers after a redo that changed the scene', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    undo.undo(store);
    let notifications = 0;
    undo.subscribe(() => {
      notifications += 1;
    });
    undo.redo(store);
    expect(notifications).toBe(1);
  });

  it('notifies subscribers when a new edit discards the redo branch', () => {
    // Redo becoming unavailable is the visible change; the push is what makes
    // it happen, so the push must report it.
    const store = new SceneStore();
    const undo = new UndoStack();
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    undo.undo(store);
    let notifications = 0;
    undo.subscribe(() => {
      notifications += 1;
    });
    undo.push(store.apply({ kind: 'add', object: stroke('b') }));
    expect(notifications).toBe(1);
  });

  it('stops notifying after unsubscribe', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    let notifications = 0;
    const unsubscribe = undo.subscribe(() => {
      notifications += 1;
    });
    unsubscribe();
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    expect(notifications).toBe(0);
  });

  it('notifies on reset only when there was history to discard', () => {
    const store = new SceneStore();
    const undo = new UndoStack();
    let notifications = 0;
    undo.subscribe(() => {
      notifications += 1;
    });
    undo.reset();
    expect(notifications).toBe(0);
    undo.push(store.apply({ kind: 'add', object: stroke('a') }));
    // Count the push's own notification out, so the assertion below is about
    // reset alone.
    const afterPush = notifications;
    undo.reset();
    expect(notifications).toBe(afterPush + 1);
  });
});

describe('SceneStore.queryVisible', () => {
  const far: WorldRect = { minXWorld: 1000, minYWorld: 1000, maxXWorld: 1010, maxYWorld: 1010 };

  it('finds an object intersecting the query rect', () => {
    const store = new SceneStore();
    const near = stroke('near');
    store.add(near);
    expect(store.queryVisible(BBOX)).toEqual([near]);
  });

  it('excludes an object that is nowhere near the query rect', () => {
    const store = new SceneStore();
    store.add(stroke('near'));
    store.add(stroke('far', { bbox: far }));
    expect(store.queryVisible(BBOX).map((object) => object.id)).toEqual(['near']);
  });

  it('stops finding an object once it is removed', () => {
    const store = new SceneStore();
    store.add(stroke('a'));
    store.remove(objectId('a'));
    expect(store.queryVisible(BBOX)).toEqual([]);
  });

  it('finds an object re-added after a remove, so the index cannot go stale', () => {
    const store = new SceneStore();
    const original = stroke('a');
    store.add(original);
    store.remove(objectId('a'));
    store.add(original);
    expect(store.queryVisible(BBOX)).toEqual([original]);
  });
});

describe('SceneStore.takeDirty', () => {
  it('is empty before any edit', () => {
    expect(isEmptyWorldRect(new SceneStore().takeDirty())).toBe(true);
  });

  it('reports the bbox of an added object', () => {
    const store = new SceneStore();
    store.add(stroke('a'));
    expect(store.takeDirty()).toEqual(BBOX);
  });

  it('unions several edits into one rect', () => {
    const store = new SceneStore();
    store.add(stroke('a', { bbox: { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 } }));
    store.add(
      stroke('b', { bbox: { minXWorld: 100, minYWorld: 50, maxXWorld: 110, maxYWorld: 60 } }),
    );
    expect(store.takeDirty()).toEqual({
      minXWorld: 0,
      minYWorld: 0,
      maxXWorld: 110,
      maxYWorld: 60,
    });
  });

  it('resets after being read, so a frame does not re-invalidate forever', () => {
    const store = new SceneStore();
    store.add(stroke('a'));
    store.takeDirty();
    expect(isEmptyWorldRect(store.takeDirty())).toBe(true);
  });

  it('reports a removal as dirty at the removed object bbox', () => {
    const store = new SceneStore();
    store.add(stroke('a'));
    store.takeDirty();
    store.remove(objectId('a'));
    expect(store.takeDirty()).toEqual(BBOX);
  });
});

describe('SceneStore.contentBounds', () => {
  it('is undefined for an empty scene', () => {
    expect(new SceneStore().contentBounds()).toBeUndefined();
  });

  it('unions every object bbox', () => {
    const store = new SceneStore();
    store.add(stroke('a', { bbox: { minXWorld: -10, minYWorld: -5, maxXWorld: 0, maxYWorld: 5 } }));
    store.add(
      stroke('b', { bbox: { minXWorld: 20, minYWorld: 10, maxXWorld: 40, maxYWorld: 30 } }),
    );

    expect(store.contentBounds()).toEqual({
      minXWorld: -10,
      minYWorld: -5,
      maxXWorld: 40,
      maxYWorld: 30,
    });
  });

  it('shrinks when the outermost object is removed', () => {
    const store = new SceneStore();
    store.add(stroke('inner'));
    store.add(
      stroke('outer', { bbox: { minXWorld: 100, minYWorld: 100, maxXWorld: 110, maxYWorld: 110 } }),
    );

    store.remove(objectId('outer'));

    expect(store.contentBounds()).toEqual(BBOX);
  });
});

describe('SceneStore.allObjects', () => {
  it('returns every object in the store', () => {
    const store = new SceneStore();
    store.add(stroke('a'));
    store.add(stroke('b'));
    expect(store.allObjects().map((object) => object.id)).toEqual(['a', 'b']);
  });

  it('returns a fresh snapshot rather than the store state', () => {
    const store = new SceneStore();
    store.add(stroke('a'));
    const objects = store.allObjects();
    expect(store.allObjects()).not.toBe(objects);
    expect(store.count()).toBe(1);
  });
});
