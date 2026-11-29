import { describe, expect, it } from 'vite-plus/test';
import type { TileKey } from './tile-key.ts';
import {
  CANVAS_BACKGROUND,
  paintPlan,
  type RasterSurface,
  type TileContext,
} from './scene-rasterizer.ts';
import type { StyleRun, TileDrawPlan } from './tile-draw-plan.ts';

/**
 * A recording stand-in for the tile context.
 *
 * The real context cannot exist under the `node` test environment (no DOM), and
 * what is worth asserting here is not pixels but the *call pattern*: one state
 * setup per run, one `fill` per stroke, tile-local transforms. A recording fake
 * makes those observable, which a canvas would not.
 *
 * It implements `TileContext` directly, so the production module and this fake
 * agree on the API surface by compilation rather than by convention.
 */
class RecordingContext implements TileContext {
  readonly calls: string[] = [];
  fillStyle: string | CanvasGradient | CanvasPattern = '';
  globalAlpha = 1;
  globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  private transform = { a: 1, e: 0, f: 0 };

  /**
   * Records the transform's scale and origin.
   *
   * The canvas API takes six matrix components; this test needs three. The
   * parameters are bundled to stay inside the AGENTS.md §6 limit, and the
   * unused components are named so the omission is visibly deliberate.
   */
  setTransform(...matrix: [number, number, number, number, number, number]): void {
    const [a, , , , e, f] = matrix;
    this.transform = { a, e, f };
    this.calls.push(`setTransform ${String(a)}`);
  }

  fillRect(): void {
    this.calls.push('fillRect');
  }

  beginPath(): void {
    this.calls.push('beginPath');
  }

  moveTo(): void {
    this.calls.push('moveTo');
  }

  lineTo(): void {
    this.calls.push('lineTo');
  }

  closePath(): void {
    this.calls.push('closePath');
  }

  fill(rule?: CanvasFillRule): void {
    this.calls.push(
      `fill ${String(rule)} @${describeStyle(this.fillStyle)}/${String(this.globalAlpha)}/${this.globalCompositeOperation}`,
    );
  }

  currentTransform(): { readonly a: number; readonly e: number; readonly f: number } {
    return this.transform;
  }
}

/**
 * Renders a fill style for a call record.
 *
 * `fillStyle` may legally be a gradient or pattern; production only ever sets a
 * colour string, and a test that reached for a gradient should fail loudly
 * rather than log `[object Object]`.
 */
function describeStyle(style: string | CanvasGradient | CanvasPattern): string {
  return typeof style === 'string' ? style : '<non-string fill style>';
}

/** Wraps a recording context as the surface `paintPlan` accepts. */
function fakeSurface(): { surface: RasterSurface; ctx: RecordingContext } {
  const ctx = new RecordingContext();
  return {
    ctx,
    surface: {
      ctx,
      transfer: () => {
        throw new Error('transfer is not used by paintPlan');
      },
    },
  };
}

const tile: TileKey = { i: 0, j: 0, lod: 0 };

/** A 4-vertex square polygon, tile-local. */
const SQUARE = [0, 0, 10, 0, 10, 10, 0, 10, 0, 0];

function run(overrides: Partial<StyleRun> = {}): StyleRun {
  return {
    colorHex: '#1a1a1a',
    opacity: 1,
    blend: 'source-over',
    polygons: [SQUARE],
    ...overrides,
  };
}

function plan(runs: StyleRun[]): TileDrawPlan {
  return { runs, strokeCount: runs.length, missingStyleCount: 0 };
}

describe('paintPlan', () => {
  it('clears to the background before drawing', () => {
    const { surface, ctx } = fakeSurface();
    paintPlan(surface, tile, plan([]));
    expect(ctx.calls[0]).toBe('setTransform 1');
    expect(ctx.calls[1]).toBe('fillRect');
    expect(ctx.fillStyle).toBe(CANVAS_BACKGROUND);
  });

  it('fills each stroke exactly once, with the nonzero rule', () => {
    const { surface, ctx } = fakeSurface();
    paintPlan(surface, tile, plan([run({ polygons: [SQUARE, SQUARE] })]));
    const fills = ctx.calls.filter((call) => call.startsWith('fill '));
    expect(fills).toHaveLength(2);
    expect(fills.every((call) => call.includes('nonzero'))).toBe(true);
  });

  it('sets state once per run, not once per polygon', () => {
    // Two runs, three polygons total. Each run sets colour and opacity once.
    const { surface, ctx } = fakeSurface();
    paintPlan(
      surface,
      tile,
      plan([
        run({ polygons: [SQUARE, SQUARE], colorHex: '#1a1a1a' }),
        run({ polygons: [SQUARE], colorHex: '#d93a2b', opacity: 0.5 }),
      ]),
    );
    const fills = ctx.calls.filter((call) => call.startsWith('fill '));
    expect(fills[0]).toBe('fill nonzero @#1a1a1a/1/source-over');
    expect(fills[1]).toBe('fill nonzero @#1a1a1a/1/source-over');
    expect(fills[2]).toBe('fill nonzero @#d93a2b/0.5/source-over');
  });

  it('applies the blend mode from the run', () => {
    const { surface, ctx } = fakeSurface();
    paintPlan(surface, tile, plan([run({ blend: 'multiply' })]));
    expect(ctx.calls.some((call) => call.includes('/multiply'))).toBe(true);
  });

  it('scales the path so one tile span covers the tile device edge', () => {
    const { surface, ctx } = fakeSurface();
    paintPlan(surface, tile, plan([run()]));
    // lod 0 → 512 world units across 512 device pixels, so scale 1.
    expect(ctx.currentTransform().a).toBe(1);
    // A lod 1 tile spans 256 world units, so the scale doubles.
    const lod1 = fakeSurface();
    paintPlan(lod1.surface, { i: 0, j: 0, lod: 1 }, plan([run()]));
    expect(lod1.ctx.currentTransform().a).toBe(2);
  });

  it('translates by nothing because polygons are already tile-local', () => {
    const { surface, ctx } = fakeSurface();
    paintPlan(surface, { i: 3, j: -2, lod: 0 }, plan([run()]));
    expect(ctx.currentTransform().e).toBe(0);
    expect(ctx.currentTransform().f).toBe(0);
  });

  it('skips a degenerate polygon with fewer than three vertices', () => {
    const { surface, ctx } = fakeSurface();
    paintPlan(surface, tile, plan([run({ polygons: [[0, 0, 10, 10]] })]));
    expect(ctx.calls.filter((call) => call.startsWith('fill '))).toHaveLength(0);
  });

  it('leaves alpha and blending reset so the next tile is not composited wrongly', () => {
    const { surface, ctx } = fakeSurface();
    paintPlan(surface, tile, plan([run({ opacity: 0.3, blend: 'multiply' })]));
    expect(ctx.globalAlpha).toBe(1);
    expect(ctx.globalCompositeOperation).toBe('source-over');
  });

  it('draws nothing for an empty plan but still clears', () => {
    const { surface, ctx } = fakeSurface();
    paintPlan(surface, tile, plan([]));
    expect(ctx.calls.filter((call) => call.startsWith('fill '))).toHaveLength(0);
    expect(ctx.calls).toContain('fillRect');
  });
});
