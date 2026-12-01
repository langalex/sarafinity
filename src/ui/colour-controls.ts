/**
 * The colour controls as one unit: chip, tray, and shade sheet (plan §7.6, M2-12).
 *
 * The app mounts one thing rather than three, because the three are coupled and
 * the coupling is the product rule: the chip shows the active tool's colour and
 * opens the sheet; the tray selects a palette colour; the sheet offers shades of
 * whatever the tray or sheet last chose. Splitting the wiring across the app
 * would make "which colour does the sheet open on?" a question with two answers.
 *
 * The chip repaints from a single subscription, so a palette tap, a sheet tap, a
 * keyboard shortcut, and a tool switch all reach it through one path. Nothing
 * here touches the scene: a colour change invalidates no tile and commits no
 * object (plan §7.6 "Data model and rendering").
 */

import { PALETTE, type ToolSettingsStore } from '../tool-settings/index.ts';
import { mountCurrentColourChip, type CurrentColourChipHandle } from './current-colour-chip.ts';
import { mountPaletteTray, type PaletteTrayHandle } from './palette-tray.ts';
import { mountShadeSheet, type ShadeSheetHandle } from './shade-sheet.ts';

export interface ColourControlsOptions {
  /** Where to mount the three pieces; they position themselves over the canvas. */
  readonly parent: HTMLElement;
  /** The settings all three edit. */
  readonly settings: ToolSettingsStore;
}

export interface ColourControlsHandle {
  /** Removes the chip, the tray, and the sheet and their listeners. */
  dispose(): void;
}

/**
 * Mounts the chip, tray, and shade sheet together.
 *
 * Construction order is chip → sheet → tray: the chip must exist before the
 * sheet's focus-return getter can resolve it, and the tray is independent. The
 * chip's handler reaches the sheet through the mutable binding below, so the two
 * can refer to each other without a placeholder element.
 *
 * @param options - Mount point and the shared settings store.
 * @returns A handle whose `dispose` removes every piece.
 */
export function mountColourControls(options: ColourControlsOptions): ColourControlsHandle {
  const { parent, settings } = options;

  let sheet: ShadeSheetHandle | undefined;
  const chip: CurrentColourChipHandle = mountCurrentColourChip({
    parent,
    onActivate: () => {
      sheet?.open();
    },
  });
  sheet = mountShadeSheet({
    parent,
    settings,
    returnFocusTo: () => chip.button,
  });
  const tray: PaletteTrayHandle = mountPaletteTray({ parent, settings });

  const paint = (): void => {
    const values = settings.forTool(settings.activeTool());
    chip.paint(values.colorHex, nameFor(values.colorHex));
  };
  paint();
  const unsubscribe = settings.subscribe(paint);

  return {
    dispose(): void {
      unsubscribe();
      tray.dispose();
      chip.dispose();
      sheet?.dispose();
    },
  };
}

/**
 * Reports the palette name of a colour, when it is a palette colour.
 *
 * @param hex - The active colour.
 * @returns The Appendix C name, or `undefined` for a shade-derived colour.
 */
function nameFor(hex: string): string | undefined {
  return PALETTE.find((entry) => entry.hex.toUpperCase() === hex.toUpperCase())?.name;
}
