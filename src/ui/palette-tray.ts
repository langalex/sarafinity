/**
 * The color tray (plan §7.6, M2-11).
 *
 * A pure projection of `tool-settings`: it renders the fixed palette as a row of
 * named swatches and writes the chosen hex back through `ToolSettingsStore`. It
 * never touches the scene, the camera, or the renderer, so picking a colour
 * invalidates no tile and costs nothing in the frame loop (plan §7.6 "Data model
 * and rendering").
 *
 * Why plain DOM rather than a Svelte component: the tray is static chrome, like
 * the perf HUD (`perf/hud.ts`), and keeping it out of any framework's reactivity
 * is what makes "frameworks may not live in the frame loop" true by construction
 * (AGENTS.md §7). The interaction is a click and an `aria-pressed` attribute, not
 * component state, so a component adds a build dependency and no behaviour.
 *
 * The product rules this file implements, all from plan §7.6:
 *
 * - **One tap selects.** No commit step, no dialog, and the tray never closes.
 * - **Selection is ring plus checkmark**, never colour alone (AGENTS.md §15).
 * - **48 pt targets** with 44 pt discs and 8 pt gutters, two rows of nine.
 * - **Real buttons** with `aria-pressed`, a name, and a visible focus ring;
 *   `1`–`9` select the first nine curated colours and `0` selects black.
 */

import {
  PALETTE,
  TRAY_BACKGROUND_HEX,
  paletteEntryForShortcut,
  type PaletteEntry,
  type ToolSettingsStore,
} from '../tool-settings/index.ts';
import { SWATCH_CSS, createSwatch, type SwatchHandle } from './swatch.ts';

export interface PaletteTrayOptions {
  /** Where to mount; the tray positions itself over the canvas. */
  readonly parent: HTMLElement;
  /** The settings the tray edits. Shared with the drawing session. */
  readonly settings: ToolSettingsStore;
}

export interface PaletteTrayHandle {
  /** Removes the tray and every listener it added. */
  dispose(): void;
}

/** Injected once; scoped by class names so it cannot restyle the app. */
const TRAY_CSS = `
.palette-tray {
  position: fixed;
  left: 50%;
  bottom: calc(16px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  display: grid;
  grid-template-columns: repeat(9, 48px);
  grid-auto-rows: 48px;
  gap: 8px;
  padding: 10px;
  background: ${TRAY_BACKGROUND_HEX};
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 18px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
  max-width: calc(100vw - 24px);
  overflow-x: auto;
  /* Pinch over the tray must not zoom the page (the failure this rule fixes);
     panning still works because the landscape rail scrolls vertically. */
  touch-action: pan-x pan-y;
  z-index: 20;
}
/* Plan §7.6: "Bottom dock in portrait, left rail in landscape on iPad — both
   within thumb reach." A wide viewport is the landscape case; 18 swatches then
   stack as 2 columns of 9 up the left edge instead of two rows across the foot,
   which is where a thumb reaches on a landscape-held tablet. */
@media (orientation: landscape) and (min-width: 700px) {
  .palette-tray {
    left: calc(12px + env(safe-area-inset-left, 0px));
    bottom: auto;
    top: 50%;
    transform: translateY(-50%);
    grid-template-columns: repeat(2, 48px);
    grid-auto-rows: 48px;
    max-width: none;
    max-height: calc(100vh - 24px);
    overflow-x: visible;
    overflow-y: auto;
  }
}
`;

/**
 * Mounts the tray.
 *
 * @param options - The mount point and the settings store to edit.
 * @returns A handle whose `dispose` removes the tray and its listeners.
 */
export function mountPaletteTray(options: PaletteTrayOptions): PaletteTrayHandle {
  const { parent, settings } = options;
  const style = document.createElement('style');
  style.textContent = `${SWATCH_CSS}\n${TRAY_CSS}`;

  const tray = document.createElement('div');
  tray.className = 'palette-tray';
  tray.setAttribute('role', 'toolbar');
  tray.setAttribute('aria-label', 'Colour palette');

  const orientation = trackOrientation(tray);

  const buttons = new Map<string, SwatchHandle>();
  for (const entry of PALETTE) {
    const swatch = createSwatch(
      { name: entry.name, hex: entry.hex, dataName: 'color-id', dataValue: entry.id },
      () => {
        choose(settings, entry);
      },
    );
    buttons.set(entry.id, swatch);
    tray.append(swatch.button);
  }

  parent.append(style, tray);
  const paint = (): void => {
    paintSelection(buttons, settings);
  };
  paint();
  const unsubscribe = settings.subscribe(paint);

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const entry = paletteEntryForShortcut(event.key);
    if (entry === undefined) {
      return;
    }
    event.preventDefault();
    choose(settings, entry);
  };
  document.addEventListener('keydown', onKeyDown);

  return {
    dispose(): void {
      unsubscribe();
      document.removeEventListener('keydown', onKeyDown);
      orientation.dispose();
      tray.remove();
      style.remove();
    },
  };
}

/**
 * Keeps the toolbar's announced orientation in step with its CSS layout.
 *
 * The tray is a two-row dock in portrait and a two-column rail in landscape
 * (plan §7.6). A toolbar declared horizontal while laid out as a column tells a
 * screen reader the wrong arrow-key model, so the attribute follows the same
 * media query the stylesheet uses.
 *
 * @param tray - The toolbar element.
 * @returns A handle whose `dispose` removes the media-query listener.
 */
function trackOrientation(tray: HTMLElement): { dispose(): void } {
  const landscape = window.matchMedia('(orientation: landscape) and (min-width: 700px)');
  const paint = (): void => {
    tray.setAttribute('aria-orientation', landscape.matches ? 'vertical' : 'horizontal');
  };
  paint();
  landscape.addEventListener('change', paint);
  return {
    dispose(): void {
      landscape.removeEventListener('change', paint);
    },
  };
}

/** Writes a palette colour onto the active tool. */
function choose(settings: ToolSettingsStore, entry: PaletteEntry): void {
  settings.setColor(settings.activeTool(), entry.hex);
}

/** Marks exactly the swatch matching the active tool's colour as selected. */
function paintSelection(
  buttons: ReadonlyMap<string, SwatchHandle>,
  settings: ToolSettingsStore,
): void {
  const activeHex = settings.forTool(settings.activeTool()).colorHex;
  for (const entry of PALETTE) {
    buttons.get(entry.id)?.setSelected(entry.hex === activeHex);
  }
}
