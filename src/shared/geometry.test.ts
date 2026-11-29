import { describe, expect, it } from 'vite-plus/test';
import {
  EMPTY_WORLD_RECT,
  expandWorldRect,
  isEmptyWorldRect,
  worldRectFromCorners,
  worldRectIntersects,
  worldRectUnion,
  type WorldRect,
} from './geometry.ts';

const a: WorldRect = { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 };

describe('worldRectFromCorners', () => {
  it('normalizes corners given in any order', () => {
    const rect = worldRectFromCorners(10, 8, 2, 1);
    expect(rect).toEqual({ minXWorld: 2, minYWorld: 1, maxXWorld: 10, maxYWorld: 8 });
  });

  it('keeps an already-ordered pair intact', () => {
    expect(worldRectFromCorners(-3, -4, 5, 6)).toEqual({
      minXWorld: -3,
      minYWorld: -4,
      maxXWorld: 5,
      maxYWorld: 6,
    });
  });
});

describe('isEmptyWorldRect', () => {
  it('treats the sentinel as empty', () => {
    expect(isEmptyWorldRect(EMPTY_WORLD_RECT)).toBe(true);
  });

  it('treats a zero-area rect as a point, not empty', () => {
    expect(isEmptyWorldRect({ minXWorld: 1, minYWorld: 1, maxXWorld: 1, maxYWorld: 1 })).toBe(
      false,
    );
  });

  it('treats an inverted rect as empty', () => {
    expect(isEmptyWorldRect({ minXWorld: 5, minYWorld: 0, maxXWorld: 1, maxYWorld: 10 })).toBe(
      true,
    );
  });
});

describe('worldRectUnion', () => {
  it('covers both inputs', () => {
    const union = worldRectUnion(a, { minXWorld: 5, minYWorld: -4, maxXWorld: 20, maxYWorld: 6 });
    expect(union).toEqual({ minXWorld: 0, minYWorld: -4, maxXWorld: 20, maxYWorld: 10 });
  });

  it('returns the non-empty operand when the other is empty', () => {
    expect(worldRectUnion(EMPTY_WORLD_RECT, a)).toEqual(a);
    expect(worldRectUnion(a, EMPTY_WORLD_RECT)).toEqual(a);
  });
});

describe('worldRectIntersects', () => {
  it('detects an overlap', () => {
    expect(
      worldRectIntersects(a, { minXWorld: 5, minYWorld: 5, maxXWorld: 15, maxYWorld: 15 }),
    ).toBe(true);
  });

  it('reports a disjoint pair as not intersecting', () => {
    expect(
      worldRectIntersects(a, { minXWorld: 11, minYWorld: 0, maxXWorld: 20, maxYWorld: 10 }),
    ).toBe(false);
  });

  it('treats touching edges as intersecting, so culling never drops a border object', () => {
    expect(
      worldRectIntersects(a, { minXWorld: 10, minYWorld: 0, maxXWorld: 20, maxYWorld: 10 }),
    ).toBe(true);
  });
});

describe('expandWorldRect', () => {
  it('grows by the padding on every side', () => {
    expect(expandWorldRect(a, 2)).toEqual({
      minXWorld: -2,
      minYWorld: -2,
      maxXWorld: 12,
      maxYWorld: 12,
    });
  });

  it('shrinks for a negative padding', () => {
    expect(expandWorldRect(a, -1)).toEqual({
      minXWorld: 1,
      minYWorld: 1,
      maxXWorld: 9,
      maxYWorld: 9,
    });
  });

  it('leaves the empty sentinel empty', () => {
    expect(isEmptyWorldRect(expandWorldRect(EMPTY_WORLD_RECT, 5))).toBe(true);
  });
});
