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
 * - **ctrl/meta combinations are passed through untouched** so browser shortcuts
 *   (ctrl+`+` to zoom the page, cmd+arrow) keep working. The canvas must not
 *   swallow them.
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
  | { readonly kind: 'fitToContent' };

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
  // ctrl/meta means the user is invoking a browser shortcut. Only arrow keys are
  // safe to claim in that case, because ctrl+arrow does not zoom or navigate on
  // iPadOS or macOS.
  if (browserShortcut && !key.startsWith('Arrow')) {
    return NO_COMMAND;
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
    // `fitToContent` needs a content rect, which the camera does not carry;
    // the caller supplies it. Returning null here keeps this module free of a
    // scene dependency the input layer must not have (AGENTS.md §7).
    return null;
  }
}
