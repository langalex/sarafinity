/**
 * The v1 colour palette: data, not UI (plan §7.6, M2-11, M2-13).
 *
 * Plan §7.6's product rule is that picking a colour is **one tap, never a
 * modal**. That constrains the *data* as much as the component: a fixed, named,
 * ordered set of colours that fits on screen at once. There is no category, no
 * search, no wheel, and no hex field, so there is nothing here but a table.
 *
 * Four rules live in this file rather than in the component:
 *
 * - **The palette is data.** Adding a colour is one entry. Nothing else changes:
 *   styles store the resolved hex, never an index (plan §7.6 "Data model"), so a
 *   palette edit cannot alter existing artwork and is a document-compatible
 *   additive change.
 * - **Names are for people, including children learning colour words.** They are
 *   the `aria-label`, the long-press tooltip, and what makes "use the Ocean one"
 *   a complete instruction.
 * - **Colours are print-safe by construction.** Every value is chosen inside a
 *   CMYK-reproducible gamut (plan Appendix C, §9.9). Do not add a P3-only vivid
 *   colour here; it will look wrong on paper.
 * - **Order alternates hue families.** Appendix C: "Do not reorder into a
 *   rainbow; red next to green is the trap." Adjacent swatches stay
 *   distinguishable, including for common colour-vision deficiencies.
 *
 * The `hex` values are the *only* thing a stroke records. See ADR 0005 for the
 * crib on the contrast rule this palette follows.
 */

/**
 * Where a palette entry is pinned in the tray.
 *
 * Black and white are not part of the numbered 1–9 sequence: they are the two
 * ends of the palette, always present, and they have their own shortcuts (`0` for
 * black). Modelling this as a field rather than by array position keeps the
 * lookup functions honest when someone reorders the curated colours.
 */
export type FixedPaletteSlot = 'black' | 'white';

/** One swatch: identity, human name, resolved sRGB colour, and size. */
export interface PaletteEntry {
  /** Stable slug, used by settings and tests. Never shown to the user. */
  readonly id: string;
  /** Human name: the `aria-label`, the tooltip, and a teachable colour word. */
  readonly name: string;
  /** Resolved sRGB, `#rrggbb` uppercase. This is what a style stores. */
  readonly hex: string;
  /** Swatch radius in points. Plan §7.6: 44 pt circles with 8 pt gutters. */
  readonly radiusPt: number;
  /** Gutter between swatches in points. */
  readonly gutterPt: number;
  /** Present for black and white, so their placement is data, not position. */
  readonly fixedSlot?: FixedPaletteSlot;
}

/**
 * The tray background the palette is measured against.
 *
 * Matches the canvas background (`render/scene-rasterizer.ts`
 * `CANVAS_BACKGROUND`) so the tray and the document feel like one surface, and so
 * a contrast test written against one value is true of the other.
 */
export const TRAY_BACKGROUND_HEX = '#14141a';

/**
 * The ring drawn around every swatch.
 *
 * Load-bearing, not decorative: plan Appendix C requires a visible border on the
 * white swatch so it does not read as an empty slot, and ADR 0005 extends that to
 * every swatch because Black (1.05:1) and Ink Blue (1.77:1) are not separable
 * from the tray by fill alone. This ring carries the contrast requirement for
 * those two.
 */
export const PALETTE_SWATCH_RING_HEX = '#ffffff';

/** Swatch radius from plan §7.6. A field on each entry so the layout is data. */
const SWATCH_RADIUS_PT = 22;
/** Gutter from plan §7.6. */
const SWATCH_GUTTER_PT = 8;

/** Builds an entry with the shared geometry, so a new colour is one line. */
function swatch(id: string, name: string, hex: string, fixedSlot?: FixedPaletteSlot): PaletteEntry {
  return {
    id,
    name,
    hex,
    radiusPt: SWATCH_RADIUS_PT,
    gutterPt: SWATCH_GUTTER_PT,
    ...(fixedSlot === undefined ? {} : { fixedSlot }),
  };
}

/**
 * The v1 palette, in tray order (plan Appendix C).
 *
 * Read the order as deliberate: warm/cool alternate so no two similar colours sit
 * side by side. Black leads because it is the default ink — "the pen is selected
 * and ready to draw", so the first swatch must be the colour already on the pen.
 */
export const PALETTE: readonly PaletteEntry[] = [
  swatch('black', 'Black', '#1A1A1A', 'black'),
  swatch('white', 'White', '#FFFFFF', 'white'),
  swatch('smoke', 'Smoke', '#6B6B6B'),
  swatch('ink-blue', 'Ink Blue', '#25406B'),
  swatch('sun', 'Sun', '#F5C518'),
  swatch('grape', 'Grape', '#8A5CC7'),
  swatch('tangerine', 'Tangerine', '#F08A24'),
  swatch('teal', 'Teal', '#1F9C8F'),
  swatch('lava', 'Lava', '#D93A2B'),
  swatch('bubblegum', 'Bubblegum', '#E86AA6'),
  swatch('grass', 'Grass', '#4CA64C'),
  swatch('ocean', 'Ocean', '#2B6CB0'),
  swatch('cocoa', 'Cocoa', '#8B5E3C'),
  swatch('sky', 'Sky', '#68B8E8'),
  swatch('rose', 'Rose', '#C97B84'),
  swatch('leaf', 'Leaf', '#8BC34A'),
  swatch('sand', 'Sand', '#E0CDA9'),
  swatch('mint', 'Mint', '#9FD8C8'),
];

/**
 * The curated colours, in order, excluding the pinned black and white.
 *
 * Shortcuts `1`–`9` address the first nine of these. Derived rather than written
 * twice: a second copy of the order is a second thing to keep in step.
 */
const CURATED: readonly PaletteEntry[] = PALETTE.filter((entry) => entry.fixedSlot === undefined);

/** The black entry, for the `0` shortcut. */
const BLACK: PaletteEntry | undefined = PALETTE.find((entry) => entry.fixedSlot === 'black');

/**
 * Looks up a palette entry by its stable id.
 *
 * @param id - The slug from {@link PaletteEntry.id}.
 * @returns The entry, or `undefined` when no such colour is in the palette.
 */
export function findPaletteEntry(id: string): PaletteEntry | undefined {
  return PALETTE.find((entry) => entry.id === id);
}

/**
 * Maps a keyboard key to a palette entry (plan §7.6).
 *
 * `1`–`9` select the first nine curated colours; `0` selects black. White has no
 * shortcut: the plan lists only the nine and black, and inventing one for white
 * would collide with nothing but would be a shortcut the plan does not promise
 * and screen readers do not announce.
 *
 * @param key - `KeyboardEvent.key`, unmodified.
 * @returns The entry that key selects, or `undefined`.
 */
export function paletteEntryForShortcut(key: string): PaletteEntry | undefined {
  if (key === '0') {
    return BLACK;
  }
  // One digit, 1-9. Length is checked first so `'10'` cannot index entry 0.
  if (key.length !== 1 || key < '1' || key > '9') {
    return undefined;
  }
  return CURATED[Number(key) - 1];
}
