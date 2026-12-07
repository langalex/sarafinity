/**
 * The viewport a drawing opens to.
 *
 * `fitToContent` has always existed, but boot left the camera at the world
 * origin, so an image drawn anywhere else looked blank until the user panned or
 * zoomed to find it. This module supplies the missing call: when a document
 * finishes loading, frame everything it contains, the same way the gallery
 * preview does.
 *
 * The fit runs once per document load and off the frame path. It holds no
 * state; the app owns the camera in `AppState`.
 */

import { fitToContent } from '../camera/index.ts';
import type { WorldRect } from '../shared/index.ts';
import type { AppState } from './app-boot.ts';

/** Breathing room around an opened drawing, in CSS pixels. */
export const OPEN_VIEW_PADDING_PX = 24;

/**
 * Frames a loaded drawing in the viewport.
 *
 * An empty drawing leaves the camera alone, so opening a fresh image keeps the
 * origin centred rather than zooming to an arbitrary spot.
 *
 * @param state - The app state holding the camera; the camera is replaced in place.
 * @param content - The drawing's content bounds, or `undefined` when it is empty.
 */
export function fitOpenView(state: AppState, content: WorldRect | undefined): void {
  if (content === undefined) {
    return;
  }
  state.camera = fitToContent(state.camera, content, OPEN_VIEW_PADDING_PX);
}
