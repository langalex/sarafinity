/**
 * The DOM shell: two stacked canvases inside a sized container (plan §4).
 *
 * Scene canvas underneath (tiles), overlay canvas on top (in-progress stroke,
 * cursor, transient UI). The split matters later: clearing and redrawing the
 * overlay must never force tile work.
 *
 * `touch-action: none` is required so Safari does not steal a drag for scrolling
 * or pinch-zooming the page (plan §8.3). The container is a real element so its
 * size can be measured on resize, outside the frame loop.
 */

import { CANVAS_BACKGROUND } from '../render/index.ts';

export interface AppShell {
  readonly root: HTMLElement;
  readonly container: HTMLElement;
  readonly sceneCanvas: HTMLCanvasElement;
  readonly overlayCanvas: HTMLCanvasElement;
  /** CSS-pixel size of the container, measured on demand outside the loop. */
  measure(): { readonly widthPx: number; readonly heightPx: number; readonly dpr: number };
}

/**
 * Builds the shell inside `root`.
 *
 * @param root - Mount point; its contents are replaced.
 * @returns Handles to the elements the app drives.
 * @throws Error when a canvas 2D context is unavailable.
 */
export function mountShell(root: HTMLElement): AppShell {
  root.replaceChildren();
  const container = document.createElement('div');
  container.style.cssText = [
    'position:fixed',
    'inset:0',
    'overflow:hidden',
    `background:${CANVAS_BACKGROUND}`,
    // Safari gestures: no page scroll, no double-tap zoom over the canvas.
    'touch-action:none',
    'overscroll-behavior:none',
    '-webkit-user-select:none',
    'user-select:none',
  ].join(';');

  const baseCanvasStyle = [
    'position:absolute',
    'inset:0',
    'display:block',
    'touch-action:none',
  ].join(';');

  const sceneCanvas = document.createElement('canvas');
  sceneCanvas.style.cssText = baseCanvasStyle;
  sceneCanvas.dataset['layer'] = 'scene';
  const overlayCanvas = document.createElement('canvas');
  overlayCanvas.style.cssText = baseCanvasStyle;
  overlayCanvas.dataset['layer'] = 'overlay';

  container.append(sceneCanvas, overlayCanvas);
  root.append(container);

  if (sceneCanvas.getContext('2d') === null) {
    throw new Error('shell: canvas 2d context unavailable');
  }

  return {
    root,
    container,
    sceneCanvas,
    overlayCanvas,
    measure() {
      const rect = container.getBoundingClientRect();
      return {
        widthPx: Math.max(1, rect.width),
        heightPx: Math.max(1, rect.height),
        dpr: window.devicePixelRatio || 1,
      };
    },
  };
}
