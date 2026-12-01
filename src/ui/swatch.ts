/**
 * The shared swatch control (plan §7.6, M2-11…M2-14).
 *
 * Every colour control in the app is the same 48 pt circle: the tray's palette
 * row, the shade sheet's tints and shades, the recents row, and the
 * current-colour chip. They differ only in *what* they are drawn from and what
 * an activation does. Duplicating the ring, the checkmark, the focus ring, and
 * the ink-vs-paper check colour in four files would make ADR 0005's contrast
 * rule something four files could each drift from; one builder keeps it in one
 * place.
 *
 * The selection state is **ring plus checkmark** (AGENTS.md §15, plan §7.6):
 * `aria-pressed` drives both, so a screen reader hears "Ocean, selected" and a
 * sighted user sees a ring and a tick. Nothing about selection is colour-only.
 */

import { PALETTE_SWATCH_RING_HEX } from '../tool-settings/index.ts';

/** A swatch's data, independent of which colour list it belongs to. */
export interface SwatchSpec {
  /** Human name; the `aria-label` and the tooltip. */
  readonly name: string;
  /** Resolved sRGB, `#rrggbb`. */
  readonly hex: string;
  /** Optional data attribute key/value a test or a caller keys off. */
  readonly dataName?: string;
  readonly dataValue?: string;
}

export interface SwatchHandle {
  readonly button: HTMLButtonElement;
  /** Sets the selected state; drives the ring, the check, and `aria-pressed`. */
  setSelected(selected: boolean): void;
}

/** The CSS every swatch surface shares. Scoped by the `swatch` class name. */
export const SWATCH_CSS = `
.swatch {
  width: 48px;
  height: 48px;
  padding: 0;
  border: 0;
  border-radius: 999px;
  background: transparent;
  display: grid;
  place-items: center;
  cursor: pointer;
  touch-action: manipulation;
}
.swatch:focus-visible {
  outline: 3px solid ${PALETTE_SWATCH_RING_HEX};
  outline-offset: 2px;
}
.swatch-disc {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  box-shadow: 0 0 0 2px ${PALETTE_SWATCH_RING_HEX};
}
.swatch[aria-pressed='true'] .swatch-disc {
  box-shadow:
    0 0 0 3px ${PALETTE_SWATCH_RING_HEX},
    0 0 0 6px rgba(255, 255, 255, 0.55);
}
.swatch-check {
  display: none;
  font: 700 22px/1 system-ui, -apple-system, sans-serif;
}
.swatch[aria-pressed='true'] .swatch-check {
  display: block;
}
`;

/**
 * Builds one swatch button.
 *
 * @param spec - The name, colour, and optional data attributes.
 * @param onChoose - Called on click; the caller decides what choosing means.
 * @returns The button and a setter for its selected state.
 */
export function createSwatch(spec: SwatchSpec, onChoose: () => void): SwatchHandle {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'swatch';
  button.setAttribute('aria-label', spec.name);
  button.setAttribute('aria-pressed', 'false');
  button.title = spec.name;
  if (spec.dataName !== undefined && spec.dataValue !== undefined) {
    button.setAttribute(`data-${spec.dataName}`, spec.dataValue);
  }

  const disc = document.createElement('span');
  disc.className = 'swatch-disc';
  disc.style.background = spec.hex;

  const check = document.createElement('span');
  check.className = 'swatch-check';
  check.textContent = '✓';
  check.style.color = checkColorFor(spec.hex);
  disc.append(check);

  button.append(disc);
  button.addEventListener('click', onChoose);

  return {
    button,
    setSelected(selected: boolean): void {
      button.setAttribute('aria-pressed', selected ? 'true' : 'false');
    },
  };
}

/**
 * The check colour for a swatch fill.
 *
 * The check must itself be legible on the fill, which is why it is chosen from
 * the fill's luminance rather than fixed: a white tick on Sun would disappear.
 *
 * @param hex - The swatch fill, `#rrggbb`.
 * @returns Ink or paper, whichever contrasts.
 */
export function checkColorFor(hex: string): string {
  return relativeLuminance(hex) > 0.55 ? '#14141a' : '#ffffff';
}

/** Perceived brightness of an `#rrggbb` colour, enough to choose ink or paper. */
export function relativeLuminance(hex: string): number {
  const red = Number.parseInt(hex.slice(1, 3), 16) / 255;
  const green = Number.parseInt(hex.slice(3, 5), 16) / 255;
  const blue = Number.parseInt(hex.slice(5, 7), 16) / 255;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}
