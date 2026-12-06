/**
 * The undo/redo buttons (M2-1 history, AGENTS.md §15; plan M5-8 lists the
 * optional history UI, but undo and redo are core editing actions from M2 and
 * already reachable from the keyboard — this is their pointer path).
 *
 * A pure projection of the undo stack's state, like the colour tray is of
 * `tool-settings`: it reads `canUndo`/`canRedo` through callbacks and writes
 * nothing back except the two commands. It never touches the scene, so a tap
 * here cannot invalidate a tile; the session's `undoOne` is what dirties the
 * tiles the reversed object occupied, exactly as ctrl+z does.
 *
 * Why plain DOM rather than a Svelte component: the same reason as the tray and
 * the perf HUD. The bar is static chrome whose only state is two attribute
 * writes, and keeping it out of any framework is what makes "frameworks may not
 * live in the frame loop" true by construction (AGENTS.md §7).
 *
 * The product rules it implements:
 *
 * - **Real buttons** with names, `type="button"`, and a visible focus ring
 *   (AGENTS.md §15).
 * - **Disabled, not hidden, when unavailable.** A button that disappears moves
 *   the target under the user's finger; a disabled one keeps the layout stable
 *   and tells a screen reader the action exists but is currently impossible.
 * - **48 pt targets** (AGENTS.md §15).
 * - **Docked bottom-right**, clear of the palette tray's centred rows so a tap
 *   on either cannot land on the other.
 *
 * The history is not polled: `subscribe` is called by the session after every
 * push, undo, redo, and reset, so the buttons update when state moves and never
 * on an idle frame (AGENTS.md §10).
 */

import { PALETTE_SWATCH_RING_HEX, TRAY_BACKGROUND_HEX } from '../tool-settings/index.ts';

/** What the bar reads and commands; the app supplies it from the session. */
export interface HistoryControls {
  /** True when an edit can be reversed. */
  canUndo(): boolean;
  /** True when an undone edit can be re-applied. */
  canRedo(): boolean;
  /** Reverses the most recent edit. */
  undo(): void;
  /** Re-applies the most recently undone edit. */
  redo(): void;
  /**
   * Subscribes to history-state changes.
   *
   * @param listener - Called after every state-changing history operation.
   * @returns An unsubscribe function.
   */
  subscribe(listener: () => void): () => void;
}

export interface HistoryBarOptions {
  /** Where to mount; the bar positions itself over the canvas. */
  readonly parent: HTMLElement;
  /** The history the buttons mirror and drive. */
  readonly history: HistoryControls;
}

export interface HistoryBarHandle {
  /** Removes the bar and every listener it added. */
  dispose(): void;
}

/**
 * The bar's panel colour, matching the tray so the chrome reads as one system.
 *
 * Reused from `tool-settings` rather than declared here: two independently
 * chosen darks would drift, and the tray's value is contrast-tested against the
 * palette ring (ADR 0005). The glyph uses the ring white, which measures 18.35:1
 * against this panel.
 */
const BAR_BACKGROUND_HEX = TRAY_BACKGROUND_HEX;
const GLYPH_HEX = PALETTE_SWATCH_RING_HEX;

/** Injected once; scoped by class name so it cannot restyle the app. */
const BAR_CSS = `
.history-bar {
  position: fixed;
  right: calc(16px + env(safe-area-inset-right, 0px));
  bottom: calc(16px + env(safe-area-inset-bottom, 0px));
  display: flex;
  gap: 8px;
  touch-action: pan-x pan-y;
  z-index: 20;
}
.history-button {
  width: 48px;
  height: 48px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 14px;
  background: ${BAR_BACKGROUND_HEX};
  color: ${GLYPH_HEX};
  font: 22px/1 system-ui, -apple-system, sans-serif;
  display: grid;
  place-items: center;
  cursor: pointer;
  touch-action: pan-x pan-y;
}
.history-button:focus-visible {
  outline: 3px solid #ffffff;
  outline-offset: 2px;
}
.history-button:disabled {
  opacity: 0.4;
  cursor: default;
}
`;

/**
 * Mounts the bar.
 *
 * @param options - The mount point and the history to mirror.
 * @returns A handle whose `dispose` removes the bar and its listeners.
 */
export function mountHistoryBar(options: HistoryBarOptions): HistoryBarHandle {
  const { parent, history } = options;
  const style = document.createElement('style');
  style.textContent = BAR_CSS;

  const bar = document.createElement('div');
  bar.className = 'history-bar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'History');

  const undo = createButton('Undo', '↶', () => history.undo());
  const redo = createButton('Redo', '↷', () => history.redo());
  bar.append(undo, redo);

  parent.append(style, bar);
  const paint = (): void => {
    undo.disabled = !history.canUndo();
    redo.disabled = !history.canRedo();
  };
  paint();
  const unsubscribe = history.subscribe(paint);

  return {
    dispose(): void {
      unsubscribe();
      bar.remove();
      style.remove();
    },
  };
}

/**
 * Builds one 48 pt history button.
 *
 * The visible glyph is `aria-hidden` so the accessible name comes from
 * `aria-label` alone: a screen reader that reads the arrow *and* the label says
 * "leftwards arrow with hook Undo", which is noise. The label is the name.
 */
function createButton(label: string, glyph: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'history-button';
  button.setAttribute('aria-label', label);
  button.title = label;

  const symbol = document.createElement('span');
  symbol.setAttribute('aria-hidden', 'true');
  symbol.textContent = glyph;
  button.append(symbol);

  button.addEventListener('click', onClick);
  return button;
}
