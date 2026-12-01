/**
 * The shade sheet behind the current-colour chip (plan §7.6, M2-12).
 *
 * Plan §7.6's progressive-disclosure step 2 is: tapping the current-colour chip
 * opens "5 tints and 5 shades of the current hue, plus a grayscale row. Still one
 * tap to choose; swipe or tap outside to dismiss." That is the whole feature —
 * range without exposing a colour picker, so a child never meets a modal.
 *
 * This module is the *data* for that sheet. Three rules it encodes:
 *
 * - **Derived, not curated.** The sheet is computed from whatever colour is
 *   active, so it works for a palette colour, a previous shade, or a colour
 *   restored from settings. Hard-coding eighteen sheets would be eighteen things
 *   to keep in step with Appendix C.
 * - **Deterministic and gamut-safe.** Mixing in sRGB with integer channel
 *   rounding is reproducible everywhere; there is no perceptual colour space
 *   dependency (AGENTS.md §1 item 9 — no dependency without an ADR). Mixing toward
 *   white or black stays inside the sRGB gamut by construction, and because the
 *   palette is already inside the print-safe gamut (plan §9.9), so are its mixes.
 * - **No hex input, no wheel, no eyedropper** (plan §7.6 item 4). This produces
 *   swatches a finger can hit, not a colour model.
 */

/** Tints and shades per sheet side, from plan §7.6 ("5 tints + 5 shades"). */
export const SHADE_COUNT_PER_SIDE = 5;

/** The grayscale row: a full ramp from near-black to near-white. */
export const GRAYSCALE_ROW: readonly string[] = [
  '#1A1A1A',
  '#3D3D3D',
  '#5C5C5C',
  '#7A7A7A',
  '#9A9A9A',
  '#B8B8B8',
  '#D4D4D4',
  '#F0F0F0',
];

/** What a sheet entry is for, so the component can group and label it. */
export type ShadeRole = 'tint' | 'shade' | 'gray';

/** One swatch on the shade sheet. */
export interface ShadeSheetEntry {
  /** Stable slug: role plus index, unique inside one sheet. */
  readonly id: string;
  /** Screen-reader and tooltip name, e.g. "Ocean, tint 3". */
  readonly name: string;
  /** Resolved sRGB, `#rrggbb` uppercase — the same form a style stores. */
  readonly hex: string;
  readonly role: ShadeRole;
}

const HEX_PATTERN = /^#[0-9a-fA-F]{6}$/;

/**
 * Reads a `#rrggbb` colour into three 0–255 channels.
 *
 * @throws RangeError when the value is not a six-digit hex colour.
 */
function readChannels(hex: string): readonly [number, number, number] {
  if (!HEX_PATTERN.test(hex)) {
    throw new RangeError(`shades: colour must be #rrggbb, got ${hex}`);
  }
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

/** Formats three 0–255 channels as uppercase `#rrggbb`. */
function writeHex(channels: readonly [number, number, number]): string {
  return `#${channels
    .map((value) =>
      Math.min(255, Math.max(0, Math.round(value)))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')
    .toUpperCase()}`;
}

/**
 * Validates a mix factor.
 *
 * @throws RangeError when the factor is not finite or outside `[0, 1]`.
 */
function assertMixFactor(t: number): void {
  if (!Number.isFinite(t) || t < 0 || t > 1) {
    throw new RangeError(`shades: mix factor must be in [0, 1], got ${String(t)}`);
  }
}

/**
 * Mixes a colour toward white.
 *
 * @param hex - Base colour, `#rrggbb`.
 * @param t - `0` leaves it unchanged, `1` is pure white.
 * @returns The tint, uppercase `#rrggbb`.
 * @throws RangeError when the colour or factor is invalid.
 */
export function mixWithWhite(hex: string, t: number): string {
  const base = readChannels(hex);
  assertMixFactor(t);
  return writeHex([
    base[0] + (255 - base[0]) * t,
    base[1] + (255 - base[1]) * t,
    base[2] + (255 - base[2]) * t,
  ]);
}

/**
 * Mixes a colour toward black.
 *
 * @param hex - Base colour, `#rrggbb`.
 * @param t - `0` leaves it unchanged, `1` is pure black.
 * @returns The shade, uppercase `#rrggbb`.
 * @throws RangeError when the colour or factor is invalid.
 */
export function mixWithBlack(hex: string, t: number): string {
  const base = readChannels(hex);
  assertMixFactor(t);
  return writeHex([base[0] * (1 - t), base[1] * (1 - t), base[2] * (1 - t)]);
}

/**
 * Builds the sheet for a base colour.
 *
 * Tints run lightest first and shades run lightest first, so the sheet reads
 * top-down from light to dark in both groups. The base colour itself is not
 * repeated: it is already selected, and re-offering it is a swatch that does
 * nothing.
 *
 * The names carry the base colour's name ("Ocean, tint 3") rather than the role
 * alone ("tint 3") because a screen reader announces the swatch list without
 * the sheet's heading context in a dialog, and "tint 3" tells a user nothing
 * about which hue they are choosing. The base name is optional so a caller with
 * no name (a test, a future non-palette base) still gets a usable sheet.
 *
 * @param baseHex - The active tool's current colour, `#rrggbb`.
 * @param baseName - Optional human name for the base hue, e.g. `"Ocean"`.
 * @returns The tints, then the shades, then the grayscale row.
 * @throws RangeError when `baseHex` is not a six-digit hex colour.
 */
export function buildShadeSheet(baseHex: string, baseName?: string): readonly ShadeSheetEntry[] {
  readChannels(baseHex);
  const prefix = baseName === undefined || baseName.length === 0 ? '' : `${baseName}, `;
  const entries: ShadeSheetEntry[] = [];
  // Step k of n+1, so the extremes approach white/black without reaching them:
  // pure white and pure black are already in the tray.
  for (let step = SHADE_COUNT_PER_SIDE; step >= 1; step -= 1) {
    entries.push({
      id: `tint-${String(step)}`,
      name: `${prefix}tint ${String(step)}`,
      hex: mixWithWhite(baseHex, step / (SHADE_COUNT_PER_SIDE + 1)),
      role: 'tint',
    });
  }
  for (let step = 1; step <= SHADE_COUNT_PER_SIDE; step += 1) {
    entries.push({
      id: `shade-${String(step)}`,
      name: `${prefix}shade ${String(step)}`,
      hex: mixWithBlack(baseHex, step / (SHADE_COUNT_PER_SIDE + 1)),
      role: 'shade',
    });
  }
  GRAYSCALE_ROW.forEach((hex, index) => {
    entries.push({
      id: `gray-${String(index + 1)}`,
      name: `grey ${String(index + 1)}`,
      hex,
      role: 'gray',
    });
  });
  return entries;
}
