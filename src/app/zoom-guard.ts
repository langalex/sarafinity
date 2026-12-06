/**
 * Keeps the browser from zooming the page (plan §8.1, §8.3).
 *
 * The canvas container already declares `touch-action: none`, but the app's
 * chrome sits outside it. A pinch that starts on the palette tray is the
 * browser's gesture, not the app's, and it zooms the whole page — leaving the
 * fixed-position tray cropped and the canvas misaligned. The CSS baseline in
 * `index.html` and the UI stylesheets disallow pinch-zoom; this module is the
 * behavioural backstop for browsers that only honour `preventDefault`:
 *
 * - **Two-finger touch moves** are cancelled. A single finger is untouched, so
 *   a landscape tray and the gallery still scroll.
 * - **Safari's `gesture*` events** are cancelled. iOS and macOS Safari fire
 *   these for a pinch even when `touch-action` is not respected.
 * - **ctrl/⌘ + wheel** is claimed, which is how Chromium reports a trackpad
 *   pinch and how a mouse requests page zoom.
 * - **ctrl/⌘ + `+` / `-` / `0`** is claimed. The app's own unmodified zoom
 *   shortcuts keep working; only the browser's page-zoom combinations stop.
 *
 * This is app-wide rather than canvas-scoped on purpose: browser zoom changes
 * the coordinate space the camera and the touch targets assume, so it cannot be
 * allowed to start anywhere in the document.
 */

/**
 * Keys a browser uses for page zoom. `=` shares a key with `+` on many layouts;
 * `_` is the shifted `-` on a US layout. The app's zoom shortcuts are the
 * unmodified forms, so listing them here cannot break the canvas.
 */
const BROWSER_ZOOM_KEYS: ReadonlySet<string> = new Set(['+', '=', '-', '_', '0']);

/**
 * Gesture events Safari fires while a pinch is in progress.
 *
 * Not part of `DocumentEventMap`, hence the string-literal table and the
 * `EventListener` signature on the handler below.
 */
const SAFARI_GESTURE_EVENTS = ['gesturestart', 'gesturechange', 'gestureend'] as const;

/**
 * Installs the guard.
 *
 * @param target - The document (default) or an element to guard.
 * @returns A disposer that removes every listener the guard added.
 */
export function preventBrowserZoom(target: Document = document): () => void {
  const stopGesture = (event: Event): void => {
    event.preventDefault();
  };
  const onTouchMove = (event: TouchEvent): void => {
    if (event.touches.length > 1) {
      event.preventDefault();
    }
  };
  const onWheel = (event: WheelEvent): void => {
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
    }
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if ((event.ctrlKey || event.metaKey) && !event.altKey && BROWSER_ZOOM_KEYS.has(event.key)) {
      event.preventDefault();
    }
  };

  // `passive: false` is required: Chrome treats wheel and touch listeners on
  // the document as passive by default, and a passive listener cannot cancel.
  target.addEventListener('touchmove', onTouchMove, { passive: false });
  target.addEventListener('wheel', onWheel, { passive: false });
  target.addEventListener('keydown', onKeyDown);
  for (const type of SAFARI_GESTURE_EVENTS) {
    target.addEventListener(type, stopGesture, { passive: false });
  }

  return (): void => {
    target.removeEventListener('touchmove', onTouchMove);
    target.removeEventListener('wheel', onWheel);
    target.removeEventListener('keydown', onKeyDown);
    for (const type of SAFARI_GESTURE_EVENTS) {
      target.removeEventListener(type, stopGesture);
    }
  };
}
