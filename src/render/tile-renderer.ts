/**
 * The production `Renderer`: composites cached tiles (M1-7, M1-8).
 *
 * This is the default renderer. `DebugTileRenderer` draws borders and LOD labels
 * for diagnosing LOD selection; this one draws the actual document.
 *
 * A frame has two passes over the same tile set — probe residency, then blit —
 * and they use different cache calls on purpose. `has` answers "can I draw this
 * at all?" without disturbing recency order, so a tile that only serves as a
 * fallback candidate is not promoted for being *considered*. The subsequent
 * `get` during the blit is what counts as a hit and moves it to the front.
 */

import type { CameraState } from '../camera/transform.ts';
import {
  compositeFrame,
  type CompositeResult,
  type CompositorSource,
} from './canvas-compositor.ts';
import { applyDevicePixelTransform } from './canvas-layer.ts';
import type { Renderer } from './renderer.ts';
import { CANVAS_BACKGROUND } from './scene-rasterizer.ts';
import type { TileCache } from './tile-cache.ts';

export interface TileRendererOptions {
  readonly cache: TileCache;
  /** Called with this frame's composite counts, for the HUD. */
  readonly onComposite?: (result: CompositeResult) => void;
}

/** Draws tiles from the cache, with ancestor fallback for missing ones. */
export class TileRenderer implements Renderer {
  private readonly source: CompositorSource;
  private readonly onComposite: (result: CompositeResult) => void;

  constructor(options: TileRendererOptions) {
    const { cache } = options;
    this.onComposite = options.onComposite ?? ((): void => undefined);
    this.source = {
      getBitmap: (key) => cache.get(key),
      isResident: (key) => cache.has(key),
      onFrameStart: () => undefined,
      onFrameEnd: (entries) => {
        this.onComposite({
          blitCount: entries.length,
          fallbackCount: entries.reduce((total, entry) => total + (entry.isFallback ? 1 : 0), 0),
        });
      },
    };
  }

  render(ctx: CanvasRenderingContext2D, camera: CameraState): void {
    compositeFrame(ctx, camera, this.source);
  }

  /** Clears the canvas to the background without drawing tiles. */
  renderEmpty(ctx: CanvasRenderingContext2D, camera: CameraState): void {
    applyDevicePixelTransform(ctx, camera.dpr);
    ctx.fillStyle = CANVAS_BACKGROUND;
    ctx.fillRect(0, 0, camera.viewportWidthPx, camera.viewportHeightPx);
  }

  dispose(): void {
    // The cache owns the bitmaps; the renderer holds no resources of its own.
  }
}
