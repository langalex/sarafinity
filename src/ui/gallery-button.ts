/**
 * The "Images" button in the drawing chrome (ADR 0018).
 *
 * A 48 pt target in the top-right corner, clear of the palette (bottom centre in
 * portrait, left rail in landscape), the tool settings (bottom-left), the
 * history bar (bottom-right), and the colour chip. It is always visible: unlike
 * "Erase all", opening the gallery is navigation, not a destructive diagnostic.
 *
 * The glyph is drawn with four spans rather than a Unicode symbol or an inline
 * SVG string, so nothing is injected as HTML and the button inherits the same
 * dark tray palette as its neighbours.
 */

import { PALETTE_SWATCH_RING_HEX, TRAY_BACKGROUND_HEX } from '../tool-settings/index.ts';

/** The accessible name and tooltip. */
export const GALLERY_BUTTON_LABEL = 'Images';

export interface GalleryButtonOptions {
  readonly parent: HTMLElement;
  readonly onActivate: () => void;
}

export interface GalleryButtonHandle {
  dispose(): void;
}

const BUTTON_CSS = `
.gallery-button {
  position: fixed;
  right: calc(16px + env(safe-area-inset-right, 0px));
  top: calc(16px + env(safe-area-inset-top, 0px));
  width: 48px;
  height: 48px;
  padding: 0;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 14px;
  background: ${TRAY_BACKGROUND_HEX};
  display: grid;
  grid-template-columns: repeat(2, 9px);
  grid-template-rows: repeat(2, 9px);
  gap: 4px;
  place-content: center;
  cursor: pointer;
  touch-action: manipulation;
  z-index: 20;
}
.gallery-button:focus-visible {
  outline: 3px solid ${PALETTE_SWATCH_RING_HEX};
  outline-offset: 3px;
}
.gallery-button-cell {
  display: block;
  width: 9px;
  height: 9px;
  border-radius: 2px;
  border: 1.5px solid ${PALETTE_SWATCH_RING_HEX};
}
`;

/** Mounts the button. */
export function mountGalleryButton(options: GalleryButtonOptions): GalleryButtonHandle {
  const style = document.createElement('style');
  style.textContent = BUTTON_CSS;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'gallery-button';
  button.setAttribute('aria-label', GALLERY_BUTTON_LABEL);
  button.title = GALLERY_BUTTON_LABEL;
  for (let index = 0; index < 4; index += 1) {
    const cell = document.createElement('span');
    cell.className = 'gallery-button-cell';
    button.append(cell);
  }
  const onActivate = (): void => {
    options.onActivate();
  };
  button.addEventListener('click', onActivate);
  options.parent.append(style, button);

  return {
    dispose(): void {
      button.removeEventListener('click', onActivate);
      style.remove();
      button.remove();
    },
  };
}
