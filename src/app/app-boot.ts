/**
 * Shared app-scaffolding: the pieces both app variants build on.
 *
 * `main.ts` chooses a variant; `drawing-app.ts` and the bench path in `main.ts`
 * share the camera, the canvas sizing, the input host, and the frame wake. Those
 * live here so neither variant re-derives them and a change to one (a dpr change
 * on resize, say) cannot reach only one variant.
 */

import { screenToWorld, type CameraState } from '../camera/index.ts';
import type { InputHost } from '../input/index.ts';
import type { PenSample } from '../tools/index.ts';
import { FrameScheduler, syncCanvasSize, type Renderer, type TileCache } from '../render/index.ts';
import type { PerfHud } from '../perf/hud.ts';
import type { AppShell } from './shell.ts';
import type { DebugChrome } from './debug-chrome.ts';

/** Mutable state the frame body and input share. */
export interface AppState {
  camera: CameraState;
}

/** The collaborators both app variants share. */
export interface AppPieces {
  readonly shell: AppShell;
  readonly sceneCtx: CanvasRenderingContext2D;
  readonly state: AppState;
  readonly cache: TileCache;
  readonly renderer: Renderer;
  readonly hud: PerfHud;
  readonly scheduler: FrameScheduler;
  /**
   * The one object every panel of the debug chrome is bound to.
   *
   * Created by the composition root rather than inside either variant, because
   * the HUD is shared by both and the drawing variant adds "Erase all" to the
   * same instance. A panel joins by calling `register` during mounting, which
   * applies the current visibility, so a late registration inherits the URL's
   * `?hud=1` state. Without the register step the drawing variant would have to
   * build a second instance, and the two surfaces could drift apart.
   */
  readonly debugChrome: DebugChrome;
}

/**
 * Sizes both canvases and folds the measurement into the camera.
 *
 * One function for both the initial mount and every resize, so a dpr change
 * cannot reach one canvas and not the other (plan §8.3: `dpr` can change when an
 * external display is connected or split view opens).
 *
 * @param shell - The canvas pair.
 * @param state - The camera to update.
 */
export function resizeCanvasPair(shell: AppShell, state: AppState): void {
  const measured = shell.measure();
  syncCanvasSize(shell.sceneCanvas, measured.widthPx, measured.heightPx, measured.dpr);
  syncCanvasSize(shell.overlayCanvas, measured.widthPx, measured.heightPx, measured.dpr);
  state.camera = {
    ...state.camera,
    viewportWidthPx: measured.widthPx,
    viewportHeightPx: measured.heightPx,
    dpr: measured.dpr,
  };
}

/** Builds the initial camera from the measured viewport. */
export function createCamera(shell: AppShell): CameraState {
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
export function createScheduler(): FrameScheduler {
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
export function createInputHost(state: AppState, scheduler: FrameScheduler): InputHost {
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

/**
 * Subscribes to resize events.
 *
 * @param onResize - Called on every resize before the frame is requested.
 * @param scheduler - Receives the frame wake.
 * @returns A detach function.
 */
export function listenForResize(onResize: () => void, scheduler: FrameScheduler): () => void {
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

/**
 * Builds the screen→world mapping a tool receives.
 *
 * Delegates to the camera projection rather than re-deriving it, so a change to
 * the transform cannot leave ink offset from the cursor.
 *
 * @param camera - Reads the current camera at sample time.
 * @returns A mapper from CSS pixels to a world sample.
 */
export function createToWorld(
  camera: () => CameraState,
): (xPx: number, yPx: number, pressure: number | undefined) => PenSample {
  return (xPx, yPx, pressure) => {
    const point = screenToWorld(camera(), xPx, yPx);
    const timeMs = performance.now();
    return pressure === undefined
      ? { xWorld: point.xWorld, yWorld: point.yWorld, timeMs }
      : { xWorld: point.xWorld, yWorld: point.yWorld, pressure, timeMs };
  };
}
