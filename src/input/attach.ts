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
import {
  isPointerDown,
  toPointerSample,
  toToolSample,
  toWheelInput,
  type PointerPhase,
} from './samples.ts';
import { applyGestureUpdate } from './apply.ts';
import { KeyboardInput, keyToCommand, type KeyCommand } from './keyboard.ts';
import type { ToolInputRouter } from './tool-input.ts';

export interface InputHost {
  /** Current camera; read once per event, never cached across events. */
  camera(): CameraState;
  /** Applies a new camera state. */
  setCamera(next: CameraState): void;
  /** Asks for a frame. Must be idempotent (plan §4.2 invariant 2). */
  requestFrame(): void;
}

/**
 * The optional tool sink.
 *
 * Absent when no drawing tool is active (M1's bench and the diagnostic renderer
 * modes), in which case every pointer belongs to the camera. Present when the
 * pen is mounted: the router then decides which pointer feeds ink and which
 * feeds the camera (plan §8.2).
 */
export interface ToolSink {
  readonly router: ToolInputRouter;
  /**
   * Reverses the most recent edit.
   *
   * The scene lives above this layer (AGENTS.md §7 forbids `input` importing
   * `scene` state), so undo is a callback rather than a direct call. Absent when
   * no drawing tool is mounted.
   *
   * @returns True when an edit was reversed.
   */
  readonly undo?: () => boolean;
  /** Re-applies the most recently undone edit. @returns True when one existed. */
  readonly redo?: () => boolean;
  /**
   * Selects a tool from a keyboard shortcut (plan §7.5, M2-9).
   *
   * Absent when the app has no tool selection, e.g. the bench. The input layer
   * never decides *which* tool a key means — `tools/tool-mode.ts` does — so this
   * stays a plain forwarding callback.
   *
   * @param key - `KeyboardEvent.key` for an unmodified key press.
   * @returns True when the key selected a tool, so the handler claims it.
   */
  readonly selectTool?: (key: string) => boolean;
  /**
   * Reports the pointer's world position for the eraser cursor, or hides it.
   *
   * Only meaningful while the eraser is the active tool; the session ignores it
   * otherwise, so the handler does not need to know the active tool.
   *
   * @param xPx - Pointer x in CSS pixels.
   * @param yPx - Pointer y in CSS pixels.
   */
  readonly trackEraser?: (xPx: number, yPx: number) => void;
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
 * @param tools - The drawing-tool router, when a tool is active.
 * @returns A handle whose `dispose` removes all listeners.
 */
export function attachInput(target: HTMLElement, host: InputHost, tools?: ToolSink): InputHandle {
  const listeners = createListeners(target, host, tools);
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

/**
 * Captures a pointer, tolerating the case where the browser refuses.
 *
 * `setPointerCapture` throws `NotFoundError` when the pointer is no longer
 * active — a fast tap can be released before the handler runs, and a synthetic
 * event has no active pointer at all. Capture only keeps events coming while the
 * pointer leaves the element; the gesture works without it, so a refusal is a
 * degraded case rather than an error and must not abort the handler. Aborting
 * mid-handler is exactly how a palm landing fails to cancel the stroke in
 * progress, which is the bug this guard prevents.
 *
 * @param target - The element to capture on.
 * @param pointerId - The pointer to capture.
 */
function capturePointer(target: HTMLElement, pointerId: number): void {
  if (target.hasPointerCapture(pointerId)) {
    return;
  }
  try {
    target.setPointerCapture(pointerId);
  } catch (error) {
    // Deliberately swallowed *with a stated reason* rather than silently: the
    // only failure mode is an inactive pointer, which needs no recovery. The
    // error is surfaced through the DOM's own `pointercancel`, which the router
    // treats as a lost gesture.
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) {
      throw error;
    }
  }
}

/**
 * Builds the pointer router: tool first, then the gesture recognizer.
 *
 * The tool reports whether the recognizer should also see the event: a pen
 * stroke must not pan the camera, and a pinch must not draw. When no tool is
 * mounted the camera owns every pointer, which is M1's behaviour.
 *
 * The coalesced batch is read only for a move, and only when a tool is mounted —
 * on a down/up the event's own position is the one that matters, and reading a
 * batch on every event would allocate for nothing (plan §4.2 invariant 6).
 *
 * Extracted from `createListeners` to keep that function inside the AGENTS.md §6
 * size limit; the arbitration rule is worth its own name regardless.
 */
function createPointerRouter(
  target: HTMLElement,
  host: InputHost,
  gestures: GestureRecognizer,
  tools: ToolSink | undefined,
): (event: PointerEvent, phase: PointerPhase) => void {
  return (event: PointerEvent, phase: PointerPhase): void => {
    if (phase === 'down') {
      capturePointer(target, event.pointerId);
    }
    // The recognizer sees **every** pointer event, even one the tool consumes.
    // Feeding it selectively is what leaks a phantom pointer: a palm's `down`
    // forwarded but its `up` swallowed leaves the pinch state holding a pointer
    // that never lifts, so the recognizer never reports zero and the tool is
    // never re-armed. The tool therefore vetoes *applying the camera update*,
    // not *tracking the pointer*.
    const update = gestures.apply(toPointerSample(event, phase));
    const router = tools?.router;
    const toolConsumed = router !== undefined && routeToTool(router, event, phase);
    if (phase === 'move' && !toolConsumed) {
      // The eraser cursor follows the pointer over the canvas. This runs on the
      // move path only and never rasterizes: the session stores the position and
      // the next frame draws it (AGENTS.md §10, "no rendering in input handlers").
      tools?.trackEraser?.(event.offsetX, event.offsetY);
    }
    if (!toolConsumed) {
      applyGestureUpdate(update, host);
    }
    if (gestures.pointerCount() === 0) {
      // Every pointer has lifted; re-arm the tool so one palm cannot disable ink
      // for the rest of the session (plan §8.2).
      router?.releaseAll();
    }
  };
}

/** Forwards one pointer phase to the tool; true when the tool consumed it. */
function routeToTool(router: ToolInputRouter, event: PointerEvent, phase: PointerPhase): boolean {
  const sample = toToolSample(event, isPointerDown(event, phase), phase === 'move');
  if (phase === 'down') {
    return !router.pointerDown(sample);
  }
  if (phase === 'move') {
    return !router.pointerMove(sample);
  }
  return !router.pointerUp(sample);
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
function createListeners(target: HTMLElement, host: InputHost, tools?: ToolSink): ListenerSet {
  const gestures = new GestureRecognizer();

  const routePointer = createPointerRouter(target, host, gestures, tools);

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
      routePointer(event, 'down');
    },
    pointerMove: (event) => {
      routePointer(event, 'move');
    },
    pointerUp: (event) => {
      routePointer(event, 'up');
    },
    pointerCancel: (event) => {
      // The id matters: a palm's cancellation must not void the pen's stroke.
      tools?.router.pointerCancel(event.pointerId);
      gestures.cancel('pointercancel');
      if (target.hasPointerCapture(event.pointerId)) {
        target.releasePointerCapture(event.pointerId);
      }
    },
    wheel: onWheel,
    keydown: createKeyHandler(host, tools),
  };
}

/**
 * Builds the keyboard handler.
 *
 * Split out because the listener set is already at the function-size limit, and
 * because keyboard semantics deserve their own place to be read.
 */
function createKeyHandler(
  host: InputHost,
  tools: ToolSink | undefined,
): (event: KeyboardEvent) => void {
  const keyboard = new KeyboardInput();
  return (event: KeyboardEvent): void => {
    const browserShortcut = event.ctrlKey || event.metaKey;
    if (trySelectTool(event, host, tools, browserShortcut)) {
      return;
    }
    const command = keyToCommand(event.key, event.shiftKey, browserShortcut);
    if (command.kind === 'none') {
      return;
    }
    // Claim the key so the page does not scroll under the canvas.
    event.preventDefault();
    if (command.kind === 'undo' || command.kind === 'redo') {
      applyUndoCommand(command.kind, host, tools);
      return;
    }
    applyCameraCommand(keyboard, command, host);
  };
}

/**
 * Runs an undo or redo and wakes the loop only when something changed.
 *
 * Split from the handler for the AGENTS.md §6 complexity limit; the rule it
 * states is worth its own name: a no-op undo must not schedule a frame, or
 * pressing ctrl+z on an empty history starts an idle-stopping loop for nothing.
 */
function applyUndoCommand(
  kind: 'undo' | 'redo',
  host: InputHost,
  tools: ToolSink | undefined,
): void {
  const changed = kind === 'undo' ? tools?.undo?.() : tools?.redo?.();
  if (changed === true) {
    host.requestFrame();
  }
}

/**
 * Folds a pan or zoom command into the camera.
 *
 * Split from the handler for the same size reason. A command that maps to no
 * camera change — `fitToContent`, which needs a content rect this layer does not
 * own — leaves the camera untouched and schedules nothing.
 */
function applyCameraCommand(keyboard: KeyboardInput, command: KeyCommand, host: InputHost): void {
  const next = keyboard.apply(command, host.camera());
  if (next === null) {
    return;
  }
  host.setCamera(next);
  host.requestFrame();
}

/**
 * Claims an unmodified key as a tool selection, if the app recognises it.
 *
 * Split from the handler because it is a separate rule from camera commands, and
 * because the handler was at the AGENTS.md §6 complexity limit. Unmodified keys
 * only: ctrl+p must still open the print dialog and cmd+e must still reach the
 * browser on desktop.
 *
 * @returns True when the key selected a tool and was claimed.
 */
function trySelectTool(
  event: KeyboardEvent,
  host: InputHost,
  tools: ToolSink | undefined,
  browserShortcut: boolean,
): boolean {
  if (browserShortcut || tools?.selectTool?.(event.key) !== true) {
    return false;
  }
  event.preventDefault();
  host.requestFrame();
  return true;
}
