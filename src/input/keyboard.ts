/**
 * Keyboard camera control (plan M1-4).
 *
 * Accessibility requirement, not a nicety: AGENTS.md §15 requires a keyboard path
 * for every action, and panning the canvas is an action. Arrow keys pan, `+`/`-`
 * zoom about the viewport center, `0` fits the view.
 *
 * Two deliberate choices:
 *
 * - **Zoom is about the viewport center, not the pointer.** A keyboard has no
 *   pointer position; inventing one (say, the last mouse position) makes the
 *   result unpredictable after a mouse gesture.
 * - **ctrl/meta combinations are passed through untouched** so browser
 *   shortcuts (cmd+arrow, ctrl+p) keep working. Page zoom is the one exception:
 *   the app-wide guard in `app/zoom-guard.ts` claims ctrl/meta with `+`, `-`,
 *   or `0`, because browser zoom would crop the fixed-position chrome. The
 *   canvas itself must not swallow any of them.
 */

import type { CameraState } from '../camera/transform.ts';
import { panByScreen, zoomToCursor } from '../camera/ops.ts';

/** Pixels per arrow-key press. */
const PAN_STEP_PX = 80;
/** Multiplier applied when a modifier asks for a coarse move. */
const COARSE_FACTOR = 4;
/** Zoom factor per `+`/`-` press. */
const ZOOM_STEP = 1.25;

export type KeyCommand =
  | { readonly kind: 'none' }
  | { readonly kind: 'pan'; readonly deltaXPx: number; readonly deltaYPx: number }
  | { readonly kind: 'zoomStep'; readonly direction: 'in' | 'out' }
  | { readonly kind: 'fitToContent' }
  | { readonly kind: 'undo' }
  | { readonly kind: 'redo' };

const NO_COMMAND: KeyCommand = { kind: 'none' };

/**
 * Translates a key press into a camera command.
 *
 * @param key - `KeyboardEvent.key`.
 * @param coarse - Whether a modifier (shift) asks for a larger step.
 * @param browserShortcut - Whether ctrl/meta is held. Such combinations belong
 *   to the browser, not the canvas, except for arrow keys.
 * @returns The command; `none` when the key is not a camera control.
 */
export function keyToCommand(key: string, coarse: boolean, browserShortcut = false): KeyCommand {
  // ctrl/meta means the user may be invoking a browser shortcut. Undo/redo are
  // the exception: ctrl/cmd+z is the universal editing convention and the canvas
  // must claim it, so it is checked before the browser-shortcut guard below.
  if (browserShortcut) {
    const edit = EDIT_COMMANDS[key];
    if (edit !== undefined) {
      // `ctrl+shift+z` is the other common redo spelling.
      return edit === 'redo' || coarse ? { kind: 'redo' } : { kind: 'undo' };
    }
    // Any other ctrl/meta combination belongs to the browser. Only arrow keys are
    // safe to claim, because ctrl+arrow does not zoom or navigate on iPadOS or macOS.
    if (!key.startsWith('Arrow')) {
      return NO_COMMAND;
    }
  }
  const step = coarse ? PAN_STEP_PX * COARSE_FACTOR : PAN_STEP_PX;
  const pan = PAN_COMMANDS[key];
  if (pan !== undefined) {
    return { kind: 'pan', deltaXPx: pan.x * step, deltaYPx: pan.y * step };
  }
  const direction = ZOOM_COMMANDS[key];
  if (direction !== undefined) {
    return { kind: 'zoomStep', direction };
  }
  if (key === '0') {
    return { kind: 'fitToContent' };
  }
  return NO_COMMAND;
}

/**
 * Editing commands reached through a ctrl/meta combination.
 *
 * A table rather than branching so `keyToCommand` stays inside the AGENTS.md §6
 * complexity limit as more shortcuts land (tool switching, save).
 */
const EDIT_COMMANDS: Readonly<Record<string, 'undo' | 'redo'>> = {
  z: 'undo',
  Z: 'undo',
  y: 'redo',
  Y: 'redo',
};

/** Pan direction per arrow key, before the step size is applied. */
const PAN_COMMANDS: Readonly<Record<string, { readonly x: number; readonly y: number }>> = {
  // Left arrow moves the *view* left, i.e. the content right.
  ArrowLeft: { x: 1, y: 0 },
  ArrowRight: { x: -1, y: 0 },
  ArrowUp: { x: 0, y: 1 },
  ArrowDown: { x: 0, y: -1 },
};

/** Zoom direction per key, including the shifted and unshifted forms. */
const ZOOM_COMMANDS: Readonly<Record<string, 'in' | 'out'>> = {
  '+': 'in',
  // `=` is the key before shift; browsers report either.
  '=': 'in',
  '-': 'out',
  _: 'out',
};

/**
 * Applies key commands to camera state.
 *
 * Holds no state of its own; it exists so `attach.ts` can share one translation
 * step between the DOM handler and tests.
 */
export class KeyboardInput {
  /**
   * Folds a command into the camera.
   *
   * @param command - A command from {@link keyToCommand}.
   * @param camera - The camera before the key press.
   * @returns The new camera, or `null` when nothing changed (so the caller does
   *   not schedule a frame for a no-op).
   */
  apply(command: KeyCommand, camera: CameraState): CameraState | null {
    if (command.kind === 'pan') {
      return panByScreen(camera, command.deltaXPx, command.deltaYPx);
    }
    if (command.kind === 'zoomStep') {
      const factor = command.direction === 'in' ? ZOOM_STEP : 1 / ZOOM_STEP;
      return zoomToCursor(
        camera,
        camera.viewportWidthPx / 2,
        camera.viewportHeightPx / 2,
        camera.zoom * factor,
      );
    }
    // `fitToContent` needs a content rect, which the camera does not carry, and
    // undo/redo mutate the scene, which this module must not import (AGENTS.md
    // §7). All three are handled by the caller via `ToolSink`, so this returns
    // null: "nothing changed in the camera".
    return null;
  }
}
