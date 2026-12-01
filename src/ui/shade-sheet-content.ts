/**
 * Building the shade sheet's contents (plan §7.6 step 2; M2-12).
 *
 * The sheet's data flow is one direction: the active tool's colour in, a set of
 * named swatch groups out. Keeping the builders here leaves `shade-sheet.ts` to
 * own the open/close lifecycle and the document listener, and makes the content
 * rules readable on their own:
 *
 * - **Every swatch is one tap**, and a tap writes the colour, records a recent,
 *   and asks the sheet to close.
 * - **The recents group exists only when it has content** (plan §7.6 step 3).
 * - **Names carry the base hue** so a screen reader hears "Ocean, tint 3".
 */

import {
  PALETTE,
  buildShadeSheet,
  type ShadeSheetEntry,
  type ToolSettingsStore,
} from '../tool-settings/index.ts';
import { createSwatch } from './swatch.ts';

/** What applying a choice needs: the store and the sheet's close callback. */
export interface ChooseWith {
  readonly settings: ToolSettingsStore;
  /** Closes the sheet after a choice; supplied by the controller. */
  readonly onChosen: () => void;
}

/**
 * Applies a chosen shade to the active tool and records it as recent.
 *
 * @param context - The settings store and the close callback.
 * @param hex - The chosen colour.
 */
export function choose(context: ChooseWith, hex: string): void {
  context.settings.setColor(context.settings.activeTool(), hex);
  context.settings.recordRecent(hex);
  context.onChosen();
}

/**
 * Builds every group for the active tool's current colour, in display order.
 *
 * @param settings - The store the sheet edits.
 * @param onChoose - Receives the chosen hex.
 * @returns The tint/shade group, the grey group, and the recents group if any.
 */
export function buildSheetContent(
  settings: ToolSettingsStore,
  onChoose: (hex: string) => void,
): HTMLElement[] {
  const values = settings.forTool(settings.activeTool());
  const entries = buildShadeSheet(values.colorHex, paletteNameFor(values.colorHex));
  const groups = [
    buildGroup(
      'Tints and shades',
      entries.filter((entry) => entry.role !== 'gray'),
      onChoose,
    ),
    buildGroup(
      'Greys',
      entries.filter((entry) => entry.role === 'gray'),
      onChoose,
    ),
  ];
  const recents = buildRecents(settings.recents().entries(), onChoose);
  if (recents !== null) {
    groups.push(recents);
  }
  return groups;
}

/**
 * Builds one labelled group of shade swatches.
 *
 * @param label - The group's heading and accessible name.
 * @param entries - The sheet entries in this group.
 * @param onChoose - Receives the chosen hex.
 * @returns The group element.
 */
function buildGroup(
  label: string,
  entries: readonly ShadeSheetEntry[],
  onChoose: (hex: string) => void,
): HTMLElement {
  const group = document.createElement('div');
  group.className = 'shade-group';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);

  const heading = document.createElement('p');
  heading.className = 'shade-heading';
  heading.textContent = label;
  heading.setAttribute('aria-hidden', 'true');

  const row = document.createElement('div');
  row.className = entries[0]?.role === 'gray' ? 'shade-row shade-row-gray' : 'shade-row';
  for (const entry of entries) {
    row.append(
      createSwatch(
        { name: entry.name, hex: entry.hex, dataName: 'shade-hex', dataValue: entry.hex },
        () => {
          onChoose(entry.hex);
        },
      ).button,
    );
  }
  group.append(heading, row);
  return group;
}

/**
 * Builds the recents row, or nothing while it is empty.
 *
 * Plan §7.6 step 3: the row "appears automatically after the user uses shades"
 * and is "hidden until it has content".
 *
 * @param recent - The recents, newest first.
 * @param onChoose - Receives the chosen hex.
 * @returns The row, or `null` when there is nothing to show.
 */
function buildRecents(
  recent: readonly string[],
  onChoose: (hex: string) => void,
): HTMLElement | null {
  if (recent.length === 0) {
    return null;
  }
  const group = document.createElement('div');
  group.className = 'shade-group';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Recent colours');

  const heading = document.createElement('p');
  heading.className = 'shade-heading';
  heading.textContent = 'Recent';
  heading.setAttribute('aria-hidden', 'true');

  const row = document.createElement('div');
  row.className = 'shade-row-recents';
  recent.forEach((hex, index) => {
    row.append(
      createSwatch(
        {
          // "Recent colour 1" is a stable ordinal a keyboard user can follow;
          // naming it by hex would read as gibberish.
          name: `Recent colour ${String(index + 1)}`,
          hex,
          dataName: 'recent-hex',
          dataValue: hex,
        },
        () => {
          onChoose(hex);
        },
      ).button,
    );
  });
  group.append(heading, row);
  return group;
}

/**
 * The palette name for a hex value, if it is a palette colour.
 *
 * A shade-derived colour has no name of its own; the sheet then falls back to
 * the role names ("shade 3") without a hue prefix, because the value is not a
 * palette hue.
 *
 * @param hex - The active colour.
 * @returns The palette name, or `undefined`.
 */
export function paletteNameFor(hex: string): string | undefined {
  return PALETTE.find((entry) => entry.hex.toUpperCase() === hex.toUpperCase())?.name;
}
