/**
 * DOM wiring for pointer and wheel input (M1-3, M1-4).
 *
 * The rule this file exists to obey: **handlers never render** (plan §4.2
 * invariant 1). A handler converts an event into a camera command, applies it to
 * camera state, and asks the scheduler for a frame. It never touches a canvas —
 * which is why nothing here accepts a rendering context.
 */

import type { CameraState } from '../camera/transform.ts';
import { panByScreen, zoomToCursor } from '../camera/ops.ts';
import { GestureRecognizer } from './gestures.ts';
import { wheelToCameraCommand } from './wheel.ts';
import { toPointerSample, toWheelInput } from './samples.ts';
import { applyGestureUpdate } from './apply.ts';
import { KeyboardInput, keyToCommand } from './keyboard.ts';

export interface InputHost {
  /** Current camera; read once per event, never cached across events. */
  camera(): CameraState;
  /** Applies a new camera state. */
  setCamera(next: CameraState): void;
  /** Asks for a frame. Must be idempotent (plan §4.2 invariant 2). */
  requestFrame(): void;
}

export interface InputHandle {
  /** Removes every listener. */
  dispose(): void;
}

/**
 * Attaches gesture and wheel input to an element.
 *
 * @param target - The element covering the canvas (receives pointer events).
 * @param host - Camera access plus the frame wake.
 * @returns A handle whose `dispose` removes all listeners.
 */
export function attachInput(target: HTMLElement, host: InputHost): InputHandle {
  const listeners = createListeners(target, host);
  target.addEventListener('pointerdown', listeners.pointerDown);
  target.addEventListener('pointermove', listeners.pointerMove);
  target.addEventListener('pointerup', listeners.pointerUp);
  target.addEventListener('pointercancel', listeners.pointerCancel);
  // `passive: false` because the wheel handler calls preventDefault.
  target.addEventListener('wheel', listeners.wheel, { passive: false });
  // Keyboard control is an accessibility requirement (AGENTS.md §15), so the
  // element must be focusable and must handle keys itself rather than relying on
  // a global listener that would steal keys from future text fields.
  target.tabIndex = 0;
  target.addEventListener('keydown', listeners.keydown);

  return {
    dispose(): void {
      target.removeEventListener('pointerdown', listeners.pointerDown);
      target.removeEventListener('pointermove', listeners.pointerMove);
      target.removeEventListener('pointerup', listeners.pointerUp);
      target.removeEventListener('pointercancel', listeners.pointerCancel);
      target.removeEventListener('wheel', listeners.wheel);
      target.removeEventListener('keydown', listeners.keydown);
    },
  };
}

/** The listener set, built once so add and remove use identical references. */
interface ListenerSet {
  readonly pointerDown: (event: PointerEvent) => void;
  readonly pointerMove: (event: PointerEvent) => void;
  readonly pointerUp: (event: PointerEvent) => void;
  readonly pointerCancel: (event: PointerEvent) => void;
  readonly wheel: (event: WheelEvent) => void;
  readonly keydown: (event: KeyboardEvent) => void;
}

/** Builds the handlers, closing over one recognizer. */
function createListeners(target: HTMLElement, host: InputHost): ListenerSet {
  const gestures = new GestureRecognizer();

  const onPointer = (event: PointerEvent, isDown: boolean): void => {
    if (isDown) {
      target.setPointerCapture(event.pointerId);
    }
    applyGestureUpdate(gestures.apply(toPointerSample(event, isDown)), host);
  };

  const onWheel = (event: WheelEvent): void => {
    // The page must not scroll behind the canvas.
    event.preventDefault();
    const camera = host.camera();
    const command = wheelToCameraCommand(toWheelInput(event), camera.zoom);
    if (command.kind === 'pan') {
      host.setCamera(panByScreen(camera, command.deltaXPx, command.deltaYPx));
      host.requestFrame();
    } else if (command.kind === 'zoom') {
      host.setCamera(
        zoomToCursor(camera, command.anchorXPx, command.anchorYPx, command.targetZoom),
      );
      host.requestFrame();
    }
  };

  return {
    pointerDown: (event) => {
      onPointer(event, true);
    },
    pointerMove: (event) => {
      onPointer(event, true);
    },
    pointerUp: (event) => {
      onPointer(event, false);
    },
    pointerCancel: (event) => {
      gestures.cancel('pointercancel');
      if (target.hasPointerCapture(event.pointerId)) {
        target.releasePointerCapture(event.pointerId);
      }
    },
    wheel: onWheel,
    keydown: createKeyHandler(host),
  };
}

/**
 * Builds the keyboard handler.
 *
 * Split out because the listener set is already at the function-size limit, and
 * because keyboard semantics deserve their own place to be read.
 */
function createKeyHandler(host: InputHost): (event: KeyboardEvent) => void {
  const keyboard = new KeyboardInput();
  return (event: KeyboardEvent): void => {
    const command = keyToCommand(event.key, event.shiftKey, event.ctrlKey || event.metaKey);
    if (command.kind === 'none') {
      return;
    }
    // Claim the key so the page does not scroll under the canvas.
    event.preventDefault();
    const next = keyboard.apply(command, host.camera());
    if (next === null) {
      // `fitToContent` needs a content rect this layer does not own; it is a
      // no-op until M2 gives the scene a bounds query.
      return;
    }
    host.setCamera(next);
    host.requestFrame();
  };
}
