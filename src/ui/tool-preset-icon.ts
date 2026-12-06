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
 * **The markup string is for tests; the live element is built, not parsed.**
 * The unit tests run in the `node` environment (no DOM), so {@link presetIconMarkup}
 * exposes the glyph as a string whose accessible attributes can be asserted. The
 * button itself gets {@link buildIconElement}, which constructs real SVG-namespace
 * elements — see {@link mountPresetIcon} for why parsing was the wrong way to get
 * there. Neither path assigns `innerHTML` (AGENTS.md §14).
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
 * **The element is built with `createElementNS`, not parsed.** `DOMParser` with
 * `image/svg+xml` returns a document whose elements are created in the *XML*
 * namespace, not the SVG one: an upstream SVG parser assigns the default
 * namespace from the root `<svg>` on down, and a plain `importNode` imports the
 * serialized tag name without it. The result appends cleanly, has the right HTML,
 * and passes a `querySelector('svg')` assertion — but it is HTML-unknown, not
 * `SVGElement`, so it lays out at 0×0 and its `stroke`/`stroke-width`
 * presentation attributes are inert. That is exactly how the glyphs first shipped
 * invisible while every test passed. Constructing in the SVG namespace (and
 * copying the attributes onto that element) has no such failure mode: nothing is
 * ever re-parsed, so no namespace can be lost on the way in.
 *
 * @param owner - The document the SVG belongs to.
 * @param target - The button to append to.
 * @param preset - The preset whose glyph to draw.
 */
export function mountPresetIcon(owner: Document, target: Element, preset: PenPresetId): void {
  target.append(buildIconElement(owner, preset, {}));
}

/**
 * Builds one preset's glyph as a live `SVGSVGElement`.
 *
 * Kept public so the e2e suite can prove the element is an `SVGElement` with a
 * non-zero box — the property a markup string cannot express.
 *
 * @param owner - The document the element is created in.
 * @param preset - The preset whose glyph to draw.
 * @param options - The stroke colour.
 * @returns The glyph, ready to append to its button.
 */
export function buildIconElement(
  owner: Document,
  preset: PenPresetId,
  options: PresetIconOptions,
): SVGSVGElement {
  const svg = owner.createElementNS(SVG_NS, 'svg');
  const color = options.color ?? 'currentColor';
  for (const [name, value] of Object.entries(svgAttributes())) {
    svg.setAttribute(name, value);
  }
  for (const glyph of GLYPHS[preset]) {
    const path = owner.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', glyph.d);
    path.setAttribute('stroke', color);
    path.setAttribute('stroke-width', String(glyph.width));
    path.setAttribute('stroke-linecap', glyph.cap ?? 'round');
    path.setAttribute('stroke-linejoin', 'round');
    if (glyph.opacity !== undefined) {
      path.setAttribute('opacity', String(glyph.opacity));
    }
    svg.append(path);
  }
  return svg;
}

/** The SVG namespace; an SVG element in any other namespace does not render. */
const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * The `<svg>` attributes: a 24×24 box, no fill, and hidden from assistive tech.
 *
 * `width`/`height` are presentation attributes, so they set the default size
 * without `style`, and a stylesheet can still resize the glyph.
 */
function svgAttributes(): Readonly<Record<string, string>> {
  return {
    viewBox: ICON_VIEW_BOX,
    width: String(ICON_PX),
    height: String(ICON_PX),
    fill: 'none',
    'aria-hidden': 'true',
    focusable: 'false',
  };
}

/** One stroked `<path>` with its width, cap, and optional faintness. */
function pathMarkup(glyph: GlyphPath, color: string): string {
  const opacity = glyph.opacity === undefined ? '' : ` opacity="${String(glyph.opacity)}"`;
  return (
    `<path d="${glyph.d}" stroke="${color}" stroke-width="${String(glyph.width)}" ` +
    `stroke-linecap="${glyph.cap ?? 'round'}" stroke-linejoin="round"${opacity}/>`
  );
}
