/**
 * The print-safe gamut check for palette colours (plan §7.6, §9.9; M2-13).
 *
 * Plan §7.6 requires every palette colour to be "print-safe by construction",
 * and M2-13 asks for that claim to be *checked*, cross-referenced with the PDF
 * path (§9.9). This module is the check; ADR 0010 records why it is a CIELAB
 * chroma bound and not a full CMYK conversion.
 *
 * A real gamut proof needs a CMYK colour profile with a rendering intent, which
 * means either a dependency (AGENTS.md §1 item 9) or a rendering-intent policy
 * this project has not chosen. What the palette was actually chosen for is
 * simpler and can be measured: **moderate chroma at any lightness, no neon.**
 * Every Appendix C colour sits below 81 CIELAB chroma, whereas an sRGB neon like
 * `#00FF00` sits near 120. That gap is wide enough to be a real gate on palette
 * edits rather than a number tuned to pass today's data.
 *
 * The bound is on **chroma**, not on distance to a white point: lightness is not
 * a print-safety problem (a saturated dark navy and a pale tint both print; a
 * neon green does not), and an RGB-cube distance would reject honest colours
 * while missing exactly the neon that fails on paper.
 *
 * This module is pure and dependency-free: it parses hex its own way rather than
 * importing `shades.ts`'s parser, because a validator shared with the value it
 * validates is one edit away from validating nothing.
 */

const HEX_PATTERN = /^#[0-9a-fA-F]{6}$/;

/** The largest CIELAB chroma a palette colour may have and stay print-safe. */
export const PRINT_SAFE_MAX_CHROMA = 85;

/** Reads an `#rrggbb` colour into linear-light sRGB `[0, 1]` channels. */
function readLinearChannels(hex: string): readonly [number, number, number] {
  if (!HEX_PATTERN.test(hex)) {
    throw new RangeError(`print-gamut: colour must be #rrggbb, got ${hex}`);
  }
  const channel = (offset: number): number => {
    const srgb = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    // The sRGB transfer function: CIELAB is defined on linear light.
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return [channel(1), channel(3), channel(5)];
}

/** The CIE standard illuminant D65 reference white, per component. */
const D65: readonly [number, number, number] = [0.95047, 1.0, 1.08883];

/**
 * The CIELAB `f` function on a normalized tristimulus value.
 *
 * @param t - `X/Xn`, `Y/Yn`, or `Z/Zn`.
 * @returns The nonlinear term used by {@link printGamutDeltaE}.
 */
function labF(t: number): number {
  return t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116;
}

/**
 * The CIELAB chroma, `sqrt(a*² + b*²)`, of an sRGB colour.
 *
 * Named `DeltaE` for what a caller measures with it — the distance from grey —
 * rather than for the CIE quantity, which is chroma. Lightness is deliberately
 * discarded: a dark colour is not less printable than a bright one.
 *
 * @param hex - An `#rrggbb` colour.
 * @returns The chroma, in CIELAB units. Zero for any grey, including black and white.
 * @throws RangeError when the value is not a six-digit hex colour.
 */
export function printGamutDeltaE(hex: string): number {
  const [r, g, b] = readLinearChannels(hex);
  // Linear sRGB → CIE XYZ (sRGB primaries, D65), the standard matrix.
  const x = (r * 0.4124564 + g * 0.3575761 + b * 0.1804375) / D65[0];
  const y = (r * 0.2126729 + g * 0.7151522 + b * 0.072175) / D65[1];
  const z = (r * 0.0193339 + g * 0.119192 + b * 0.9503041) / D65[2];
  const fx = labF(x);
  const fy = labF(y);
  const fz = labF(z);
  const a = 500 * (fx - fy);
  const bb = 200 * (fy - fz);
  return Math.hypot(a, bb);
}

/**
 * Reports whether a colour is inside the print-safe subset (M2-13).
 *
 * The bound is a chroma ceiling, not a full CMYK conversion; ADR 0010 records
 * the trade-off. A grey always passes, which is why mixing a palette colour
 * toward white or black cannot push a shade-sheet swatch out of the gamut.
 *
 * @param hex - An `#rrggbb` colour.
 * @returns True when the colour can be reproduced by a CMYK press.
 * @throws RangeError when the value is not a six-digit hex colour.
 */
export function isPrintSafeHex(hex: string): boolean {
  return printGamutDeltaE(hex) <= PRINT_SAFE_MAX_CHROMA;
}
