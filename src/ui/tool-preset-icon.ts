/**
 * The glyphs on the pen-preset buttons (M2-14).
 *
 * The settings bar shows a glyph instead of the preset's name, and keeps the name
 * as the button's accessible name (`aria-label`), its tooltip (`title`), and — for
 * a voice user — a label a screen reader announces rather than the word "graphic".
 *
 * **The artwork is vendored, not drawn here.** Each glyph is a path copied from a
 * permissively licensed icon set and attributed in `icons/README.md` (Lucide for
 * ink/pencil/marker, Phosphor for the calligraphic nib — Lucide has no nib glyph).
 * The path data below is a faithful transcription; `tool-preset-icon.test.ts`
 * pins each preset's path count so a dropped `<path>` fails the suite, and the
 * vendored `.svg` files are the source of truth for a review. ADR 0020 records
 * why this is vendoring rather than a package dependency.
 *
 * The rules that keep the buttons accessible (AGENTS.md §15, plan §7.6):
 *
 * - **The glyph is decoration, not information.** The SVG is `aria-hidden` with
 *   no `<title>`; the button's name is the preset's human name, so assistive tech
 *   and tests see "Marker", and the selected state is `aria-pressed`, never only a
 *   colour or the shape (plan §7.6 "selected swatch = ring plus checkmark").
 * - **No text in the picture.** An icon-only button is still a real button with a
 *   48 pt target; the glyph scales inside it.
 * - **One colour, from the caller**, so the glyph follows the bar's foreground and
 *   its pressed state.
 *
 * **Two icon families, one render path.** Lucide's glyphs are stroked on a 24-unit
 * grid; Phosphor's nib is a filled silhouette on a 256-unit grid. Each entry
 * records its source grid and how it is painted, and both are normalised to the
 * same 24×24 output, so the button and its CSS stay family-agnostic.
 *
 * **The markup string is for tests; the live element is built, not parsed.** The
 * unit tests run in the `node` environment (no DOM), so {@link presetIconMarkup}
 * exposes the glyph as a string whose attributes can be asserted.
 * {@link buildIconElement} constructs real SVG-namespace elements for the button:
 * parsing SVG markup with `DOMParser` and importing the result keeps no namespace
 * on the imported element, which lays out at 0×0 and paints nothing — how the
 * icons first shipped invisible. Neither path assigns `innerHTML` (AGENTS.md §14).
 */

import type { PenPresetId } from '../scene/index.ts';

/** Options for {@link presetIconMarkup}. */
export interface PresetIconOptions {
  /** The glyph's paint colour; defaults to `currentColor`, inherited from the button. */
  readonly color?: string;
}

/** The glyph markup and the attributes that make it decoration. */
export interface PresetIcon {
  /** SVG markup for the button. */
  readonly markup: string;
  /** `aria-hidden` value; always `"true"` — the button supplies the name. */
  readonly ariaHidden: 'true';
}

/** The drawing box every glyph is rendered in; 24 is a common icon grid. */
export const ICON_VIEW_BOX = '0 0 24 24';
/** Rendered size in CSS pixels; the 48 pt button centres it. */
export const ICON_PX = 24;

/** One path of a vendored glyph, plus how that family expects to be painted. */
interface GlyphPath {
  /** The upstream `d` attribute, verbatim. */
  readonly d: string;
  /**
   * `stroke` for a line drawing (Lucide), `fill` for a solid silhouette
   * (Phosphor). The other channel stays `none`, so the glyph does not double up.
   */
  readonly paint: 'stroke' | 'fill';
}

/**
 * The vendored artwork for each preset.
 *
 * - **Ink** — Lucide `pen`: one crisp pen, nib and a trailing edge.
 * - **Pencil** — Lucide `pencil`: the same pen body plus the ferrule line, the
 *   familiar "builds up where strokes overlap" pencil.
 * - **Marker** — Lucide `highlighter`: a chisel-tip highlighter, the wide mark.
 * - **Nib** — Phosphor `pen-nib`: a fountain-pen nib, the tool whose angle sets a
 *   calligraphic stroke's width. Filled, and drawn on a 256-unit grid.
 */
const GLYPHS: Readonly<Record<PenPresetId, readonly GlyphPath[]>> = {
  ink: [
    {
      d: 'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z',
      paint: 'stroke',
    },
  ],
  pencil: [
    {
      d: 'M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z',
      paint: 'stroke',
    },
    { d: 'm15 5 4 4', paint: 'stroke' },
  ],
  marker: [
    { d: 'm9 11-6 6v3h9l3-3', paint: 'stroke' },
    { d: 'm22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4', paint: 'stroke' },
  ],
  nib: [
    {
      d: 'M248,92.68a15.86,15.86,0,0,0-4.69-11.31L174.63,12.68a16,16,0,0,0-22.63,0L123.57,41.11l-58,21.77A16.06,16.06,0,0,0,55.35,75.23L32.11,214.68A8,8,0,0,0,40,224a8.4,8.4,0,0,0,1.32-.11l139.44-23.24a16,16,0,0,0,12.35-10.17l21.77-58L243.31,104A15.87,15.87,0,0,0,248,92.68Zm-69.87,92.19L63.32,204l47.37-47.37a28,28,0,1,0-11.32-11.32L52,192.7,71.13,77.86,126,57.29,198.7,130ZM112,132a12,12,0,1,1,12,12A12,12,0,0,1,112,132Zm96-15.32L139.31,48l24-24L232,92.68Z',
      paint: 'fill',
    },
  ],
};

/**
 * The upstream grid of each set, so both scale into {@link ICON_VIEW_BOX}.
 *
 * Lucide authors at 24 units (a 1:1 match); Phosphor's nib is on a 256-unit grid
 * and would render off-canvas without the scale.
 */
const SOURCE_SCALE: Readonly<Record<'stroke' | 'fill', number>> = { stroke: 1, fill: 256 / 24 };

/**
 * Builds the SVG markup for one preset.
 *
 * @param preset - The preset whose glyph to draw.
 * @param options - The paint colour.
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
 * Builds the element in the SVG namespace rather than parsing markup, because
 * an imported, XML-parsed `<svg>` is not an `SVGElement`: it lays out at 0×0 and
 * its presentation attributes are inert. See {@link buildIconElement}.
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
 * @param options - The paint colour.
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
  const scale = SOURCE_SCALE[GLYPHS[preset][0]?.paint ?? 'stroke'];
  for (const glyph of GLYPHS[preset]) {
    // The nib's 256-grid becomes a 12-unit box inside the 24-unit one, centred by
    // the group's translate. Stroked glyphs need no transform (scale 1).
    const group = owner.createElementNS(SVG_NS, 'g');
    if (scale !== 1) {
      group.setAttribute('transform', `scale(${String(1 / scale)})`);
    }
    group.append(buildPathElement(owner, glyph, color));
    svg.append(group);
  }
  return svg;
}

/** The SVG namespace; an SVG element in any other namespace does not render. */
const SVG_NS = 'http://www.w3.org/2000/svg';
/** Rounded joins match the upstream families and keep small glyphs legible. */
const STROKE_WIDTH = 2;

/**
 * The `<svg>` attributes: a 24×24 box, no fill of its own, and hidden from
 * assistive tech. `width`/`height` are presentation attributes, so they set the
 * default size without `style`, and a stylesheet can still resize the glyph.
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

/** One `<path>`, painted on the channel its family uses. */
function buildPathElement(owner: Document, glyph: GlyphPath, color: string): SVGPathElement {
  const path = owner.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', glyph.d);
  path.setAttribute('fill', glyph.paint === 'fill' ? color : 'none');
  path.setAttribute('stroke', glyph.paint === 'stroke' ? color : 'none');
  if (glyph.paint === 'stroke') {
    path.setAttribute('stroke-width', String(STROKE_WIDTH));
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
  }
  return path;
}

/** The markup for one `<path>`, mirroring {@link buildPathElement}. */
function pathMarkup(glyph: GlyphPath, color: string): string {
  const fill = glyph.paint === 'fill' ? color : 'none';
  const stroke = glyph.paint === 'stroke' ? color : 'none';
  const strokeAttrs =
    glyph.paint === 'stroke'
      ? ` stroke-width="${String(STROKE_WIDTH)}" stroke-linecap="round" stroke-linejoin="round"`
      : '';
  return `<path d="${glyph.d}" fill="${fill}" stroke="${stroke}"${strokeAttrs}/>`;
}
