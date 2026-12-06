/**
 * Gallery previews: a whole drawing fitted onto one small bitmap.
 *
 * A thumbnail is not a tile. Tiles are world-aligned and composite into the
 * viewport; a preview is a single, self-contained image whose job is to be
 * recognisable in a gallery. It therefore gets its own fit-to-content transform
 * and paints directly, instead of asking the tile pipeline for a viewport-shaped
 * window and shrinking it.
 *
 * The plan is plain data (`ThumbnailPlan`) so the fit and the polygons can be
 * asserted in `node`; only {@link renderThumbnail} touches a canvas. Painting
 * follows the same rules as the tile rasterizer: one fill per stroke, one state
 * setup per run, no `save`/`restore` in the loop, and the paper background
 * first.
 *
 * Previews are generated off the frame path — when the user leaves the drawing
 * for the gallery — never from the rAF loop (AGENTS.md §10).
 */

import { type PenStroke, type SceneObject, type StyleSpec } from '../scene/index.ts';
import type { WorldRect } from '../shared/index.ts';
import { outlineInSpace } from './stroke-path.ts';
import { compareObjects } from './tile-draw-plan.ts';
import { CANVAS_BACKGROUND, type TileContext } from './scene-rasterizer.ts';

/** The preview's logical width; stored bitmaps are this times the device scale. */
export const THUMBNAIL_WIDTH_PX = 320;
/** The preview's logical height, matching a 4:3 card. */
export const THUMBNAIL_HEIGHT_PX = 240;
/** Breathing room around the ink at the logical size. */
export const THUMBNAIL_PADDING_PX = 16;
/**
 * Bitmaps are stored at twice the logical size.
 *
 * A gallery card is roughly 280 CSS pixels wide on an iPad, so 640 device pixels
 * is crisp on a 2× display without making the data URL large. A 640×480 JPEG at
 * quality 0.82 is tens of kilobytes, well under the catalog's per-preview cap.
 */
export const THUMBNAIL_DEVICE_SCALE = 2;
/** JPEG quality for stored previews: visual quality against catalog size. */
export const THUMBNAIL_JPEG_QUALITY = 0.82;

/** The surface dimensions a transform is fitted for. */
export interface ThumbnailSize {
  readonly widthPx: number;
  readonly heightPx: number;
  readonly paddingPx: number;
}

/** A world-to-preview mapping: pixels = (world - origin) × scale. */
export interface ThumbnailTransform {
  /** Preview pixels per world unit. Always positive and finite. */
  readonly scalePxPerWorld: number;
  /** World x that maps to pixel 0. */
  readonly originXWorld: number;
  /** World y that maps to pixel 0. */
  readonly originYWorld: number;
}

/** The exact canvas API preview painting may use. */
export type ThumbnailContext = TileContext;

/** One style group, with polygons already in preview pixels. */
export interface ThumbnailRun {
  readonly colorHex: string;
  readonly opacity: number;
  readonly blend: StyleSpec['blend'];
  readonly polygons: readonly (readonly number[])[];
}

/** What a thumbnail draws. */
export interface ThumbnailPlan {
  readonly runs: readonly ThumbnailRun[];
  /** Strokes that produced a polygon. */
  readonly strokeCount: number;
  /** Strokes skipped because their style row was missing. */
  readonly missingStyleCount: number;
}

/** The scene a plan is built from. */
export interface ThumbnailPlanOptions {
  readonly objects: readonly SceneObject[];
  readonly styleOf: (styleId: number) => StyleSpec | undefined;
  /** Content bounds; `undefined` means an empty scene. */
  readonly bounds: WorldRect | undefined;
  readonly size: ThumbnailSize;
}

/** The options for the canvas-producing entry point. */
export type RenderThumbnailOptions = Omit<ThumbnailPlanOptions, 'size'> & {
  /** Multiplier on the logical size; defaults to {@link THUMBNAIL_DEVICE_SCALE}. */
  readonly deviceScale?: number;
  /** JPEG quality in `(0, 1]`; defaults to {@link THUMBNAIL_JPEG_QUALITY}. */
  readonly quality?: number;
};

/**
 * Fits content bounds into the padded preview box.
 *
 * The limiting axis wins, so the drawing is never cropped. An empty or
 * zero-extent document still gets a valid transform — unit scale at the origin —
 * because a blank page is a legitimate preview and an infinite or `NaN` scale
 * would make the first stroke invisible.
 *
 * @param bounds - Content bounds, or `undefined` for an empty scene.
 * @param size - Preview dimensions and padding.
 * @returns The world-to-pixel mapping.
 */
export function fitThumbnail(
  bounds: WorldRect | undefined,
  size: ThumbnailSize,
): ThumbnailTransform {
  const widthPx = Math.max(1, size.widthPx);
  const heightPx = Math.max(1, size.heightPx);
  const paddingPx = Math.min(Math.max(0, size.paddingPx), widthPx / 2, heightPx / 2);
  if (bounds === undefined) {
    return {
      scalePxPerWorld: 1,
      originXWorld: -widthPx / 2,
      originYWorld: -heightPx / 2,
    };
  }

  const availableWidthPx = Math.max(1, widthPx - paddingPx * 2);
  const availableHeightPx = Math.max(1, heightPx - paddingPx * 2);
  const contentWidthWorld = Math.max(0, bounds.maxXWorld - bounds.minXWorld);
  const contentHeightWorld = Math.max(0, bounds.maxYWorld - bounds.minYWorld);
  const scaleX =
    contentWidthWorld > 0 ? availableWidthPx / contentWidthWorld : Number.POSITIVE_INFINITY;
  const scaleY =
    contentHeightWorld > 0 ? availableHeightPx / contentHeightWorld : Number.POSITIVE_INFINITY;
  const candidate = Math.min(scaleX, scaleY);
  const scalePxPerWorld = Number.isFinite(candidate) && candidate > 0 ? candidate : 1;
  const centerXWorld = (bounds.minXWorld + bounds.maxXWorld) / 2;
  const centerYWorld = (bounds.minYWorld + bounds.maxYWorld) / 2;

  return {
    scalePxPerWorld,
    originXWorld: centerXWorld - widthPx / 2 / scalePxPerWorld,
    originYWorld: centerYWorld - heightPx / 2 / scalePxPerWorld,
  };
}

/**
 * Builds the preview's draw runs.
 *
 * @param options - The scene, style lookup, bounds, and surface size.
 * @returns Polygons in preview pixels, in paint order.
 */
export function buildThumbnailPlan(options: ThumbnailPlanOptions): ThumbnailPlan {
  const { objects, styleOf, bounds, size } = options;
  const transform = fitThumbnail(bounds, size);
  const ordered = [...objects].sort(compareObjects);
  const runs: MutableThumbnailRun[] = [];
  let strokeCount = 0;
  let missingStyleCount = 0;
  let previousStyleId: number | undefined;

  for (const object of ordered) {
    if (object.kind !== 'pen') {
      continue;
    }
    const style = styleOf(object.styleId);
    if (style === undefined) {
      missingStyleCount += 1;
      continue;
    }
    const polygon = thumbnailPolygon(object, style, transform);
    if (polygon.length === 0) {
      continue;
    }
    strokeCount += 1;
    const open = runs[runs.length - 1];
    if (previousStyleId === object.styleId && open !== undefined) {
      open.polygons.push(polygon);
    } else {
      runs.push({
        colorHex: style.colorHex,
        opacity: style.opacity,
        blend: style.blend,
        polygons: [polygon],
      });
    }
    previousStyleId = object.styleId;
  }

  return { runs, strokeCount, missingStyleCount };
}

/**
 * Paints a plan into a preview context.
 *
 * Exported so a test can drive it with a recording fake and so a caller with an
 * already-created canvas does not need {@link renderThumbnail}.
 *
 * @param ctx - The target context, sized to the plan's surface.
 * @param plan - The runs to paint.
 * @param size - The surface size, used for the paper fill.
 */
export function paintThumbnail(
  ctx: ThumbnailContext,
  plan: ThumbnailPlan,
  size: ThumbnailSize,
): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = CANVAS_BACKGROUND;
  ctx.fillRect(0, 0, size.widthPx, size.heightPx);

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
        continue;
      }
      tracePolygon(ctx, polygon);
      ctx.fill('nonzero');
    }
  }
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = 'source-over';
}

/**
 * Renders a preview and returns it as a JPEG data URL.
 *
 * The result is what the catalog stores. It is deliberately a data URL rather
 * than an object URL: the gallery may be a separate page load, and a persisted
 * URL would not survive it.
 *
 * @param options - Scene, styles, bounds, and optional scale/quality.
 * @returns A `data:image/jpeg;base64,…` string.
 * @throws Error when the browser cannot provide a 2D canvas context.
 */
export function renderThumbnail(options: RenderThumbnailOptions): string {
  const deviceScale = options.deviceScale ?? THUMBNAIL_DEVICE_SCALE;
  const size: ThumbnailSize = {
    widthPx: Math.round(THUMBNAIL_WIDTH_PX * deviceScale),
    heightPx: Math.round(THUMBNAIL_HEIGHT_PX * deviceScale),
    paddingPx: Math.round(THUMBNAIL_PADDING_PX * deviceScale),
  };
  const plan = buildThumbnailPlan({ ...options, size });
  const canvas = document.createElement('canvas');
  canvas.width = size.widthPx;
  canvas.height = size.heightPx;
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('thumbnail: 2d context unavailable');
  }
  paintThumbnail(ctx, plan, size);
  return canvas.toDataURL('image/jpeg', options.quality ?? THUMBNAIL_JPEG_QUALITY);
}

/** A run while it is being appended to. */
interface MutableThumbnailRun extends ThumbnailRun {
  readonly polygons: (readonly number[])[];
}

/** Builds one stroke's polygon in preview pixels. */
function thumbnailPolygon(
  stroke: PenStroke,
  style: StyleSpec,
  transform: ThumbnailTransform,
): number[] {
  const world = outlineInSpace(stroke, style, transform.originXWorld, transform.originYWorld);
  const pixels: number[] = [];
  for (let index = 0; index < world.length; index += 2) {
    pixels.push(
      (world[index] ?? 0) * transform.scalePxPerWorld,
      (world[index + 1] ?? 0) * transform.scalePxPerWorld,
    );
  }
  return pixels;
}

/** Traces a flat polygon into the current path. */
function tracePolygon(ctx: ThumbnailContext, polygon: readonly number[]): void {
  ctx.beginPath();
  ctx.moveTo(polygon[0] ?? 0, polygon[1] ?? 0);
  for (let index = 2; index < polygon.length; index += 2) {
    ctx.lineTo(polygon[index] ?? 0, polygon[index + 1] ?? 0);
  }
  ctx.closePath();
}
