/**
 * The current-colour chip (plan §7.6 "Layout and touch targets"; M2-11, M2-12).
 *
 * Plan §7.6 asks for two things from one control: "The current color is always
 * visible as a large chip showing the actual ink color, doubling as the 'more
 * shades' button." This file is that control. It is not a swatch — it is a
 * button that shows the active tool's colour and opens the shade sheet.
 *
 * The rules it implements:
 *
 * - **Always visible and always the real colour.** The fill is the resolved
 *   active hex, updated on every settings change, including a keyboard palette
 *   shortcut. It is the one place the user can read the current ink without
 *   inferring it from a selected swatch.
 * - **A name that says what it is and what it will do**: the `aria-label` is
 *   "Current colour" and the tooltip names the colour ("Ocean"). A screen-reader
 *   user gets both the action and the value.
 * - **48 pt target** and a visible focus ring (AGENTS.md §15), with a border so a
 *   white chip on the dark tray is not an empty slot (Appendix C).
 *
 * The chip holds no state. It reads the store when painting and calls a caller
 * supplied `onActivate` when pressed; opening the sheet is the app's decision,
 * not the chip's.
 */

import { PALETTE_SWATCH_RING_HEX, TRAY_BACKGROUND_HEX } from '../tool-settings/index.ts';

/** The chip's stable accessible name. */
export const CURRENT_COLOUR_CHIP_LABEL = 'Current colour';

export interface CurrentColourChipOptions {
  /** Where to mount; the chip sits beside the tray. */
  readonly parent: HTMLElement;
  /** Press handler; the app opens the shade sheet here. */
  readonly onActivate: () => void;
}

export interface CurrentColourChipHandle {
  /** The button, so a caller can return focus to it. */
  readonly button: HTMLButtonElement;
  /** Paints the chip with a resolved colour and an optional human name. */
  paint(hex: string, name: string | undefined): void;
  /** Removes the chip and its listeners. */
  dispose(): void;
}

/** Injected once; scoped by class name so it cannot restyle the app. */
const CHIP_CSS = `
.current-colour-chip {
  position: fixed;
  left: 50%;
  bottom: calc(136px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  width: 56px;
  height: 56px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: ${TRAY_BACKGROUND_HEX};
  display: grid;
  place-items: center;
  cursor: pointer;
  touch-action: manipulation;
  z-index: 21;
}
.current-colour-chip:focus-visible {
  outline: 3px solid ${PALETTE_SWATCH_RING_HEX};
  outline-offset: 3px;
}
.current-colour-chip-disc {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  box-shadow: 0 0 0 2px ${PALETTE_SWATCH_RING_HEX};
}
/* Landscape: the palette is a left rail (plan §7.6), so the chip follows it up
   the left edge rather than floating at the bottom centre over the canvas. */
@media (orientation: landscape) and (min-width: 700px) {
  .current-colour-chip {
    left: calc(16px + env(safe-area-inset-left, 0px));
    top: calc(16px + env(safe-area-inset-top, 0px));
    bottom: auto;
    transform: none;
  }
}
`;

/**
 * Mounts the chip.
 *
 * @param options - Mount point and the press handler.
 * @returns A handle that paints the chip and disposes it.
 */
export function mountCurrentColourChip(options: CurrentColourChipOptions): CurrentColourChipHandle {
  const { parent, onActivate } = options;
  const style = document.createElement('style');
  style.textContent = CHIP_CSS;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'current-colour-chip';
  button.setAttribute('aria-label', CURRENT_COLOUR_CHIP_LABEL);
  button.title = CURRENT_COLOUR_CHIP_LABEL;

  const disc = document.createElement('span');
  disc.className = 'current-colour-chip-disc';
  button.append(disc);
  button.addEventListener('click', onActivate);

  parent.append(style, button);

  return {
    button,
    paint(hex: string, name: string | undefined): void {
      disc.style.background = hex;
      // The label carries both the action and the value: "Current colour:
      // Ocean". A screen reader user should not have to open the sheet to
      // learn what colour the pen is.
      const label =
        name === undefined ? CURRENT_COLOUR_CHIP_LABEL : `${CURRENT_COLOUR_CHIP_LABEL}: ${name}`;
      button.setAttribute('aria-label', label);
      button.title = label;
      button.dataset['colorHex'] = hex;
    },
    dispose(): void {
      button.remove();
      style.remove();
    },
  };
}
