/**
 * The `Renderer` seam (plan §3, §5.7; M1-8).
 *
 * Everything above this interface — scheduler, camera, gestures — must not know
 * whether pixels come from Canvas2D tiles or, later, a WebGL path. That is the
 * escape hatch plan §5.7 buys, and it only works if the boundary is respected
 * from the first implementation.
 *
 * Two implementations exist now: `NullRenderer` (draws nothing, used before the
 * first document loads) and `DebugTileRenderer` (tile borders and LOD labels, so
 * LOD selection and culling can be *seen* rather than inferred from tests).
 */

import type { CameraState } from '../camera/transform.ts';
import type { TileKey } from './tile-key.ts';
import { tileWorldRect } from './tile-key.ts';
import { projectBlitRect } from './compositor.ts';
import { applyDevicePixelTransform } from './canvas-layer.ts';
import { CANVAS_BACKGROUND } from './scene-rasterizer.ts';
import { visibleTiles } from './tile-key.ts';
import { idealLod } from './tile-key.ts';

export interface Renderer {
  /** Draws one frame. Must not read layout or allocate per object. */
  render(ctx: CanvasRenderingContext2D, camera: CameraState): void;
  /** Releases any cached resources. */
  dispose(): void;
}

/** Draws only the background. */
export class NullRenderer implements Renderer {
  render(ctx: CanvasRenderingContext2D, camera: CameraState): void {
    applyDevicePixelTransform(ctx, camera.dpr);
    ctx.fillStyle = CANVAS_BACKGROUND;
    ctx.fillRect(0, 0, camera.viewportWidthPx, camera.viewportHeightPx);
  }

  dispose(): void {
    // Nothing to release.
  }
}

/** The palette used by the debug overlay; high contrast against the canvas. */
const DEBUG_BORDER = 'rgba(120, 200, 255, 0.55)';
const DEBUG_LABEL_BACKGROUND = 'rgba(10, 10, 20, 0.75)';
const DEBUG_LABEL = '#9fe3ff';

/**
 * Draws tile borders and LOD labels (M1-8).
 *
 * This exists to make LOD selection, overscan, and culling visible on a device:
 * on a real iPad a wrong `idealLod` is invisible in a blank document but obvious
 * as a wall of identical labels here.
 */
export class DebugTileRenderer implements Renderer {
  private readonly overscanRings: number;

  constructor(overscanRings = 1) {
    this.overscanRings = overscanRings;
  }

  render(ctx: CanvasRenderingContext2D, camera: CameraState): void {
    applyDevicePixelTransform(ctx, camera.dpr);
    ctx.fillStyle = CANVAS_BACKGROUND;
    ctx.fillRect(0, 0, camera.viewportWidthPx, camera.viewportHeightPx);

    const tiles = visibleTiles(camera, this.overscanRings);
    const lod = idealLod(camera);
    ctx.strokeStyle = DEBUG_BORDER;
    ctx.lineWidth = 1;
    ctx.font = '11px ui-monospace, monospace';
    ctx.textBaseline = 'top';

    for (const tile of tiles) {
      const rect = projectBlitRect(camera, tileWorldRect(tile), camera.dpr);
      if (rect.widthPx < 8 || rect.heightPx < 8) {
        continue;
      }
      ctx.strokeRect(rect.xPx + 0.5, rect.yPx + 0.5, rect.widthPx - 1, rect.heightPx - 1);
      // Label only the top-left corner tile of each run: labelling every tile at
      // high LOD is thousands of fillText calls and would distort the very frame
      // time this renderer exists to illuminate.
      if (isTopLeftOfRun(tile, tiles)) {
        this.label(ctx, tile, { xPx: rect.xPx, yPx: rect.yPx, idealLod: lod });
      }
    }
  }

  dispose(): void {
    // Nothing to release.
  }

  private label(ctx: CanvasRenderingContext2D, tile: TileKey, origin: LabelOrigin): void {
    const text = `${String(tile.i)},${String(tile.j)} · L${String(tile.lod)}`;
    const width = ctx.measureText(text).width;
    ctx.fillStyle = DEBUG_LABEL_BACKGROUND;
    ctx.fillRect(origin.xPx + 2, origin.yPx + 2, width + 6, 14);
    ctx.fillStyle = tile.lod === origin.idealLod ? DEBUG_LABEL : '#ffb86b';
    ctx.fillText(text, origin.xPx + 5, origin.yPx + 4);
  }
}

/** Where to place a tile's label, and which LOD counts as "ideal". */
interface LabelOrigin {
  readonly xPx: number;
  readonly yPx: number;
  readonly idealLod: number;
}

/** True when no earlier-listed tile shares this tile's row and precedes it. */
function isTopLeftOfRun(tile: TileKey, tiles: readonly TileKey[]): boolean {
  for (const other of tiles) {
    if (other === tile) {
      return true;
    }
    if (other.j === tile.j && other.i < tile.i) {
      return false;
    }
  }
  return false;
}
