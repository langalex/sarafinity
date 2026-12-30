/**
 * The save banner: the one place the app tells the user their drawing is not
 * being stored (ADR 0025).
 *
 * Autosave failures used to be invisible. A writer whose journal append started
 * failing kept drawing, and every stroke after the failure was lost — the only
 * trace was the debug panel behind a triple-tap, which no one looks at because
 * it is a diagnostic. This banner is the opposite: it appears the moment a save
 * fails, without a gesture, and stays until a save lands again.
 *
 * Design rules it follows:
 *
 * - **Plain DOM, not a framework.** The same reason the HUD and the history bar
 *   are plain DOM: this is static chrome whose only state is one text write, and
 *   it must not pull a framework into the composition root (AGENTS.md §7).
 * - **`role="alert"` with `aria-live="assertive"`.** Losing work is not polite
 *   information; a screen-reader user must hear it as it happens.
 * - **It never takes a pointer.** `pointer-events:none` and no buttons: the
 *   message is not an action, and a banner that swallowed a pen stroke would
 *   itself cause the bug it reports.
 * - **Top centre, under the notch.** The bottom is the tool tray, the top-right
 *   is the HUD and the debug panel, the top-left is "Erase all". The one free
 *   strip is the middle of the top edge.
 * - **It clears itself.** The app clears the status when a later save lands; the
 *   banner then hides, so a transient failure does not nag for the session.
 *
 * The copy comes from the app (`formatSaveError`), not from here: `ui` may not
 * import `persist` (AGENTS.md §7), and the sentences belong with the error codes.
 */

/** What the banner reads: the sentence to show, or `undefined` when healthy. */
export interface SaveErrorStatusView {
  /** The current message, or `undefined` while saves are landing. */
  current(): string | undefined;
  /**
   * Subscribes to changes.
   *
   * @param listener - Called with the new message, or `undefined` on recovery.
   * @returns A function that stops the subscription.
   */
  subscribe(listener: (message: string | undefined) => void): () => void;
}

export interface SaveErrorBannerOptions {
  /** Where to mount; the banner positions itself over the canvas. */
  readonly parent: HTMLElement;
  /** The save state to mirror. */
  readonly status: SaveErrorStatusView;
}

export interface SaveErrorBannerHandle {
  /** Removes the banner and its subscription. */
  dispose(): void;
}

/** The alert's accessible name, so the region is identifiable in a11y tools. */
export const SAVE_ERROR_BANNER_LABEL = 'Save error';

/**
 * The banner's box.
 *
 * A dark red panel with near-white text (contrast ≈ 12:1, well past AA): the
 * message is short, important, and read at arm's length on an iPad. Dashed
 * rather than solid border, because the content is a state, not a button.
 */
const BANNER_STYLE = [
  'position:fixed',
  'top:calc(8px + env(safe-area-inset-top, 0px))',
  'left:50%',
  'transform:translateX(-50%)',
  'box-sizing:border-box',
  'width:min(620px, calc(100vw - 24px))',
  'margin:0',
  'padding:10px 14px',
  'font:600 13px/1.4 -apple-system, BlinkMacSystemFont, ui-sans-serif, system-ui, sans-serif',
  'text-align:center',
  'color:#fff4f4',
  'background:rgba(122,16,24,0.94)',
  'border:1px dashed rgba(255,196,196,0.7)',
  'border-radius:10px',
  'box-shadow:0 2px 10px rgba(0,0,0,0.35)',
  'z-index:9',
  'display:none',
  // Never take the pen: reporting a lost stroke must not cause one.
  'pointer-events:none',
  '-webkit-user-select:none',
  'user-select:none',
].join(';');

/**
 * Renders the save state into a callback, starting from the current value.
 *
 * Split from the DOM so the behaviour is testable under `node`, where there is
 * no document (the repo runs its unit suite there by design). The DOM half below
 * is two assignments: the text and the display.
 *
 * @param status - The save state to mirror.
 * @param render - Called with the message, or `undefined` when healthy.
 * @returns A function that stops the subscription.
 */
export function watchSaveError(
  status: SaveErrorStatusView,
  render: (message: string | undefined) => void,
): () => void {
  // Paint first: a banner mounted while a save is already failing must not show
  // an empty box until the next failure arrives.
  render(status.current());
  return status.subscribe(render);
}

/**
 * Mounts the banner and keeps it in step with the save state.
 *
 * @param options - The mount point and the status to mirror.
 * @returns The handle; `dispose` removes the element and the subscription.
 */
export function mountSaveErrorBanner(options: SaveErrorBannerOptions): SaveErrorBannerHandle {
  const element = document.createElement('div');
  element.className = 'save-error-banner';
  element.setAttribute('role', 'alert');
  element.setAttribute('aria-live', 'assertive');
  element.setAttribute('aria-label', SAVE_ERROR_BANNER_LABEL);
  element.style.cssText = BANNER_STYLE;
  options.parent.append(element);

  const stop = watchSaveError(options.status, (message) => {
    element.textContent = message ?? '';
    element.style.display = message === undefined ? 'none' : 'block';
  });

  return {
    dispose(): void {
      stop();
      element.remove();
    },
  };
}
