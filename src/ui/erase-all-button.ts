/**
 * The "Erase all" button: clears the whole drawing, undoably.
 *
 * A sibling of the history bar, and built the same way for the same reasons
 * (AGENTS.md §15, §7): a real named `<button>`, a 48 pt target, a visible focus
 * ring, disabled rather than hidden when there is nothing to erase, and plain
 * DOM so no framework is involved in scene-adjacent chrome.
 *
 * Where it sits and what it does:
 *
 * - **Hidden until a triple-tap reveals it**, together with the perf HUD. A
 *   destructive control next to the undo arrow is one stray tap away from a
 *   wiped drawing; behind a deliberate gesture it is available to the adult who
 *   wants it and out of a child's way. The two diagnostic surfaces share one
 *   visibility (`app/debug-chrome.ts`) so they cannot drift apart.
 * - **Docked top-left** (top-right of the chip in landscape), clear of the
 *   palette, the chip, the settings bar, and the history bar. It shares the
 *   panel colour so the chrome still reads as one system.
 * - **One tap clears everything as one undoable action.** It never re-enters
 *   the pen or eraser settings, and it never asks for confirmation: plan §6.5
 *   makes the clear one undo entry, and a modal on a child's drawing app is the
 *   interaction §7.6 exists to avoid.
 * - **It mirrors one predicate** (`canEraseAll`) and one command (`eraseAll`),
 *   both supplied by the app. The button owns no scene state and cannot
 *   invalidate a tile itself; the session's erase path is what flushes the cache.
 *
 * The state is not polled. The session's history subscription fires after every
 * commit, erase, undo, redo, and clear, which is exactly when "is there artwork?"
 * can change — so the button writes its DOM when state moves and never on an
 * idle frame (AGENTS.md §10).
 */

import { PALETTE_SWATCH_RING_HEX, TRAY_BACKGROUND_HEX } from '../tool-settings/index.ts';

/** What the button reads and commands; the app supplies it from the session. */
export interface EraseAllControls {
  /** True when the drawing has at least one object. */
  canEraseAll(): boolean;
  /** Removes every object as one undoable action. */
  eraseAll(): void;
  /**
   * Subscribes to changes that can affect `canEraseAll`.
   *
   * @param listener - Called after every edit, undo, redo, and clear.
   * @returns An unsubscribe function.
   */
  subscribe(listener: () => void): () => void;
}

export interface EraseAllButtonOptions {
  /** Where to mount; the button positions itself over the canvas. */
  readonly parent: HTMLElement;
  /** The command and its availability predicate. */
  readonly controls: EraseAllControls;
}

export interface EraseAllButtonHandle {
  /** Shows or hides the button; it is revealed with the HUD by a triple-tap. */
  setVisible(visible: boolean): void;
  /** Removes the button and every listener it added. */
  dispose(): void;
}

/** The accessible name; also the tooltip. */
export const ERASE_ALL_LABEL = 'Erase all';

/** Panel colour shared with the history bar and the tray (ADR 0005 contrast). */
const BUTTON_BACKGROUND_HEX = TRAY_BACKGROUND_HEX;
const GLYPH_HEX = PALETTE_SWATCH_RING_HEX;

/**
 * Injected once; scoped by class name so it cannot restyle the app.
 *
 * The button is **hidden until the triple-tap reveals it** (`app/debug-chrome.ts`)
 * and docks top-left in portrait, where nothing else lives. It cannot sit
 * bottom-right: the history bar and the palette tray are there. In landscape the
 * chip takes the top-left corner, so the button sits immediately to its right —
 * beside the thing it is diagnostic of, and clear of both the palette rail
 * (which starts at the viewport's vertical midpoint) and the HUD (top-right).
 */
const BUTTON_CSS = `
.erase-all-button {
  position: fixed;
  left: calc(16px + env(safe-area-inset-left, 0px));
  top: calc(16px + env(safe-area-inset-top, 0px));
  width: 48px;
  height: 48px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 14px;
  background: ${BUTTON_BACKGROUND_HEX};
  color: ${GLYPH_HEX};
  font: 20px/1 system-ui, -apple-system, sans-serif;
  /* Hidden by default; the shared debug-chrome visibility sets grid on reveal.
     Declared once: two display rules here would make the visible state depend on
     source order rather than on setVisible. */
  display: none;
  place-items: center;
  cursor: pointer;
  touch-action: manipulation;
  z-index: 20;
}
.erase-all-button:focus-visible {
  outline: 3px solid #ffffff;
  outline-offset: 2px;
}
.erase-all-button:disabled {
  opacity: 0.4;
  cursor: default;
}
/* The chip is a 56 px circle at the left edge; sit clear of it. */
@media (orientation: landscape) and (min-width: 700px) {
  .erase-all-button {
    left: calc(84px + env(safe-area-inset-left, 0px));
    top: calc(20px + env(safe-area-inset-top, 0px));
  }
}
`;

/**
 * Mounts the button.
 *
 * @param options - The mount point and the command controls.
 * @returns A handle whose `dispose` removes the button and its listeners.
 */
export function mountEraseAllButton(options: EraseAllButtonOptions): EraseAllButtonHandle {
  const { parent, controls } = options;
  const style = document.createElement('style');
  style.textContent = BUTTON_CSS;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'erase-all-button';
  button.setAttribute('aria-label', ERASE_ALL_LABEL);
  button.title = ERASE_ALL_LABEL;

  // The glyph is decoration; the accessible name is `aria-label` alone, so a
  // screen reader does not read "wastebasket Erase all".
  const glyph = document.createElement('span');
  glyph.setAttribute('aria-hidden', 'true');
  glyph.textContent = '⌫';
  button.append(glyph);

  button.addEventListener('click', () => {
    controls.eraseAll();
  });
  parent.append(style, button);

  const paint = (): void => {
    button.disabled = !controls.canEraseAll();
  };
  paint();
  const unsubscribe = controls.subscribe(paint);

  return {
    setVisible(visible: boolean): void {
      button.style.display = visible ? 'grid' : 'none';
    },
    dispose(): void {
      unsubscribe();
      button.remove();
      style.remove();
    },
  };
}
