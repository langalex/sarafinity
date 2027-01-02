/**
 * The "Add to Home Screen" hint for iOS Safari (plan §11.5).
 *
 * iPadOS has no install prompt: a site becomes an app only through Safari's
 * Share menu. This banner replaces that missing prompt for a Safari visitor who
 * has not installed it, and stays out of the way everywhere else:
 *
 * - **iOS Safari only.** The Home Screen flow does not exist on desktop Safari,
 *   on Android, or in an in-app browser, so pointing at a Share button there
 *   would send the user looking for a control that is not there.
 * - **Never once installed.** A Home-Screen launch reports standalone mode, and
 *   a hint to install what the user already opened is noise. Both spellings are
 *   checked: iOS's non-standard `navigator.standalone` and the standard
 *   `(display-mode: standalone)` media query.
 * - **Dismissed for the session, not forever.** The hint is chrome, not product
 *   state, and AGENTS.md §14 keeps persistence to the document store and tool
 *   settings. A dismiss therefore lasts until the next launch; an installed app
 *   never sees it again because the standalone check wins.
 *
 * The detection is a pure function over browser facts so it can be tested in the
 * node suite; only {@link mountInstallHint} touches the DOM. UA sniffing is
 * unavoidable here — the feature is "is this Safari on iOS", and no capability
 * API answers it — but it is confined to one small predicate.
 */

/** The heading, also the note's accessible label. Exported so the copy is asserted. */
export const INSTALL_HINT_TITLE = 'Add Infina to your Home Screen';

/** The instruction. No offline promise: the service worker that would keep it is M5-11. */
export const INSTALL_HINT_BODY =
  'Tap the Share button, then choose Add to Home Screen to keep Infina with your other apps.';

/** The dismiss button's label. */
const INSTALL_HINT_DISMISS_LABEL = 'Got it';

/** The browser facts the decision depends on, injected so it is testable. */
export interface InstallHintEnvironment {
  /** `navigator.userAgent`. */
  readonly userAgent: string;
  /** `navigator.maxTouchPoints`; distinguishes iPadOS's desktop UA from a Mac. */
  readonly maxTouchPoints: number;
  /** iOS Safari's non-standard `navigator.standalone`. */
  readonly navigatorStandalone: boolean;
  /** `matchMedia('(display-mode: standalone)').matches`. */
  readonly displayModeStandalone: boolean;
}

export interface InstallHintOptions {
  /** Where to mount; the hint positions itself over the canvas. */
  readonly parent: HTMLElement;
}

export interface InstallHintHandle {
  /** Removes the hint and its listener. Safe to call twice. */
  dispose(): void;
}

const IOS_DEVICE_TOKEN = /iPad|iPhone|iPod/;
const IPAD_DESKTOP_TOKEN = /Macintosh/;
const SAFARI_TOKEN = /Safari\//;
const OTHER_IOS_BROWSER_TOKEN = /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//;
const STANDALONE_QUERY = '(display-mode: standalone)';

/**
 * A light panel with dark ink, deliberately the inverse of the app's dark chrome.
 * White matches the paper canvas, so the hint reads as a note on the page; the ink
 * matches the palette's Black so the copy is the same weight as drawn text.
 */
const PANEL_BACKGROUND_HEX = '#FFFFFF';
const PANEL_INK_HEX = '#1A1A1A';

/** Injected once; scoped by class name so it cannot restyle the app. */
const HINT_CSS = `
.install-hint {
  position: fixed;
  top: calc(76px + env(safe-area-inset-top, 0px));
  left: 50%;
  transform: translateX(-50%);
  z-index: 40;
  display: flex;
  align-items: flex-start;
  gap: 12px;
  width: min(420px, calc(100vw - 32px));
  box-sizing: border-box;
  padding: 16px 16px 16px 18px;
  border: 1px solid rgba(0, 0, 0, 0.14);
  border-radius: 16px;
  background: ${PANEL_BACKGROUND_HEX};
  color: ${PANEL_INK_HEX};
  font: 15px/1.4 system-ui, -apple-system, sans-serif;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.18);
  touch-action: pan-x pan-y;
}
.install-hint-text {
  min-width: 0;
}
.install-hint-title {
  margin: 0 0 4px;
  font-weight: 600;
}
.install-hint-body {
  margin: 0;
  opacity: 0.82;
}
.install-hint-dismiss {
  flex: 0 0 auto;
  min-width: 48px;
  min-height: 48px;
  padding: 0 14px;
  border: 1px solid rgba(0, 0, 0, 0.24);
  border-radius: 12px;
  background: transparent;
  color: inherit;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  touch-action: pan-x pan-y;
}
.install-hint-dismiss:focus-visible {
  outline: 2px solid ${PANEL_INK_HEX};
  outline-offset: 2px;
}
`;

/**
 * Reads the current browser facts.
 *
 * `navigator.standalone` is not in the DOM types because it is a WebKit
 * extension, so it is read with an `in` guard rather than a cast.
 */
export function readInstallHintEnvironment(): InstallHintEnvironment {
  return {
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    navigatorStandalone: 'standalone' in navigator && navigator.standalone === true,
    displayModeStandalone:
      typeof window.matchMedia === 'function' && window.matchMedia(STANDALONE_QUERY).matches,
  };
}

/**
 * True for Safari on an iPhone or iPad, including iPadOS's desktop user agent.
 *
 * Chromium and Firefox on iOS embed WebKit but cannot add a site to the Home
 * Screen, so their tokens exclude them; in-app browsers omit the `Safari` token
 * entirely. An iPad in desktop mode looks like a Macintosh and is distinguished
 * only by touch support, which a Mac does not report.
 *
 * @param environment - The browser facts to classify.
 * @returns Whether the install hint's instructions apply.
 */
function isIosSafari(environment: InstallHintEnvironment): boolean {
  const { userAgent, maxTouchPoints } = environment;
  const isIosDevice =
    IOS_DEVICE_TOKEN.test(userAgent) || (IPAD_DESKTOP_TOKEN.test(userAgent) && maxTouchPoints > 1);
  return isIosDevice && SAFARI_TOKEN.test(userAgent) && !OTHER_IOS_BROWSER_TOKEN.test(userAgent);
}

/**
 * Decides whether the hint belongs on screen.
 *
 * @param environment - The browser facts to classify.
 * @returns True only for iOS Safari that was not launched from the Home Screen.
 */
export function shouldShowInstallHint(environment: InstallHintEnvironment): boolean {
  return (
    isIosSafari(environment) &&
    !environment.navigatorStandalone &&
    !environment.displayModeStandalone
  );
}

/**
 * Mounts the dismissible hint.
 *
 * A `role="note"` rather than a dialog: it announces itself to a screen reader
 * when reached, but never traps focus or blocks the canvas. The dismiss control
 * is a real named button with a 48 pt target (AGENTS.md §15).
 *
 * @param options - The element to mount into.
 * @returns A handle whose `dispose` removes the hint.
 */
export function mountInstallHint(options: InstallHintOptions): InstallHintHandle {
  const style = document.createElement('style');
  style.textContent = HINT_CSS;

  const hint = document.createElement('aside');
  hint.className = 'install-hint';
  hint.setAttribute('role', 'note');
  hint.setAttribute('aria-label', INSTALL_HINT_TITLE);

  const text = document.createElement('div');
  text.className = 'install-hint-text';
  const title = document.createElement('p');
  title.className = 'install-hint-title';
  title.textContent = INSTALL_HINT_TITLE;
  const body = document.createElement('p');
  body.className = 'install-hint-body';
  body.textContent = INSTALL_HINT_BODY;
  text.append(title, body);

  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'install-hint-dismiss';
  dismiss.textContent = INSTALL_HINT_DISMISS_LABEL;
  dismiss.addEventListener('click', remove);
  hint.append(text, dismiss);
  options.parent.append(style, hint);

  let disposed = false;

  /** Idempotent teardown shared by the button and the app's cleanup. */
  function remove(): void {
    if (disposed) {
      return;
    }
    disposed = true;
    dismiss.removeEventListener('click', remove);
    hint.remove();
    style.remove();
  }

  return { dispose: remove };
}
