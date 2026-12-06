/**
 * Property tests for the store/index contract (AGENTS.md §8.1: geometry
 * invariants and index consistency use `fast-check`).
 *
 * The example-based tests in `store.test.ts` pin the behaviours they name. These
 * cover the invariant that example tests can only sample: **the R-tree and the
 * object map never disagree**, for any sequence of adds and removes. That
 * disagreement is the silent failure described in `spatial-index.ts` — an object
 * that `get` returns but no tile query finds.
 */

import fc from 'fast-check';
import { describe, expect, it } from 'vite-plus/test';
import { isEmptyWorldRect, worldRectIntersects, type WorldRect } from '../shared/geometry.ts';
import { SceneStore } from './store.ts';
import { layerId, objectId, type PenStroke } from './types.ts';

/** Arbitrary finite rects, including zero-area ones, sanitized from `fc` output. */
const worldRect = fc
  .record({
    minXWorld: fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
    minYWorld: fc.double({ min: -1e6, max: 1e6, noNaN: true, noDefaultInfinity: true }),
    widthWorld: fc.double({ min: 0, max: 1e5, noNaN: true, noDefaultInfinity: true }),
    heightWorld: fc.double({ min: 0, max: 1e5, noNaN: true, noDefaultInfinity: true }),
  })
  .map(({ minXWorld, minYWorld, widthWorld, heightWorld }): WorldRect => ({
    minXWorld,
    minYWorld,
    maxXWorld: minXWorld + widthWorld,
    maxYWorld: minYWorld + heightWorld,
  }));

function strokeAt(id: string, bbox: WorldRect): PenStroke {
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId('base'),
    z: 0,
    bbox,
    styleId: 1,
    seed: 1,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([bbox.minXWorld]),
      ys: new Float32Array([bbox.minYWorld]),
      pressure: null,
    },
  };
}

describe('SceneStore index consistency', () => {
  it('returns exactly the objects that intersect, for any query rect', () => {
    fc.assert(
      fc.property(
        fc.array(worldRect, { minLength: 0, maxLength: 30 }),
        worldRect,
        (bboxes, query) => {
          const store = new SceneStore();
          const objects = bboxes.map((bbox, index) => strokeAt(`o${String(index)}`, bbox));
          for (const object of objects) {
            store.add(object);
          }
          const expected = objects
            .filter((object) => worldRectIntersects(object.bbox, query))
            .map((object) => object.id)
            .sort();
          const actual = store
            .queryVisible(query)
            .map((object) => object.id)
            .sort();
          expect(actual).toEqual(expected);
        },
      ),
    );
  });

  it('keeps the index consistent through interleaved adds and removes', () => {
    fc.assert(
      fc.property(fc.array(worldRect, { maxLength: 40 }), (bboxes) => {
        const store = new SceneStore();
        const alive = new Set<string>();
        bboxes.forEach((bbox, index) => {
          const id = `o${String(index)}`;
          if (index % 3 === 0 && alive.size > 0) {
            // Deterministically remove an object that is present.
            const victim = [...alive][0];
            if (victim !== undefined) {
              store.remove(objectId(victim));
              alive.delete(victim);
            }
          }
          store.add(strokeAt(id, bbox));
          alive.add(id);
        });
        const everything: WorldRect = {
          minXWorld: -1e7,
          minYWorld: -1e7,
          maxXWorld: 1e7,
          maxYWorld: 1e7,
        };
        expect(store.queryVisible(everything).length).toBe(alive.size);
        expect(store.count()).toBe(alive.size);
      }),
    );
  });

  it('unions every edit into a dirty rect that contains each edited object', () => {
    fc.assert(
      fc.property(fc.array(worldRect, { minLength: 1, maxLength: 20 }), (bboxes) => {
        const store = new SceneStore();
        const objects = bboxes.map((bbox, index) => strokeAt(`o${String(index)}`, bbox));
        for (const object of objects) {
          store.add(object);
        }
        const dirty = store.takeDirty();
        expect(isEmptyWorldRect(dirty)).toBe(false);
        for (const object of objects) {
          expect(
            dirty.minXWorld <= object.bbox.minXWorld &&
              dirty.minYWorld <= object.bbox.minYWorld &&
              dirty.maxXWorld >= object.bbox.maxXWorld &&
              dirty.maxYWorld >= object.bbox.maxYWorld,
          ).toBe(true);
        }
      }),
    );
  });
});
