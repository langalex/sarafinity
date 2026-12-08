/**
 * Application bootstrap: the composition root (AGENTS.md §7).
 *
 * Owns the camera and the shared scaffolding, then picks one of two app
 * variants:
 *
 * - **`createDrawingApp`** (default) — the pen on an empty canvas. This is the
 *   product; see `drawing-app.ts`.
 * - **`createBenchApp`** (`?mode=bench`) — the M1 synthetic document, kept as a
 *   diagnostic because it is still the only way to measure composite cost at a
 *   known object count without a file format (plan M1-9, M1-10).
 *
 * This file is the only one allowed to import across module boundaries freely.
 * The shared scaffolding (camera, canvas sizing, frame loop, resize) lives in
 * `app-boot.ts` so neither variant re-derives it.
 */

import type { CameraState } from '../camera/index.ts';
import type { WorldRect } from '../shared/index.ts';
import { attachInput, type InputHandle } from '../input/index.ts';
import { PerfHud, attachHudTripleTap } from '../perf/hud.ts';
import { generateSyntheticDocument } from '../perf/synthetic-document.ts';
import {
  DebugTileRenderer,
  NullRenderer,
  TileCache,
  TileRenderer,
  visibleTiles,
  type FrameScheduler,
  type Renderer,
  type TileKey,
} from '../render/index.ts';
import { mountShell, type AppShell } from './shell.ts';
import { createTileRasterizer } from './tile-rasterizer.ts';
import { createFrameBody } from './frame.ts';
import { createDebugChrome, type DebugChrome } from './debug-chrome.ts';
import { createErrorLog, installErrorCapture } from './error-log.ts';
import { ErrorPanel } from './error-panel.ts';
import {
  createCamera,
  createInputHost,
  createScheduler,
  listenForResize,
  resizeCanvasPair,
  type AppPieces,
  type AppState,
} from './app-boot.ts';
import { createDrawingApp } from './drawing-app.ts';
import { createGalleryApp } from './gallery-app.ts';
import { preventBrowserZoom } from './zoom-guard.ts';
import {
  mountInstallHint,
  readInstallHintEnvironment,
  shouldShowInstallHint,
} from '../ui/index.ts';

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

/** Everything `boot` builds, so teardown can undo exactly it. */
export interface App {
  readonly scheduler: FrameScheduler;
  readonly input: InputHandle;
  readonly cache: TileCache;
  readonly hud: PerfHud;
  readonly renderer: Renderer;
  /**
   * The chrome a triple-tap reveals alongside the HUD: the HUD plus, in the
   * drawing variant, the "Erase all" button.
   */
  readonly debugChrome: DebugChrome;
  /** Removes the DOM chrome (the palette tray) the app mounted. */
  readonly detachUi: () => void;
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
  // Capture before anything mounts: a boot-time failure is exactly the one the
  // user cannot reproduce with a console attached.
  const errorLog = createErrorLog();
  const detachErrorCapture = installErrorCapture(errorLog, window);
  // Installed before either route mounts: browser zoom changes the coordinate
  // space the fixed chrome and the camera both assume, so neither route may be
  // reachable without it (plan §8.1, §8.3).
  const detachZoomGuard = preventBrowserZoom();
  const params = new URLSearchParams(location.search);
  const detachInstallHint = mountIosInstallHint(params);
  if (params.get('view') === 'gallery') {
    const gallery = createGalleryApp({ root });
    return () => {
      detachZoomGuard();
      detachInstallHint();
      detachErrorCapture();
      errorLog.dispose();
      gallery.dispose();
    };
  }
  const shell = mountShell(root);
  const sceneCtx = shell.sceneCanvas.getContext('2d');
  if (sceneCtx === null) {
    throw new Error('bootstrap: 2d context unavailable');
  }
  const app = createApp(shell, sceneCtx, params);
  // The error panel joins the same visibility as the HUD and "Erase all": one
  // triple-tap reveals all the diagnostic chrome, and none of it is on screen
  // for a stray tap. Mounted on the root, beside the input container, so its
  // Clear button is never read as a drawing gesture.
  const errorPanel = new ErrorPanel(shell.root, errorLog);
  app.debugChrome.register(errorPanel);
  // The touch path to the debug chrome for an installed iPad, where `?hud=1` is
  // unreachable (plan §10.1). Attached here, not in the app variants, because it
  // toggles chrome both variants share. The drawing app registers "Erase all"
  // with the same object, so the destructive action is never on screen for a
  // stray tap.
  const detachHudToggle = attachHudTripleTap(shell.container, app.debugChrome, () => {
    app.scheduler.requestFrame();
  });
  app.scheduler.requestFrame();
  return () => {
    detachZoomGuard();
    detachHudToggle();
    detachInstallHint();
    detachErrorCapture();
    errorPanel.dispose();
    errorLog.dispose();
    app.input.dispose();
    app.detachUi();
    app.detachResize();
    app.scheduler.stop();
    app.cache.clear();
    app.hud.dispose();
    app.renderer.dispose();
  };
}

/**
 * Mounts the Home-Screen hint when the browser is iOS Safari and the app is not
 * already installed.
 *
 * Mounted into `document.body`, not the route's root: both routes replace their
 * root's children when they mount, which would erase the hint before first paint.
 * The bench route is a developer diagnostic, not the product, so it opts out.
 *
 * @param params - The boot URL, checked for bench mode.
 * @returns A detach function; a no-op when the hint does not apply.
 */
function mountIosInstallHint(params: URLSearchParams): () => void {
  if (params.get('mode') === 'bench' || !shouldShowInstallHint(readInstallHintEnvironment())) {
    return () => undefined;
  }
  const hint = mountInstallHint({ parent: document.body });
  return () => {
    hint.dispose();
  };
}

/** Builds the collaboration graph and starts nothing. */
function createApp(
  shell: AppShell,
  sceneCtx: CanvasRenderingContext2D,
  params: URLSearchParams,
): App {
  const state: AppState = { camera: createCamera(shell) };
  resizeCanvasPair(shell, state);

  const cache = new TileCache(TILE_CACHE_BYTES);
  const hud = new PerfHud(shell.container, false);
  const debugChrome = createDebugChrome(params.get('hud') === '1');
  debugChrome.register(hud);
  const pieces: AppPieces = {
    shell,
    sceneCtx,
    state,
    cache,
    renderer: createRenderer(cache, params),
    hud,
    scheduler: createScheduler(),
    debugChrome,
  };
  return params.get('mode') === 'bench'
    ? createBenchApp(pieces)
    : createDrawingApp(pieces, routeOf(params));
}

/** Extracts the `?doc=`/`?new=` document selection from the URL. */
function routeOf(params: URLSearchParams): {
  readonly requestedDocumentId?: string;
  readonly createNew?: boolean;
} {
  const requestedDocumentId = params.get('doc');
  return {
    ...(requestedDocumentId === null ? {} : { requestedDocumentId }),
    ...(params.get('new') === '1' ? { createNew: true } : {}),
  };
}

/**
 * Builds the M1 bench: the synthetic document, pan and zoom, no drawing.
 *
 * Kept as a diagnostic path because it is still the only way to measure
 * composite cost against a known object count without a file format.
 */
function createBenchApp(pieces: AppPieces): App {
  const { shell, sceneCtx, state, cache, renderer, hud, scheduler } = pieces;
  const document = generateSyntheticDocument({
    strokeCount: BENCH_STROKE_COUNT,
    seed: 42,
    areaWorld: BENCH_AREA_WORLD,
  });
  const rasterizer = createTileRasterizer(document);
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
    // The bench has no scene to clear, so its debug chrome is the HUD alone,
    // which `createApp` already registered.
    debugChrome: pieces.debugChrome,
    detachUi: () => undefined,
    detachResize: listenForResize(() => {
      resizeCanvasPair(shell, state);
    }, scheduler),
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
 * Builds the budgeted tile filler for the bench (plan §5.4).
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

boot();
