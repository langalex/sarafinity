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
  PALETTE_SWATCH_RING_HEX,
  TRAY_BACKGROUND_HEX,
  paletteEntryForShortcut,
  type PaletteEntry,
  type ToolSettingsStore,
} from '../tool-settings/index.ts';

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

/** Injected once; scoped by class name so it cannot restyle the app. */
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
  z-index: 20;
}
.palette-swatch {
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
.palette-swatch:focus-visible {
  outline: 3px solid ${PALETTE_SWATCH_RING_HEX};
  outline-offset: 2px;
}
.palette-swatch-disc {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  box-shadow: 0 0 0 2px ${PALETTE_SWATCH_RING_HEX};
}
.palette-swatch[aria-pressed='true'] .palette-swatch-disc {
  box-shadow:
    0 0 0 3px ${PALETTE_SWATCH_RING_HEX},
    0 0 0 6px rgba(255, 255, 255, 0.55);
}
.palette-swatch-check {
  display: none;
  font: 700 22px/1 system-ui, -apple-system, sans-serif;
}
.palette-swatch[aria-pressed='true'] .palette-swatch-check {
  display: block;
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
  style.textContent = TRAY_CSS;

  const tray = document.createElement('div');
  tray.className = 'palette-tray';
  tray.setAttribute('role', 'toolbar');
  tray.setAttribute('aria-label', 'Colour palette');
  tray.setAttribute('aria-orientation', 'horizontal');

  const buttons = new Map<string, HTMLButtonElement>();
  for (const entry of PALETTE) {
    const button = createSwatch(entry, () => {
      choose(settings, entry);
    });
    buttons.set(entry.id, button);
    tray.append(button);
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
      tray.remove();
      style.remove();
    },
  };
}

/** Writes a palette colour onto the active tool. */
function choose(settings: ToolSettingsStore, entry: PaletteEntry): void {
  settings.setColor(settings.activeTool(), entry.hex);
}

/** Marks exactly the swatch matching the active tool's colour as selected. */
function paintSelection(
  buttons: ReadonlyMap<string, HTMLButtonElement>,
  settings: ToolSettingsStore,
): void {
  const activeHex = settings.forTool(settings.activeTool()).colorHex;
  for (const entry of PALETTE) {
    const button = buttons.get(entry.id);
    if (button === undefined) {
      continue;
    }
    button.setAttribute('aria-pressed', entry.hex === activeHex ? 'true' : 'false');
  }
}

/** Builds one 48 pt swatch button with its disc and selection check. */
function createSwatch(entry: PaletteEntry, onChoose: () => void): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'palette-swatch';
  button.dataset['colorId'] = entry.id;
  button.setAttribute('aria-label', entry.name);
  button.setAttribute('aria-pressed', 'false');
  button.title = entry.name;

  const disc = document.createElement('span');
  disc.className = 'palette-swatch-disc';
  disc.style.background = entry.hex;

  const check = document.createElement('span');
  check.className = 'palette-swatch-check';
  check.textContent = '\u2713';
  check.style.color = checkColorFor(entry.hex);
  disc.append(check);

  button.append(disc);
  button.addEventListener('click', onChoose);
  return button;
}

/** Picks a check colour that reads on the swatch fill. */
function checkColorFor(hex: string): string {
  return relativeLuminance(hex) > 0.55 ? '#14141a' : '#ffffff';
}

/** Perceived brightness of an `#rrggbb` colour, enough to choose ink or paper. */
function relativeLuminance(hex: string): number {
  const red = Number.parseInt(hex.slice(1, 3), 16) / 255;
  const green = Number.parseInt(hex.slice(3, 5), 16) / 255;
  const blue = Number.parseInt(hex.slice(5, 7), 16) / 255;
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}
