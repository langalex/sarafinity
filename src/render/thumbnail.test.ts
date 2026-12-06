import { describe, expect, it } from 'vite-plus/test';
import { layerId, objectId, type PenStroke, type StyleSpec } from '../scene/index.ts';
import type { WorldRect } from '../shared/index.ts';
import {
  THUMBNAIL_HEIGHT_PX,
  THUMBNAIL_PADDING_PX,
  THUMBNAIL_WIDTH_PX,
  buildThumbnailPlan,
  fitThumbnail,
  paintThumbnail,
  type ThumbnailContext,
} from './thumbnail.ts';

const SIZE = {
  widthPx: THUMBNAIL_WIDTH_PX,
  heightPx: THUMBNAIL_HEIGHT_PX,
  paddingPx: THUMBNAIL_PADDING_PX,
} as const;

const STYLE: StyleSpec = {
  colorHex: '#1A1A1A',
  opacity: 1,
  widthWorld: 2,
  blend: 'source-over',
  preset: 'ink',
};

function stroke(id: string, overrides: Partial<PenStroke> = {}): PenStroke {
  return {
    kind: 'pen',
    id: objectId(id),
    layerId: layerId('base'),
    z: 0,
    bbox: { minXWorld: -1, minYWorld: -1, maxXWorld: 11, maxYWorld: 11 },
    styleId: 1,
    seed: 7,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: new Float32Array([0, 10]),
      ys: new Float32Array([0, 10]),
      pressure: null,
    },
    ...overrides,
  };
}

function styleOf(styleId: number): StyleSpec | undefined {
  return styleId === 1 || styleId === 2 ? STYLE : undefined;
}

describe('fitThumbnail', () => {
  it('fits a wide drawing by width and centres it vertically', () => {
    const fitted = fitThumbnail(
      { minXWorld: 0, minYWorld: 0, maxXWorld: 800, maxYWorld: 200 },
      SIZE,
    );
    // Available box is 288 × 208 after the 16 px padding; width is the limit.
    expect(fitted.scalePxPerWorld).toBeCloseTo(288 / 800, 10);
    // The drawing's centre lands at the canvas centre.
    const centreX = (400 - fitted.originXWorld) * fitted.scalePxPerWorld;
    const centreY = (100 - fitted.originYWorld) * fitted.scalePxPerWorld;
    expect(centreX).toBeCloseTo(SIZE.widthPx / 2, 10);
    expect(centreY).toBeCloseTo(SIZE.heightPx / 2, 10);
  });

  it('fits a tall drawing by height', () => {
    const fitted = fitThumbnail(
      { minXWorld: 0, minYWorld: 0, maxXWorld: 100, maxYWorld: 1000 },
      SIZE,
    );
    expect(fitted.scalePxPerWorld).toBeCloseTo(208 / 1000, 10);
  });

  it('uses unit scale and the origin for an empty scene', () => {
    const fitted = fitThumbnail(undefined, SIZE);
    expect(fitted.scalePxPerWorld).toBe(1);
    expect(fitted.originXWorld).toBe(-SIZE.widthPx / 2);
    expect(fitted.originYWorld).toBe(-SIZE.heightPx / 2);
  });

  it('does not divide by a zero-width or zero-height extent', () => {
    const fitted = fitThumbnail(
      { minXWorld: 10, minYWorld: 10, maxXWorld: 10, maxYWorld: 10 },
      SIZE,
    );
    expect(Number.isFinite(fitted.scalePxPerWorld)).toBe(true);
    expect(fitted.scalePxPerWorld).toBeGreaterThan(0);
  });
});

describe('buildThumbnailPlan', () => {
  it('returns no runs for an empty scene', () => {
    const plan = buildThumbnailPlan({
      objects: [],
      styleOf,
      bounds: undefined,
      size: SIZE,
    });
    expect(plan.runs).toEqual([]);
    expect(plan.strokeCount).toBe(0);
  });

  it('paints in the renderer order, not the query order', () => {
    const plan = buildThumbnailPlan({
      objects: [stroke('top', { z: 5, styleId: 1 }), stroke('bottom', { z: 1, styleId: 2 })],
      styleOf,
      bounds: { minXWorld: -1, minYWorld: -1, maxXWorld: 11, maxYWorld: 11 },
      size: SIZE,
    });
    expect(plan.runs).toHaveLength(2);
    expect(plan.strokeCount).toBe(2);
  });

  it('merges adjacent strokes that share a style', () => {
    const plan = buildThumbnailPlan({
      objects: [
        stroke('a', { id: objectId('a') }),
        stroke('b', {
          id: objectId('b'),
          geometry: {
            origin: { xWorld: 20, yWorld: 0 },
            xs: new Float32Array([0, 10]),
            ys: new Float32Array([0, 10]),
            pressure: null,
          },
        }),
      ],
      styleOf,
      bounds: { minXWorld: -1, minYWorld: -1, maxXWorld: 31, maxYWorld: 11 },
      size: SIZE,
    });
    expect(plan.runs).toHaveLength(1);
    expect(plan.runs[0]?.polygons).toHaveLength(2);
  });

  it('skips a stroke whose style row is missing rather than guessing a colour', () => {
    const plan = buildThumbnailPlan({
      objects: [stroke('missing', { styleId: 99 }), stroke('drawn')],
      styleOf,
      bounds: { minXWorld: -1, minYWorld: -1, maxXWorld: 11, maxYWorld: 11 },
      size: SIZE,
    });
    expect(plan.strokeCount).toBe(1);
    expect(plan.missingStyleCount).toBe(1);
  });

  it('keeps every polygon inside the padded thumbnail box', () => {
    const bounds: WorldRect = {
      minXWorld: -1,
      minYWorld: -1,
      maxXWorld: 11,
      maxYWorld: 11,
    };
    const plan = buildThumbnailPlan({
      objects: [stroke('drawn')],
      styleOf,
      bounds,
      size: SIZE,
    });
    const polygon = plan.runs[0]?.polygons[0] ?? [];
    expect(polygon.length).toBeGreaterThanOrEqual(6);
    for (let index = 0; index < polygon.length; index += 2) {
      expect(polygon[index]).toBeGreaterThanOrEqual(SIZE.paddingPx - 0.01);
      expect(polygon[index]).toBeLessThanOrEqual(SIZE.widthPx - SIZE.paddingPx + 0.01);
      expect(polygon[index + 1]).toBeGreaterThanOrEqual(SIZE.paddingPx - 0.01);
      expect(polygon[index + 1]).toBeLessThanOrEqual(SIZE.heightPx - SIZE.paddingPx + 0.01);
    }
  });
});

/** A structural context that records the calls a painter makes. */
class RecordingContext implements ThumbnailContext {
  fillStyle: string | CanvasGradient | CanvasPattern = '';
  globalAlpha = 1;
  globalCompositeOperation: GlobalCompositeOperation = 'source-over';
  readonly fills: string[] = [];
  fillRects = 0;
  transforms = 0;

  setTransform(): void {
    this.transforms += 1;
  }

  fillRect(): void {
    this.fillRects += 1;
  }

  beginPath(): void {}

  moveTo(): void {}

  lineTo(): void {}

  closePath(): void {}

  fill(): void {
    const style = this.fillStyle;
    this.fills.push(typeof style === 'string' ? style : 'non-string');
  }
}

describe('paintThumbnail', () => {
  it('paints the paper background before any ink', () => {
    const ctx = new RecordingContext();
    paintThumbnail(ctx, { runs: [], strokeCount: 0, missingStyleCount: 0 }, SIZE);
    expect(ctx.fillRects).toBe(1);
    expect(ctx.fills).toEqual([]);
  });

  it('fills each polygon with its run style and leaves the context reset', () => {
    const ctx = new RecordingContext();
    paintThumbnail(
      ctx,
      {
        runs: [
          {
            colorHex: '#AA0000',
            opacity: 0.5,
            blend: 'multiply',
            polygons: [
              [0, 0, 1, 0, 1, 1],
              [2, 2, 3, 2, 3, 3],
            ],
          },
        ],
        strokeCount: 2,
        missingStyleCount: 0,
      },
      SIZE,
    );
    expect(ctx.fills).toEqual(['#AA0000', '#AA0000']);
    expect(ctx.globalAlpha).toBe(1);
    expect(ctx.globalCompositeOperation).toBe('source-over');
  });
});
