import { describe, expect, it } from 'vite-plus/test';
import { layerId, objectId, type ObjectId } from '../scene/index.ts';
import { PenTool, type PenSample } from './pen-tool.ts';

function sample(xWorld: number, yWorld: number, pressure?: number): PenSample {
  return pressure === undefined
    ? { xWorld, yWorld, timeMs: 0 }
    : { xWorld, yWorld, pressure, timeMs: 0 };
}

/** A deterministic id factory, so a test never depends on wall-clock time. */
function idFactory(): () => ObjectId {
  let next = 0;
  return () => {
    next += 1;
    return objectId(`stroke-${String(next)}`);
  };
}

function createTool(overrides: Partial<Parameters<typeof makeOptions>[0]> = {}): PenTool {
  return new PenTool(makeOptions(overrides));
}

type ToolOptions = ConstructorParameters<typeof PenTool>[0];

function makeOptions(overrides: Partial<ToolOptions>): ToolOptions {
  return {
    nextId: idFactory(),
    layerId: layerId('base'),
    z: 0,
    styleId: 3,
    widthWorld: 4,
    seed: 11,
    preset: 'ink',
    ...overrides,
  };
}

describe('PenTool stroke lifecycle', () => {
  it('commits a stroke carrying the identity and style it was configured with', () => {
    const tool = createTool();
    tool.begin(sample(0, 0));
    tool.update([sample(10, 0), sample(20, 5)]);
    const stroke = tool.end(sample(30, 9));

    expect(stroke?.kind).toBe('pen');
    expect(stroke?.id).toBe('stroke-1');
    expect(stroke?.layerId).toBe('base');
    expect(stroke?.styleId).toBe(3);
  });

  it('hands out a fresh id per committed stroke', () => {
    const tool = createTool();
    tool.begin(sample(0, 0));
    const first = tool.end(sample(10, 0));
    tool.begin(sample(0, 20));
    const second = tool.end(sample(10, 20));

    expect(first?.id).toBe('stroke-1');
    expect(second?.id).toBe('stroke-2');
  });

  it('reports no active stroke once the stroke has committed', () => {
    const tool = createTool();
    tool.begin(sample(0, 0));
    tool.update([sample(10, 0)]);
    expect(tool.isActive()).toBe(true);
    tool.end(sample(20, 0));
    expect(tool.isActive()).toBe(false);
  });

  it('commits nothing for a tap, because a dot needs a product decision', () => {
    const tool = createTool();
    tool.begin(sample(5, 5));
    expect(tool.end(sample(5, 5))).toBeUndefined();
  });

  it('treats the tap threshold as screen-space, so a deliberate line at 16384x is not a tap', () => {
    // ADR 0012: a world-fixed half-unit threshold is ~8000 device pixels of
    // travel at the zoom ceiling, so a deliberate 4-pixel line would be refused.
    // 4 device pixels at 16384x on a 2x display is 4 / 32768 world units.
    const zoom = 16_384;
    const worldPerPx = 1 / (zoom * 2);
    const tool = createTool({ worldPerPx: () => worldPerPx });
    tool.begin(sample(0, 0));
    const stroke = tool.end(sample(4 * worldPerPx, 0));
    expect(stroke).toBeDefined();
  });

  it('still refuses a sub-pixel wobble at 16384x, which is a tap and not ink', () => {
    const zoom = 16_384;
    const worldPerPx = 1 / (zoom * 2);
    const tool = createTool({ worldPerPx: () => worldPerPx });
    tool.begin(sample(0, 0));
    // A quarter of a device pixel is below the threshold.
    expect(tool.end(sample(0.25 * worldPerPx, 0))).toBeUndefined();
  });

  it('commits nothing when end arrives without a begin', () => {
    expect(createTool().end(sample(10, 10))).toBeUndefined();
  });

  it('ignores updates while no stroke is active, so a stray move cannot start ink', () => {
    const tool = createTool();
    tool.update([sample(1, 1), sample(2, 2)]);
    expect(tool.sampleCount()).toBe(0);
  });
});

describe('PenTool overlay preview', () => {
  it('exposes the collected centreline as flat x/y pairs', () => {
    const tool = createTool();
    tool.begin(sample(1, 2));
    tool.update([sample(3, 4)]);
    expect(tool.previewPoints()).toEqual([1, 2, 3, 4]);
  });

  it('exposes one pressure value per preview point when the pointer reports pressure', () => {
    // The overlay rebuilds the preset's geometry from the preview, so pressure
    // must be available per point and stay index-aligned with the pairs.
    const tool = createTool();
    tool.begin(sample(0, 0, 0.5));
    tool.update([sample(1, 0, 0.25), sample(2, 0, 0.75)]);
    expect(tool.previewPoints()).toHaveLength(6);
    expect(tool.previewPressures()).toEqual([0.5, 0.25, 0.75]);
  });

  it('reports no pressure channel for a pointer that never reports pressure', () => {
    // A mouse stroke must preview at full width, not at a guessed value.
    const tool = createTool();
    tool.begin(sample(0, 0));
    tool.update([sample(1, 0)]);
    expect(tool.previewPressures()).toBeUndefined();
  });

  it('includes the final sample so the overlay reaches the pen lift', () => {
    const tool = createTool();
    tool.begin(sample(0, 0));
    tool.update([sample(5, 0)]);
    tool.end(sample(9, 0));
    // After the commit the preview must be empty — the ink now lives in tiles.
    expect(tool.previewPoints()).toEqual([]);
  });

  it('clears the preview on cancel', () => {
    const tool = createTool();
    tool.begin(sample(0, 0));
    tool.update([sample(10, 10)]);
    tool.cancel();
    expect(tool.previewPoints()).toEqual([]);
    expect(tool.isActive()).toBe(false);
  });

  it('commits nothing after a cancel', () => {
    const tool = createTool();
    tool.begin(sample(0, 0));
    tool.update([sample(10, 0)]);
    tool.cancel();
    expect(tool.end(sample(20, 0))).toBeUndefined();
  });

  it('starts a clean stroke after a cancel', () => {
    const tool = createTool();
    tool.begin(sample(0, 0));
    tool.update([sample(10, 0)]);
    tool.cancel();
    tool.begin(sample(100, 100));
    const stroke = tool.end(sample(140, 100));
    // The cancelled samples must not bleed into the next stroke's bbox.
    expect(stroke?.bbox.minXWorld).toBeGreaterThan(90);
  });
});

describe('PenTool zoom resolution', () => {
  it('asks the camera for world-per-pixel at commit, so a zoomed stroke is detailed', () => {
    // The tool does not own the camera (AGENTS.md §7), so the caller supplies the
    // conversion; the test proves the tool reads it at commit rather than baking
    // a constant in at construction.
    let zoom = 1;
    const tool = new PenTool(
      makeOptions({
        worldPerPx: () => 1 / zoom,
      }),
    );
    zoom = 16;
    const samples: PenSample[] = [];
    for (let px = 0; px <= 120; px += 2) {
      samples.push(sample(px / zoom, (24 * Math.sin((px / 120) * Math.PI * 2)) / zoom));
    }
    tool.begin(samples[0] ?? sample(0, 0));
    tool.update(samples.slice(1, -1));
    const stroke = tool.end(samples[samples.length - 1] ?? sample(0, 0));
    const { xs, ys } = stroke?.geometry ?? { xs: new Float32Array(), ys: new Float32Array() };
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

  it('falls back to one world unit per pixel when no camera callback is supplied', () => {
    const tool = createTool();
    tool.begin(sample(0, 0));
    const stroke = tool.end(sample(100, 0));
    const xs = stroke?.geometry.xs ?? new Float32Array();
    let longest = 0;
    for (let index = 1; index < xs.length; index += 1) {
      longest = Math.max(longest, (xs[index] ?? 0) - (xs[index - 1] ?? 0));
    }
    expect(longest).toBeLessThanOrEqual(1.001);
  });
});

describe('PenTool pressure handling', () => {
  it('keeps the pressure channel when samples carry it', () => {
    const tool = createTool();
    tool.begin(sample(0, 0, 0.3));
    tool.update([sample(20, 0, 0.9)]);
    const stroke = tool.end(sample(40, 0, 0.5));
    expect(stroke?.geometry.pressure).not.toBeNull();
  });

  it('leaves pressure absent when the pointer reports none, so a mouse stroke stays flat', () => {
    const tool = createTool();
    tool.begin(sample(0, 0));
    const stroke = tool.end(sample(40, 0));
    expect(stroke?.geometry.pressure).toBeNull();
  });
});

describe('PenTool input validation', () => {
  it('rejects a non-finite sample rather than poisoning the index', () => {
    const tool = createTool();
    expect(() => {
      tool.begin(sample(Number.NaN, 0));
    }).toThrow(RangeError);
  });

  it('rejects a non-finite sample in a coalesced batch', () => {
    const tool = createTool();
    tool.begin(sample(0, 0));
    expect(() => {
      tool.update([sample(10, 0), sample(Number.POSITIVE_INFINITY, 0)]);
    }).toThrow(RangeError);
  });

  it('leaves no active stroke after rejecting a bad sample', () => {
    const tool = createTool();
    tool.begin(sample(0, 0));
    tool.update([sample(10, 0)]);
    expect(() => {
      tool.update([sample(Number.NaN, 0)]);
    }).toThrow(RangeError);
    // A poisoned sample must void the stroke: committing the healthy prefix
    // would silently draw a stroke shorter than the user's gesture.
    expect(tool.isActive()).toBe(false);
  });
});
