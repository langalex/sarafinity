/**
 * Public surface of the `render` module (plan §4.1).
 *
 * Tiles, LOD, compositing, and the single rAF scheduler. `render` reads scene and
 * camera state and emits pixels; it never imports UI or persistence
 * (AGENTS.md §7).
 */

export {
  MAX_LOD,
  MIN_LOD,
  TILE_SIZE_PX,
  ancestorsOf,
  idealLod,
  parentTile,
  tileKeyAt,
  tileSpanWorld,
  tileWorldRect,
  tilesInvalidatedBy,
  visibleTiles,
  type TileKey,
} from './tile-key.ts';
export { TileIndex } from './tile-index.ts';
export { viewportWorldRect } from './viewport.ts';
export { TileCache, tileByteSize, type CacheStats } from './tile-cache.ts';
export { FrameScheduler, type FrameHost, type SchedulerStats } from './scheduler.ts';
export {
  buildBlitList,
  fallbackChain,
  projectBlitRect,
  snapToDevicePixel,
  type BlitEntry,
  type TileProbe,
} from './compositor.ts';
export {
  compositeFrame,
  type CompositeResult,
  type CompositorSource,
} from './canvas-compositor.ts';
export { applyDevicePixelTransform, syncCanvasSize, type CanvasSize } from './canvas-layer.ts';
export { DebugTileRenderer, NullRenderer, type Renderer } from './renderer.ts';
export { cullToTile, outlineInTileSpace } from './stroke-path.ts';
export {
  buildTileDrawPlan,
  type DrawPlanOptions,
  type StyleRun,
  type TileDrawPlan,
} from './tile-draw-plan.ts';
export {
  CANVAS_BACKGROUND,
  createRasterSurface,
  createSceneRasterizer,
  paintPlan,
  type RasterSurface,
  type SceneRasterizer,
  type SceneRasterizerOptions,
  type TileContext,
} from './scene-rasterizer.ts';
export { clearOverlay, drawOverlayStroke, type OverlayContext } from './overlay-stroke.ts';
export { drawEraserCursor, type CursorContext, type CursorDisc } from './overlay-cursor.ts';
export { TileRenderer, type TileRendererOptions } from './tile-renderer.ts';
export {
  THUMBNAIL_DEVICE_SCALE,
  THUMBNAIL_HEIGHT_PX,
  THUMBNAIL_JPEG_QUALITY,
  THUMBNAIL_PADDING_PX,
  THUMBNAIL_WIDTH_PX,
  buildThumbnailPlan,
  fitThumbnail,
  paintThumbnail,
  renderThumbnail,
  type RenderThumbnailOptions,
  type ThumbnailContext,
  type ThumbnailPlan,
  type ThumbnailPlanOptions,
  type ThumbnailRun,
  type ThumbnailSize,
  type ThumbnailTransform,
} from './thumbnail.ts';
