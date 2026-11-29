/**
 * Applies a gesture update to the camera (M1-3).
 *
 * Split from `attach.ts` because the pinch composition rule deserves its own
 * explanation:
 *
 * A pinch is **scale about the focal point, then translate by the focal
 * movement**. Doing both keeps the content under the fingers pinned. Applying
 * only the scale makes a two-finger drag slide the document away from the
 * fingers; applying only the translation makes the pinch feel like it is
 * zooming from the screen center.
 *
 * A `cancel` update needs no camera work: the pan it replaces is discarded and
 * the camera stays where the last frame left it.
 */

import { panByScreen, zoomToCursor } from '../camera/ops.ts';
import type { GestureUpdate } from './gestures.ts';
import type { InputHost } from './attach.ts';

/**
 * Folds one gesture update into the camera.
 *
 * @param update - The update from the recognizer.
 * @param host - Camera access and the frame wake.
 */
export function applyGestureUpdate(update: GestureUpdate, host: InputHost): void {
  const camera = host.camera();
  if (update.kind === 'pan') {
    host.setCamera(panByScreen(camera, update.deltaXPx, update.deltaYPx));
    host.requestFrame();
    return;
  }
  if (update.kind === 'pinch') {
    const zoomed = zoomToCursor(
      camera,
      update.focalXPx,
      update.focalYPx,
      camera.zoom * update.scale,
    );
    host.setCamera(panByScreen(zoomed, update.deltaXPx, update.deltaYPx));
    host.requestFrame();
  }
}
