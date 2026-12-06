/**
 * The glyphs on the pen-preset buttons (M2-14).
 *
 * The settings bar used to print "Ink", "Pencil", and "Marker" as text. On a
 * crowded iPad bar that reads as a row of words to parse; a small drawing of the
 * mark each preset leaves is the thing itself. So each button now carries an
 * inline SVG glyph and keeps the preset's name as its accessible name
 * (`aria-label`), its tooltip (`title`), and — for a voice user — a label a
 * screen reader announces rather than the word "graphic".
 *
 * The rules that keep that accessible (AGENTS.md §15, plan §7.6):
 *
 * - **The glyph is decoration, not information.** The SVG is `aria-hidden` with
 *   no `<title>`; the button's name is the preset's human name, so assistive tech
 *   and tests see "Marker", and the selected state is `aria-pressed`, never only a
 *   colour or the shape (plan §7.6 "selected swatch = ring plus checkmark").
 * - **No text in the picture.** An icon-only button is still a real button with a
 *   48 pt target; the glyph scales inside it.
 * - **Drawn in one stroke colour** taken from the caller, so it follows the
 *   bar's palette.
 *
 * **The markup is built from strings, not from `document`.** The unit tests run
 * in the `node` environment (no DOM), and the repository has no DOM test
 * environment; building the markup here keeps the glyphs' accessible attributes
 * unit-testable and leaves only the mount to the Playwright suite, which asserts
 * the buttons by their accessible names. {@link mountPresetIcon} parses the
 * markup as inert XML and adopts the `<svg>` element — it never assigns
 * `innerHTML`, so the rule in AGENTS.md §14 holds even for a table that later
 * grows a computed value.
 *
 * The original per-device choice was between inline SVG and Unicode glyphs
 * (✒ ✎ ▬). SVG wins because the four marks have to *look* like their stroke —
 * raking underscores for the nib, a soft line for the pencil — and a font glyph
 * renders differently on iOS, Android, and desktop.
 */

import type { PenPresetId } from '../scene/index.ts';

/** Options for {@link presetIconMarkup}. */
export interface PresetIconOptions {
  /** The glyph's stroke colour; defaults to `currentColor`, inherited from the button. */
  readonly color?: string;
}

/** The glyph markup and the attributes that make it decoration. */
export interface PresetIcon {
  /** SVG markup for the button. */
  readonly markup: string;
  /** `aria-hidden` value; always `"true"` — the button supplies the name. */
  readonly ariaHidden: 'true';
}

/** The drawing box every glyph is authored in; 24 is a common icon grid. */
export const ICON_VIEW_BOX = '0 0 24 24';
/** Rendered size in CSS pixels; the 48 pt button centres it. */
const ICON_PX = 24;

/**
 * The lines drawn for each preset, in the 24×24 grid.
 *
 * Each is a `stroke` path rather than a filled silhouette: a calligraphic mark is
 * about its varying width, and a stroked path renders the same at any size the
 * button happens to be. The shapes:
 *
 * - **Ink** — one firm, even diagonal with a small dot: a crisp pen.
 * - **Pencil** — a lighter diagonal with a short second pass beside it, the
 *   "builds up where strokes overlap" line.
 * - **Marker** — thick, flat-ended highlighter bars.
 * - **Nib** — two strokes of visibly different width meeting at a corner: thin
 *   up/right, thick up/left, which is exactly what the tool draws.
 */
const GLYPHS: Readonly<Record<PenPresetId, readonly GlyphPath[]>> = {
  ink: [
    { d: 'M5 18 L16 7', width: 2.4 },
    { d: 'M18 5.5 L18.6 5.5', width: 2.4 },
  ],
  pencil: [
    { d: 'M5 18 L16 7', width: 1.6, opacity: 0.65 },
    { d: 'M7.5 19.5 L17 10', width: 1.2, opacity: 0.4 },
  ],
  marker: [
    { d: 'M5 9 L19 9', width: 6, cap: 'square' },
    { d: 'M5 15 L13 15', width: 6, cap: 'square', opacity: 0.45 },
  ],
  nib: [
    { d: 'M7 17 L15 9', width: 1.1 },
    { d: 'M7 17 L14 17', width: 3.4, cap: 'butt' },
  ],
};

/** One stroked line in a glyph. */
interface GlyphPath {
  readonly d: string;
  readonly width: number;
  readonly cap?: 'butt' | 'round' | 'square';
  readonly opacity?: number;
}

/**
 * Builds the SVG markup for one preset.
 *
 * @param preset - The preset whose glyph to draw.
 * @param options - The stroke colour.
 * @returns The markup and its decoration flag, ready to mount in a button.
 */
export function presetIconMarkup(preset: PenPresetId, options: PresetIconOptions): PresetIcon {
  const color = options.color ?? 'currentColor';
  const paths = GLYPHS[preset].map((glyph) => pathMarkup(glyph, color)).join('');
  const markup =
    `<svg viewBox="${ICON_VIEW_BOX}" width="${String(ICON_PX)}" height="${String(ICON_PX)}" ` +
    `fill="none" aria-hidden="true" focusable="false">${paths}</svg>`;
  return { markup, ariaHidden: 'true' };
}

/** Reports whether a preset has a glyph, for a table-driven completeness test. */
export function hasPresetIcon(preset: PenPresetId): boolean {
  return GLYPHS[preset] !== undefined;
}

/**
 * Mounts a preset's glyph into a button.
 *
 * The markup is parsed as **XML** into a scratch document and the resulting
 * `<svg>` element is adopted into `owner`, so the glyph is never interpreted as
 * HTML and no markup string is assigned to a live element (AGENTS.md §14).
 *
 * @param owner - The document and button the SVG belongs to.
 * @param target - The button to append to.
 * @param preset - The preset whose glyph to draw.
 * @throws Error when the fixed glyph table does not parse as an SVG document,
 *   which can only mean the table itself is corrupt.
 */
export function mountPresetIcon(owner: Document, target: Element, preset: PenPresetId): void {
  const parsed = new DOMParser().parseFromString(
    presetIconMarkup(preset, {}).markup,
    'image/svg+xml',
  );
  const svg = parsed.documentElement;
  if (svg.localName !== 'svg') {
    throw new Error(`preset icon: could not parse glyph for ${preset}`);
  }
  target.append(owner.importNode(svg, true));
}

/** One stroked `<path>` with its width, cap, and optional faintness. */
function pathMarkup(glyph: GlyphPath, color: string): string {
  const opacity = glyph.opacity === undefined ? '' : ` opacity="${String(glyph.opacity)}"`;
  return (
    `<path d="${glyph.d}" stroke="${color}" stroke-width="${String(glyph.width)}" ` +
    `stroke-linecap="${glyph.cap ?? 'round'}" stroke-linejoin="round"${opacity}/>`
  );
}
