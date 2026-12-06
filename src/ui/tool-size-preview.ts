/**
 * What the tool settings bar's circle preview draws.
 *
 * The bar shows the active tool's size as a circle drawn at the thickness the
 * tool will paint, rather than a "10.5 px" readout. The number was accurate but
 * abstract — a user had to imagine what 10.5 px looks like — while the circle is
 * the answer itself. A preview is still a *picture of a number*, so the rules
 * that keep it honest live here, separate from the DOM that draws it and testable
 * without one:
 *
 * - **The circle is exactly the stroke width.** Its diameter is the tool's
 *   on-screen `widthPx`, the same value the pen's stroke is painted with (ADR
 *   0008). A 64 px setting is a 64 px circle, and a 0.5 px hairline is a half
 *   pixel — no floor, because a preview larger than the mark would be a lie.
 * - **It is capped at the largest setting.** `MAX_WIDTH_PX` is 64; the CSS also
 *   reserves the space, but clamping here means a corrupt value cannot push the
 *   bar off-screen.
 * - **Opacity and colour are the values a stroke would use.** These are the
 *   stored per-tool settings the style resolver reads, not the preset's defaults,
 *   so a tuned opacity previews as tuned and the circle cannot claim an
 *   appearance the next stroke would not paint.
 *
 * The bar's `aria-valuetext` and the tooltip carry the exact number, so the
 * circle is a picture and assistive tech gets the value.
 */

import { MAX_WIDTH_PX, MIN_WIDTH_PX, type ToolSettings } from '../tool-settings/index.ts';

/** The values the bar needs to paint one circle. */
export interface PreviewSpec {
  /** Diameter in CSS pixels: exactly the tool's `widthPx`, clamped to the bounds. */
  readonly diameterPx: number;
  /** Paint colour, `#rrggbb`. */
  readonly colorHex: string;
  /** Paint opacity, clamped into the settings' range. */
  readonly opacity: number;
}

/**
 * Describes the circle for a tool's settings.
 *
 * @param values - The active tool's stored settings.
 * @returns The diameter, colour, and opacity to paint.
 */
export function previewSpec(values: ToolSettings): PreviewSpec {
  const widthPx = Number.isFinite(values.widthPx) ? values.widthPx : MIN_WIDTH_PX;
  return {
    diameterPx: Math.min(MAX_WIDTH_PX, Math.max(MIN_WIDTH_PX, widthPx)),
    colorHex: values.colorHex,
    opacity: Number.isFinite(values.opacity) ? Math.min(1, Math.max(0, values.opacity)) : 1,
  };
}
