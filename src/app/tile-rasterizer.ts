/**
 * Tile rasterization for the M1 bench (plan §5.4; M1-9).
 *
 * Draws the synthetic document into 512² `ImageBitmap`s. This is the M1 stand-in
 * for the real rasterizer: it does the same *shape* of work — cull by bbox, draw
 * a stroke outline as one filled path, work in tile-local coordinates — without
 * styles, brushes, or text, which arrive in M2/M3.
 *
 * Two rules from the plan are honoured here because they are cheap now and
 * expensive to retrofit:
 *
 * - **Tile-local coordinates** (plan §5.1). Geometry is offset by the tile origin
 *   before tracing, so a stroke at world (1e6, 1e6) keeps full precision.
 * - **Cull before drawing** (invariant 7). Only strokes whose bbox intersects the
 *   tile are traced at all. This is exactly what the M0-2 spike omitted, and it
 *   is the difference between "one pathological tile" and a real document.
 */

import type { SyntheticDocument, SyntheticStroke } from '../perf/synthetic-document.ts';
import { CANVAS_BACKGROUND, TILE_SIZE_PX, tileWorldRect, type TileKey } from '../render/index.ts';
import { worldRectIntersects } from '../shared/index.ts';

export interface TileRasterizer {
  /** Rasterizes one tile into a bitmap. */
  rasterize(key: TileKey): ImageBitmap;
  /** Strokes that intersect a tile; exposed for tests and HUD readouts. */
  strokesInTile(key: TileKey): readonly SyntheticStroke[];
}

/**
 * Builds a rasterizer over a document.
 *
 * @param document - The synthetic document to draw.
 * @returns A rasterizer producing `ImageBitmap` tiles.
 */
export function createTileRasterizer(document: SyntheticDocument): TileRasterizer {
  const canvas = createCanvas();

  const strokesInTile = (key: TileKey): readonly SyntheticStroke[] => {
    const rect = tileWorldRect(key);
    return document.strokes.filter((stroke) => worldRectIntersects(stroke.bbox, rect));
  };

  return {
    strokesInTile,
    rasterize(key: TileKey): ImageBitmap {
      const rect = tileWorldRect(key);
      // Reset before every tile: a leftover transform silently offsets content.
      canvas.ctx.setTransform(1, 0, 0, 1, 0, 0);
      canvas.ctx.fillStyle = CANVAS_BACKGROUND;
      canvas.ctx.fillRect(0, 0, TILE_SIZE_PX, TILE_SIZE_PX);

      const strokes = strokesInTile(key);
      if (strokes.length === 0) {
        return canvas.transfer();
      }

      // The tile's world size maps onto 512 device pixels.
      const scale = TILE_SIZE_PX / (rect.maxXWorld - rect.minXWorld);
      canvas.ctx.setTransform(scale, 0, 0, scale, -rect.minXWorld * scale, -rect.minYWorld * scale);
      canvas.ctx.strokeStyle = '#1A1A1A';
      canvas.ctx.lineCap = 'round';
      canvas.ctx.lineJoin = 'round';

      for (const stroke of strokes) {
        traceStroke(canvas.ctx, stroke);
      }
      return canvas.transfer();
    },
  };
}

/** Traces one stroke as a polyline with its average width. */
function traceStroke(ctx: OffscreenCanvasRenderingContext2D, stroke: SyntheticStroke): void {
  const [firstX] = stroke.xs;
  const [firstY] = stroke.ys;
  if (firstX === undefined || firstY === undefined) {
    return;
  }
  ctx.beginPath();
  ctx.moveTo(firstX, firstY);
  for (let index = 1; index < stroke.xs.length; index += 1) {
    const x = stroke.xs[index];
    const y = stroke.ys[index];
    if (x === undefined || y === undefined) {
      continue;
    }
    ctx.lineTo(x, y);
  }
  ctx.lineWidth = averageWidth(stroke.widthsWorld);
  ctx.stroke();
}

/** Mean stroke width, guarding against an empty array. */
function averageWidth(widths: Float32Array): number {
  if (widths.length === 0) {
    return 1;
  }
  let total = 0;
  for (const width of widths) {
    total += width;
  }
  return total / widths.length;
}

interface RasterCanvas {
  /**
   * The 2D context. Typed as the offscreen flavour because that is what
   * `OffscreenCanvas.getContext('2d')` returns; every call this module makes
   * (`setTransform`, `fillRect`, `beginPath`, `moveTo`, `lineTo`, `stroke`,
   * `lineWidth`) exists on both, and the narrower type is the honest one.
   */
  readonly ctx: OffscreenCanvasRenderingContext2D;
  transfer(): ImageBitmap;
}

/**
 * Creates the offscreen drawing surface.
 *
 * `OffscreenCanvas` + `transferToImageBitmap` is what plan §5.3 specifies: it
 * avoids a copy, and the resulting `ImageBitmap` is GPU-backed where available.
 * There is no fallback to `HTMLCanvasElement` because `transferToImageBitmap` is
 * not on it — Safari 17+ has `OffscreenCanvas` (plan §11.2).
 */
function createCanvas(): RasterCanvas {
  const canvas = new OffscreenCanvas(TILE_SIZE_PX, TILE_SIZE_PX);
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('tile-rasterizer: offscreen 2d context unavailable');
  }
  return {
    ctx,
    transfer: () => canvas.transferToImageBitmap(),
  };
}
