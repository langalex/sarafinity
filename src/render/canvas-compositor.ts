/**
 * Canvas adapter for the blit list (M1-7).
 *
 * `compositor.ts` decides *what* to draw; this file does the `drawImage` calls.
 * Kept separate so the decision logic stays testable in `node` with no DOM, and
 * so the banned-API rules have one small place to be checked (AGENTS.md §10).
 *
 * Two rules are load-bearing:
 *
 * - **No `save`/`restore` per tile.** One round of state setup for the whole
 *   frame, not one per blit.
 * - **No layout reads.** The viewport size arrives as an argument; this module
 *   never calls `getBoundingClientRect` (plan §4.2, AGENTS.md §16).
 */

import type { CameraState } from '../camera/transform.ts';
import { buildBlitList, projectBlitRect, type BlitEntry, type TileProbe } from './compositor.ts';
import { applyDevicePixelTransform } from './canvas-layer.ts';
import type { TileKey } from './tile-key.ts';

/** Background behind the tiles; matches the app's dark canvas (plan §7.6). */
const CANVAS_BACKGROUND = '#14141a';

export interface CompositorSource {
  /** Looks up a resident bitmap, or `undefined`. */
  readonly getBitmap: (key: TileKey) => ImageBitmap | undefined;
  /** Probes residency without touching LRU order. */
  readonly isResident: TileProbe;
  /** Called before drawing so tiles used this frame cannot be evicted. */
  readonly onFrameStart: () => void;
  /** Called after drawing with the entries that were used. */
  readonly onFrameEnd: (entries: readonly BlitEntry[]) => void;
}

export interface CompositeResult {
  readonly blitCount: number;
  readonly fallbackCount: number;
}

/**
 * Draws one frame of cached tiles.
 *
 * @param ctx - The scene canvas context, already sized for dpr.
 * @param camera - The current camera.
 * @param source - Bitmap lookup and lifecycle hooks.
 * @param clear - Whether to paint the background first.
 * @returns Counts for the HUD.
 */
export function compositeFrame(
  ctx: CanvasRenderingContext2D,
  camera: CameraState,
  source: CompositorSource,
  clear = true,
): CompositeResult {
  source.onFrameStart();
  applyDevicePixelTransform(ctx, camera.dpr);
  if (clear) {
    ctx.fillStyle = CANVAS_BACKGROUND;
    ctx.fillRect(0, 0, camera.viewportWidthPx, camera.viewportHeightPx);
  }

  const entries = buildBlitList(camera, source.isResident);
  let fallbackCount = 0;
  for (const entry of entries) {
    const bitmap = source.getBitmap(entry.source);
    if (bitmap === undefined) {
      continue;
    }
    if (entry.isFallback) {
      fallbackCount += 1;
    }
    const rect = projectBlitRect(camera, entry.destWorld, camera.dpr);
    ctx.drawImage(
      bitmap,
      rect.xPx,
      rect.yPx,
      // A fallback bitmap is upscaled to fill its own world rect, which the
      // snapped edges of neighbouring tiles share exactly — that is what keeps
      // the seam closed.
      Math.max(1, rect.widthPx),
      Math.max(1, rect.heightPx),
    );
  }
  source.onFrameEnd(entries);
  return { blitCount: entries.length, fallbackCount };
}
