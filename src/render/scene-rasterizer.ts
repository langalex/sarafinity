/**
 * Painting a tile's draw plan onto a canvas (plan §5.4, M2-8).
 *
 * `tile-draw-plan.ts` decides what to draw; this file does the `Path2D` fills.
 * The split mirrors the compositor's: the interesting rules (cull, order, batch,
 * tile-local precision) are testable in `node`, and the canvas calls live in one
 * small file where the banned-API list can be checked at a glance.
 *
 * Rules honoured here, all from AGENTS.md §10:
 *
 * - **One `fill()` per stroke.** A stroke is a closed polygon filled once, not a
 *   run of line segments: that is what gives crisp edges at every LOD (plan
 *   §7.1).
 * - **One state setup per run**, not per object. `fillStyle`, `globalAlpha` and
 *   `globalCompositeOperation` are set when the run changes, never inside the
 *   polygon loop.
 * - **No `save`/`restore` in the loop**, no `shadowBlur`, no `filter`, no layout
 *   reads.
 * - **Tile-local coordinates only.** The transform maps one tile span onto the
 *   tile's device-pixel size, so world coordinates never reach the path.
 */

import type { CameraState } from '../camera/index.ts';
import type { SceneObject, StyleSpec } from '../scene/index.ts';
import { TILE_SIZE_PX, tileWorldRect, type TileKey } from './tile-key.ts';
import { buildTileDrawPlan, type TileDrawPlan } from './tile-draw-plan.ts';

/**
 * The document's paper colour, and the canvas clear colour.
 *
 * Paper white, not dark chrome. Plan §7.6 fixes the default ink at Black
 * `#1A1A1A` and Appendix C calls White the opaque "paper" colour, so a
 * near-black canvas makes the first stroke invisible on first launch — the
 * opposite of "a kid can draw without touching anything but the canvas". Every
 * surface that paints the document (the per-tile fill, the composite clear and
 * the diagnostic renderers' background) reads this one value, so a tile that is
 * not resident yet never shows as a different colour from its neighbours.
 */
export const CANVAS_BACKGROUND = '#FFFFFF';

/**
 * The exact canvas surface `paintPlan` drives.
 *
 * A structural subset of `CanvasRenderingContext2D` rather than the full type:
 * it documents the whole API this module is allowed to touch, so adding a
 * `shadowBlur` or a `save()` is a compile error in a test fake as well as in
 * production (AGENTS.md §10). A real context satisfies it without a cast.
 */
export interface TileContext {
  fillStyle: string | CanvasGradient | CanvasPattern;
  globalAlpha: number;
  globalCompositeOperation: GlobalCompositeOperation;
  setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  fill(fillRule?: CanvasFillRule): void;
}

/** The surface a tile is rasterized into. */
export interface RasterSurface {
  /** The 2D context, sized `TILE_SIZE_PX` square. */
  readonly ctx: TileContext;
  /** Turns the current contents into a bitmap and resets the surface. */
  transfer(): ImageBitmap;
}

export interface SceneRasterizerOptions {
  /** The offscreen surface to draw into. */
  readonly surface: RasterSurface;
  /** Resolves a style id, typically `StyleTable.get`. */
  readonly styleOf: (styleId: number) => StyleSpec | undefined;
  /** Supplies the candidates for a tile, typically a spatial-index query. */
  readonly objectsInTile: (tile: TileKey) => readonly SceneObject[];
}

export interface SceneRasterizer {
  /** Rasterizes one tile. */
  rasterize(tile: TileKey): ImageBitmap;
  /** The plan the last `rasterize` produced, for the perf HUD and tests. */
  lastPlan(): TileDrawPlan | undefined;
}

/**
 * Builds a rasterizer that draws scene objects into 512² tiles.
 *
 * @param options - Surface, style lookup, and the object query.
 * @returns A rasterizer producing `ImageBitmap` tiles.
 */
export function createSceneRasterizer(options: SceneRasterizerOptions): SceneRasterizer {
  const { surface, styleOf, objectsInTile } = options;
  let lastPlan: TileDrawPlan | undefined;

  return {
    lastPlan: () => lastPlan,
    rasterize(tile: TileKey): ImageBitmap {
      const plan = buildTileDrawPlan({ objects: objectsInTile(tile), styleOf, tile });
      lastPlan = plan;
      paintPlan(surface, tile, plan);
      return surface.transfer();
    },
  };
}

/**
 * Paints a plan onto a surface, clearing to the background first.
 *
 * Exported so the golden-image test can drive it directly with a hand-built
 * plan, without needing a store or a cache.
 *
 * @param surface - The target, sized `TILE_SIZE_PX` square.
 * @param tile - The tile being painted; its origin becomes the path origin.
 * @param plan - What to draw, in paint order.
 */
export function paintPlan(surface: RasterSurface, tile: TileKey, plan: TileDrawPlan): void {
  const { ctx } = surface;
  // Reset before every tile: a leftover transform silently offsets content.
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = CANVAS_BACKGROUND;
  ctx.fillRect(0, 0, TILE_SIZE_PX, TILE_SIZE_PX);

  // One tile spans `span` world units across `TILE_SIZE_PX` device pixels. The
  // path is already tile-local, so this is the whole transform.
  const span = tileWorldRect(tile).maxXWorld - tileWorldRect(tile).minXWorld;
  const scale = TILE_SIZE_PX / span;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);

  let currentColor = '';
  let currentOpacity = -1;
  let currentBlend = '';
  for (const run of plan.runs) {
    if (run.colorHex !== currentColor) {
      ctx.fillStyle = run.colorHex;
      currentColor = run.colorHex;
    }
    if (run.opacity !== currentOpacity) {
      ctx.globalAlpha = run.opacity;
      currentOpacity = run.opacity;
    }
    if (run.blend !== currentBlend) {
      ctx.globalCompositeOperation = run.blend;
      currentBlend = run.blend;
    }
    for (const polygon of run.polygons) {
      if (polygon.length < 6) {
        // Fewer than three vertices cannot enclose area.
        continue;
      }
      tracePolygon(ctx, polygon);
      // Nonzero winding is the plan's answer to self-intersection (§7.1): a
      // stroke that crosses itself fills its crossings instead of punching
      // holes in them.
      ctx.fill('nonzero');
    }
  }
  // Leave the surface in a defined state for the next tile.
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

/** Traces a flat polygon into the current path. */
function tracePolygon(ctx: TileContext, polygon: readonly number[]): void {
  ctx.beginPath();
  ctx.moveTo(polygon[0] ?? 0, polygon[1] ?? 0);
  for (let index = 2; index < polygon.length; index += 2) {
    ctx.lineTo(polygon[index] ?? 0, polygon[index + 1] ?? 0);
  }
  ctx.closePath();
}

/**
 * Creates the offscreen surface a rasterizer draws into.
 *
 * `OffscreenCanvas` + `transferToImageBitmap` is what plan §5.3 specifies: it
 * avoids a copy, and the result is GPU-backed where available. `transferToImageBitmap`
 * resets the canvas, so the next tile starts from a cleared surface without an
 * explicit `clearRect`.
 *
 * @param camera - Used only for `dpr`; kept in the signature so a future
 *   device-pixel-ratio change re-rasterizes at the new density (plan §8.3).
 * @returns The surface, sized for one tile at the camera's density.
 * @throws Error when an offscreen 2D context is unavailable.
 */
export function createRasterSurface(camera: CameraState): RasterSurface {
  // Tiles are already device-pixel bitmaps: `TILE_SIZE_PX` is a device-pixel
  // edge and `idealLod` folds `dpr` into the LOD. `dpr` is therefore read here
  // only to document that dependency and to keep the call site honest.
  void camera.dpr;
  const canvas = new OffscreenCanvas(TILE_SIZE_PX, TILE_SIZE_PX);
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('scene-rasterizer: offscreen 2d context unavailable');
  }
  return {
    ctx,
    transfer: () => canvas.transferToImageBitmap(),
  };
}
