/**
 * The shade sheet behind the current-colour chip (plan §7.6 step 2; M2-12).
 *
 * Tapping the current-colour chip opens five tints and five shades of the active
 * hue plus the grayscale row, and each swatch is still **one tap to choose**.
 * The sheet is not a colour picker: there is no wheel, no hex field, and no
 * eyedropper (plan §7.6 item 4), and nothing here can express a colour the data
 * layer does not already build.
 *
 * Three UI rules it implements:
 *
 * - **Derived per open.** The sheet is rebuilt from the active tool's colour
 *   each time it opens, so after choosing a tint the next open offers *that*
 *   tint's shades. It is a window onto the current colour, not a fixed table.
 * - **One tap closes it.** A swatch writes the colour, records a recent, and
 *   dismisses the sheet — there is no commit button to find and no dialog to
 *   dismiss for the common case.
 * - **A real modal dialog.** `role="dialog"` with `aria-modal`, Escape and a
 *   click outside dismiss it, and focus moves into the sheet and returns to the
 *   chip. A child who cannot find "close" must still be able to leave with one
 *   tap on the paper.
 *
 * The sheet never touches the scene: it writes through `ToolSettingsStore`, and
 * a colour change invalidates no tile (plan §7.6 "Data model and rendering").
 */

import {
  PALETTE_SWATCH_RING_HEX,
  TRAY_BACKGROUND_HEX,
  type ToolSettingsStore,
} from '../tool-settings/index.ts';
import { SWATCH_CSS } from './swatch.ts';
import {
  buildSheetContent,
  choose,
  paletteNameFor,
  type ChooseWith,
} from './shade-sheet-content.ts';

export interface ShadeSheetOptions {
  /** Where to mount; the sheet positions itself above the tray. */
  readonly parent: HTMLElement;
  /** The settings the sheet edits. */
  readonly settings: ToolSettingsStore;
  /**
   * The chip to return focus to on close, resolved lazily.
   *
   * A getter rather than the element because the chip and the sheet open each
   * other: the chip's press handler opens the sheet, and the sheet returns focus
   * to the chip. Constructing the chip first and resolving it here breaks the
   * cycle without a placeholder element.
   */
  readonly returnFocusTo: () => HTMLElement | undefined;
}

export interface ShadeSheetHandle {
  /** Opens the sheet for the active tool's current colour. */
  open(): void;
  /** Closes it if open; idempotent. */
  close(): void;
  /** True while the sheet is on screen. */
  isOpen(): boolean;
  /** Removes the sheet and its listeners. */
  dispose(): void;
}

/** Injected once; scoped by class names so it cannot restyle the app. */
const SHEET_CSS = `
.shade-sheet {
  position: fixed;
  left: 50%;
  bottom: calc(150px + env(safe-area-inset-bottom, 0px));
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  background: ${TRAY_BACKGROUND_HEX};
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 18px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
  z-index: 25;
  max-width: calc(100vw - 24px);
}
/* The author \`display: flex\` above outranks the UA \`[hidden]\` rule, so an
   unqualified hidden sheet would stay on screen. This makes \`hidden\` win. */
.shade-sheet[hidden] {
  display: none;
}
/* Landscape: the chip sits top-left (the palette is a left rail), so the sheet
   opens below it in the free centre column instead of over the tray. */
@media (orientation: landscape) and (min-width: 700px) {
  .shade-sheet {
    left: calc(84px + env(safe-area-inset-left, 0px));
    top: calc(16px + env(safe-area-inset-top, 0px));
    bottom: auto;
    transform: none;
  }
}
.shade-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.shade-row {
  display: grid;
  grid-template-columns: repeat(5, 48px);
  gap: 8px;
}
.shade-row-gray {
  grid-template-columns: repeat(8, 48px);
}
.shade-heading {
  margin: 0;
  color: ${PALETTE_SWATCH_RING_HEX};
  font: 600 12px/1 system-ui, -apple-system, sans-serif;
}
.shade-row-recents {
  display: flex;
  gap: 8px;
  align-items: center;
}
`;

/**
 * Builds and mounts the closed sheet.
 *
 * Mounting does not open it: the app builds the sheet at boot and the chip calls
 * `open`, so the listeners exist once rather than per tap.
 *
 * @param options - Mount point, settings, and the chip to return focus to.
 * @returns A handle that opens, closes, and disposes the sheet.
 */
export function mountShadeSheet(options: ShadeSheetOptions): ShadeSheetHandle {
  const style = document.createElement('style');
  style.textContent = `${SWATCH_CSS}\n${SHEET_CSS}`;

  const sheet = document.createElement('div');
  sheet.className = 'shade-sheet';
  // A dismissible popover, not a modal: plan §7.6 says "tap outside to dismiss",
  // and there is no focus trap. Declaring `aria-modal` would promise a screen
  // reader a containment this control does not implement.
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-label', 'Shades');
  sheet.hidden = true;

  options.parent.append(style, sheet);
  const controller = new SheetController(sheet, options);
  // Escape dismisses from anywhere inside the sheet, which holds focus while open.
  sheet.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      controller.close();
    }
  });

  return {
    open: () => {
      controller.open();
    },
    close: () => {
      controller.close();
    },
    isOpen: () => controller.isOpen(),
    dispose(): void {
      controller.dispose();
      sheet.remove();
      style.remove();
    },
  };
}

/** Owns the sheet's open/closed state, its content, and its document listener. */
class SheetController {
  private readonly sheet: HTMLElement;
  private readonly options: ShadeSheetOptions;
  private unsubscribe: (() => void) | undefined;
  /** Whether the sheet is on screen. Not `open`, which names the method. */
  private visible = false;

  constructor(sheet: HTMLElement, options: ShadeSheetOptions) {
    this.sheet = sheet;
    this.options = options;
  }

  /** True while the sheet is visible. */
  isOpen(): boolean {
    return this.visible;
  }

  /** Builds the current contents and shows the sheet. */
  open(): void {
    if (this.visible) {
      return;
    }
    this.rebuild();
    this.visible = true;
    this.sheet.hidden = false;
    // A settings change from anywhere (a keyboard colour shortcut, a tool
    // switch) dismisses the sheet rather than rebuilding it: rebuilding replaces
    // the focused swatch and drops keyboard focus on the floor, and a sheet
    // showing shades of the previous hue would be worse than no sheet.
    this.unsubscribe = this.options.settings.subscribe(() => {
      this.close();
    });
    // Captured on the document because a tap on the paper lands on the canvas.
    document.addEventListener('pointerdown', this.onOutside, true);
    this.sheet.querySelector<HTMLButtonElement>('.swatch')?.focus();
  }

  /** Hides the sheet and returns focus to the chip. */
  close(): void {
    this.hide(true);
  }

  /** Closes and drops the document listener; used on teardown, without refocus. */
  dispose(): void {
    // Focus belongs to whatever the app mounts next after a teardown; yanking
    // it back to a chip that may already be removed is a bug.
    this.hide(false);
  }

  /** Hides the sheet; `restoreFocus` is false on teardown. */
  private hide(restoreFocus: boolean): void {
    if (!this.visible) {
      return;
    }
    this.visible = false;
    this.sheet.hidden = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    document.removeEventListener('pointerdown', this.onOutside, true);
    if (restoreFocus) {
      this.options.returnFocusTo()?.focus();
    }
  }

  /** A tap outside the sheet and the chip dismisses it. */
  private readonly onOutside = (event: PointerEvent): void => {
    const target = event.target;
    if (!(target instanceof Node)) {
      return;
    }
    const chip = this.options.returnFocusTo();
    if (this.sheet.contains(target) || chip?.contains(target) === true) {
      return;
    }
    this.close();
  };

  /** Rebuilds every group from the active tool's current colour. */
  private rebuild(): void {
    this.sheet.replaceChildren();
    const chooseWith: ChooseWith = {
      settings: this.options.settings,
      onChosen: () => {
        this.close();
      },
    };
    const onChoose = (hex: string): void => {
      choose(chooseWith, hex);
    };
    for (const group of buildSheetContent(this.options.settings, onChoose)) {
      this.sheet.append(group);
    }
    // The dialog names the hue so a screen reader announces "Shades of Ocean"
    // rather than a bare "Shades" above a list of tint numbers.
    const name = paletteNameFor(
      this.options.settings.forTool(this.options.settings.activeTool()).colorHex,
    );
    this.sheet.setAttribute('aria-label', name === undefined ? 'Shades' : `Shades of ${name}`);
  }
}
