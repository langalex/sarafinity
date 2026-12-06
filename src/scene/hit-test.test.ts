import { describe, expect, it } from 'vite-plus/test';
import { layerId, objectId, type PenStroke } from './types.ts';
import { hitTestStroke, probeQueryRect, type EraseProbe } from './hit-test.ts';

/** A straight horizontal stroke from `(0, 0)` to `(100, 0)`. */
function line(lengthWorld = 100, pressure: readonly number[] | null = null): PenStroke {
  const count = 2;
  const xs = new Float32Array([0, lengthWorld]);
  const ys = new Float32Array([0, 0]);
  if (pressure !== null && pressure.length !== count) {
    throw new RangeError('test stroke needs one pressure per point');
  }
  return {
    kind: 'pen',
    id: objectId('line'),
    layerId: layerId('base'),
    z: 0,
    bbox: { minXWorld: 0, minYWorld: -5, maxXWorld: lengthWorld, maxYWorld: 5 },
    styleId: 1,
    seed: 0,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs,
      ys,
      pressure: pressure === null ? null : Float32Array.from(pressure),
    },
  };
}

function probe(xWorld: number, yWorld: number, radiusWorld = 2): EraseProbe {
  return { xWorld, yWorld, radiusWorld };
}

describe('hitTestStroke', () => {
  it('hits when the probe centre sits on the centreline', () => {
    expect(hitTestStroke(line(), 10, probe(50, 0))).toBe(true);
  });

  it('hits when the probe disc reaches the edge of the ink', () => {
    // Base width 10 → half-width 5. A probe of radius 2 centred 7 units away
    // just touches the ink's edge; touching counts as a hit, so an eraser
    // dragged along the edge removes the stroke the user can see it touch.
    expect(hitTestStroke(line(), 10, probe(50, 7))).toBe(true);
  });

  it('misses when the probe is clear of the ink on the nearest segment', () => {
    expect(hitTestStroke(line(), 10, probe(50, 7.5))).toBe(false);
  });

  it('measures against the nearest point of a multi-segment stroke, not its ends', () => {
    const elbow: PenStroke = {
      ...line(),
      geometry: {
        origin: { xWorld: 0, yWorld: 0 },
        xs: new Float32Array([0, 50, 50]),
        ys: new Float32Array([0, 0, 50]),
        pressure: null,
      },
      bbox: { minXWorld: 0, minYWorld: 0, maxXWorld: 55, maxYWorld: 50 },
    };
    // The vertical leg runs x = 50, so its ink edge is at x = 55 (half-width 5).
    // A probe of radius 2 centred at x = 57 just touches; 57.1 does not.
    expect(hitTestStroke(elbow, 10, probe(57, 25, 2))).toBe(true);
    expect(hitTestStroke(elbow, 10, probe(57.1, 25, 2))).toBe(false);
  });

  it('narrows the ink where pressure tapers the width', () => {
    // Base width 10 with pressure 0 at the far end: widthAt floors the fraction
    // at 0.15, so the tip is 1.5 wide and its half-width is 0.75.
    const tapered = line(100, [1, 0]);
    // Near the wide end the same offset hits.
    expect(hitTestStroke(tapered, 10, probe(0, 4, 0.5))).toBe(true);
    // Near the tapered tip it does not.
    expect(hitTestStroke(tapered, 10, probe(100, 4, 0.5))).toBe(false);
  });

  it('treats the arity-one geometry of a degenerate stroke as a single ink disc', () => {
    // Real strokes always have two points, but a restore path could hand back a
    // degenerate one; it must be erasable at its point rather than throwing.
    const dot: PenStroke = {
      ...line(),
      geometry: {
        origin: { xWorld: 0, yWorld: 0 },
        xs: new Float32Array([10]),
        ys: new Float32Array([10]),
        pressure: null,
      },
      bbox: { minXWorld: 5, minYWorld: 5, maxXWorld: 15, maxYWorld: 15 },
    };
    expect(hitTestStroke(dot, 10, probe(10, 10))).toBe(true);
    expect(hitTestStroke(dot, 10, probe(10, 20))).toBe(false);
  });

  it('rejects a non-finite probe instead of reporting a miss that looks like a dead eraser', () => {
    expect(() => hitTestStroke(line(), 10, probe(Number.NaN, 0))).toThrow(RangeError);
  });
});

describe('probeQueryRect', () => {
  it('covers the probe disc plus the widest possible ink half-width', () => {
    // A stroke of style width 20 has half-width 10, so a probe of radius 2 at
    // the origin can touch ink as far as 12 units away; the query rect must
    // include every candidate before the precise test runs.
    expect(probeQueryRect(probe(0, 0, 2), 10)).toEqual({
      minXWorld: -12,
      minYWorld: -12,
      maxXWorld: 12,
      maxYWorld: 12,
    });
  });

  it('rejects a negative half-width rather than shrinking the query into a cone', () => {
    expect(() => probeQueryRect(probe(0, 0, 2), -1)).toThrow(RangeError);
  });
});

describe('hitTestStroke with origin-rebased geometry', () => {
  it('adds the stroke origin back before measuring distance', () => {
    // ADR 0012: stored positions are offsets from `geometry.origin`. A probe in
    // world space must reach the stroke at the origin's world position, not at
    // the offsets' unstored origin of zero.
    const far: PenStroke = {
      ...line(),
      bbox: {
        minXWorld: 1_000_000,
        minYWorld: 1_000_000,
        maxXWorld: 1_000_050,
        maxYWorld: 1_000_005,
      },
      geometry: {
        origin: { xWorld: 1_000_000, yWorld: 1_000_000 },
        xs: new Float32Array([0, 50]),
        ys: new Float32Array([0, 0]),
        pressure: null,
      },
    };
    expect(hitTestStroke(far, 10, probe(1_000_025, 1_000_000))).toBe(true);
    expect(hitTestStroke(far, 10, probe(25, 0))).toBe(false);
  });
});
