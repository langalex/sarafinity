/**
 * Application bootstrap: the composition root (AGENTS.md §7).
 *
 * M1: an infinite canvas that pans and zooms over a synthetic document's cached
 * tiles. No tools yet — those are M2.
 *
 * This file is the only place allowed to import across module boundaries freely.
 * It wires the pieces together and owns one piece of mutable state — the camera —
 * and delegates the frame body to `frame.ts`, because a 96-line `boot` is a
 * review defect (AGENTS.md §6).
 */

import type { CameraState } from '../camera/index.ts';
import type { WorldRect } from '../shared/index.ts';
import { attachInput, type InputHandle, type InputHost } from '../input/index.ts';
import { PerfHud } from '../perf/hud.ts';
import { generateSyntheticDocument } from '../perf/synthetic-document.ts';
import {
  DebugTileRenderer,
  FrameScheduler,
  NullRenderer,
  TileCache,
  TileRenderer,
  syncCanvasSize,
  visibleTiles,
  type Renderer,
  type TileKey,
} from '../render/index.ts';
import { mountShell, type AppShell } from './shell.ts';
import { createTileRasterizer } from './tile-rasterizer.ts';
import { createFrameBody } from './frame.ts';

/** Tile cache budget: plan §5.3 default, to be validated against M0-7's ceiling. */
const TILE_CACHE_BYTES = 64 * 1024 * 1024;
/** Synthetic document size for the M1 pan/zoom bench (plan M1-10). */
const BENCH_STROKE_COUNT = 2000;
/**
 * World area the bench document occupies.
 *
 * Deliberately much smaller than the 20k default: the M1-10 target is *many
 * objects visible at once*, so a 900 px viewport at zoom 1 should show hundreds
 * of strokes. Spreading 2000 strokes over 20k units puts ~3 in view, which
 * benches nothing.
 */
const BENCH_AREA_WORLD = 3000;
/**
 * Main-thread milliseconds per frame allowed for tile rasterization.
 *
 * Plan §5.4: the rasterizer gets a slice, tiles render inside it, and a tile is
 * atomic. Without this cap a cold cache rasterizes every visible tile in one
 * frame — measured at 1.2 s for 64 tiles, which is a 150-frame stall.
 */
const RASTER_BUDGET_MS = 4;

/** Mutable state the frame body and input share. */
export interface AppState {
  camera: CameraState;
}

/** Everything `boot` builds, so teardown can undo exactly it. */
interface App {
  readonly scheduler: FrameScheduler;
  readonly input: InputHandle;
  readonly cache: TileCache;
  readonly hud: PerfHud;
  readonly renderer: Renderer;
  readonly detachResize: () => void;
}

/**
 * Boots the app.
 *
 * @returns Teardown for listeners, the loop, and cached GPU memory.
 * @throws Error when the mount point or a 2D context is unavailable.
 */
export function boot(): () => void {
  const root = document.querySelector<HTMLElement>('#app');
  if (root === null) {
    throw new Error('bootstrap: #app element is missing from index.html');
  }
  const shell = mountShell(root);
  const sceneCtx = shell.sceneCanvas.getContext('2d');
  if (sceneCtx === null) {
    throw new Error('bootstrap: 2d context unavailable');
  }
  const app = createApp(shell, sceneCtx, new URLSearchParams(location.search));
  app.scheduler.requestFrame();
  return () => {
    app.input.dispose();
    app.detachResize();
    app.scheduler.stop();
    app.cache.clear();
    app.hud.dispose();
    app.renderer.dispose();
  };
}

/** Builds the collaboration graph and starts nothing. */
function createApp(
  shell: AppShell,
  sceneCtx: CanvasRenderingContext2D,
  params: URLSearchParams,
): App {
  const state: AppState = { camera: createCamera(shell) };
  const resizeCanvases = (): void => {
    const measured = shell.measure();
    syncCanvasSize(shell.sceneCanvas, measured.widthPx, measured.heightPx, measured.dpr);
    syncCanvasSize(shell.overlayCanvas, measured.widthPx, measured.heightPx, measured.dpr);
    state.camera = {
      ...state.camera,
      viewportWidthPx: measured.widthPx,
      viewportHeightPx: measured.heightPx,
      dpr: measured.dpr,
    };
  };
  resizeCanvases();

  const cache = new TileCache(TILE_CACHE_BYTES);
  const document = generateSyntheticDocument({
    strokeCount: BENCH_STROKE_COUNT,
    seed: 42,
    areaWorld: BENCH_AREA_WORLD,
  });
  const rasterizer = createTileRasterizer(document);
  const renderer = createRenderer(cache, params);
  const hud = new PerfHud(shell.container, params.get('hud') === '1');
  const scheduler = createScheduler();
  const input = attachInput(shell.container, createInputHost(state, scheduler));

  state.camera = centerOnDocument(state.camera, document.bounds);

  const ensureVisibleTiles = createTileFiller(state, cache, rasterizer, scheduler);
  scheduler.setFrameHandler(
    createFrameBody({ state, cache, hud, renderer, sceneCtx, scheduler, ensureVisibleTiles }),
  );

  return {
    scheduler,
    input,
    cache,
    hud,
    renderer,
    detachResize: listenForResize(resizeCanvases, scheduler),
  };
}

/**
 * Centers the camera on a document at natural scale.
 *
 * `fitToContent` is deliberately not used here: fitting the whole document
 * shrinks a stroke to a fraction of a pixel, which looks like a blank canvas and
 * benches nothing. Fit-to-content belongs to a UI action, not to boot.
 *
 * @param camera - The camera to reposition.
 * @param bounds - Document bounds in world units.
 * @returns A camera centered on the document at zoom 1.
 */
function centerOnDocument(camera: CameraState, bounds: WorldRect): CameraState {
  return {
    ...camera,
    centerWorldX: (bounds.minXWorld + bounds.maxXWorld) / 2,
    centerWorldY: (bounds.minYWorld + bounds.maxYWorld) / 2,
    zoom: 1,
  };
}

/**
 * Builds the budgeted tile filler (plan §5.4).
 *
 * Stops at `RASTER_BUDGET_MS` and asks for another frame, so a cold cache fills
 * over several frames instead of stalling one for a second. Tiles not yet
 * resident composite from an ancestor meanwhile (plan §4.2 invariant 8).
 *
 * @returns A function that rasterizes as many missing visible tiles as fit.
 */
function createTileFiller(
  state: AppState,
  cache: TileCache,
  rasterizer: ReturnType<typeof createTileRasterizer>,
  scheduler: FrameScheduler,
): () => void {
  return (): void => {
    const deadline = performance.now() + RASTER_BUDGET_MS;
    for (const tile of visibleTiles(state.camera) as readonly TileKey[]) {
      if (cache.has(tile)) {
        continue;
      }
      if (performance.now() >= deadline) {
        scheduler.requestFrame();
        return;
      }
      cache.set(tile, rasterizer.rasterize(tile));
    }
  };
}

/**
 * Chooses the renderer.
 *
 * Tiles by default; `?renderer=debug` swaps in tile borders and LOD labels, and
 * `?renderer=none` draws only the background (useful for isolating blit cost
 * when profiling on device).
 */
function createRenderer(cache: TileCache, params: URLSearchParams): Renderer {
  const mode = params.get('renderer');
  if (mode === 'debug') {
    return new DebugTileRenderer();
  }
  if (mode === 'none') {
    return new NullRenderer();
  }
  return new TileRenderer({ cache });
}

/** Builds the initial camera from the measured viewport. */
function createCamera(shell: AppShell): CameraState {
  const measured = shell.measure();
  return {
    centerWorldX: 0,
    centerWorldY: 0,
    zoom: 1,
    viewportWidthPx: measured.widthPx,
    viewportHeightPx: measured.heightPx,
    dpr: measured.dpr,
  };
}

/** Creates the single frame loop bound to the browser's rAF. */
function createScheduler(): FrameScheduler {
  return new FrameScheduler({
    request: (callback) => {
      requestAnimationFrame(callback);
    },
    cancel: () => {
      // One outstanding frame and no id handle: rAF cannot be cancelled by
      // timestamp, and the loop stops scheduling itself when idle instead.
    },
    onFrame: () => undefined,
  });
}

/** The camera accessors input needs; input never renders (plan §4.2 inv. 1). */
function createInputHost(state: AppState, scheduler: FrameScheduler): InputHost {
  return {
    camera: () => state.camera,
    setCamera: (next) => {
      state.camera = next;
    },
    requestFrame: () => {
      scheduler.requestFrame();
    },
  };
}

/** Subscribes to resize events; returns a detach function. */
function listenForResize(onResize: () => void, scheduler: FrameScheduler): () => void {
  const handle = (): void => {
    onResize();
    scheduler.requestFrame();
  };
  window.addEventListener('resize', handle);
  window.addEventListener('orientationchange', handle);
  return () => {
    window.removeEventListener('resize', handle);
    window.removeEventListener('orientationchange', handle);
  };
}

boot();
