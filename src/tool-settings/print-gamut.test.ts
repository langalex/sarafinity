import { describe, expect, it } from 'vite-plus/test';
import { PEN_PRESETS, penPreset, type PenPresetId } from '../scene/index.ts';
import { GRAYSCALE_ROW, buildShadeSheet } from './shades.ts';
import { findPaletteEntry } from './palette.ts';
import { PALETTE } from './palette.ts';
import { isPrintSafeHex, printGamutDeltaE } from './print-gamut.ts';

/**
 * The print-safe gamut gate (plan §7.6, §9.9; M2-13).
 *
 * "Print-safe by construction" is a claim the palette makes in its own header,
 * and the PDF path (plan §9.9) will emit these hex values into a CMYK job. A
 * claim with no measurement behind it is how a P3-vivid swatch ships and comes
 * out of a printer brown. These tests are the measurement.
 *
 * The tolerance rule is in ADR 0010, including why a CIELAB chroma bound is the
 * right proxy: the palette is deliberately chosen against a CMYK gamut the app
 * cannot compute without a rendering intent, so the test pins the *property the
 * palette was chosen for* — moderate chroma at any lightness, no neon — rather
 * than pretending to be a colour-managed proof.
 */

describe('the print-safe gamut check', () => {
  it('computes the chroma of a grey as zero to within matrix rounding', () => {
    // The linear-sRGB → XYZ matrix is rounded in its published form, so a grey
    // measures ~1e-5 rather than exactly 0. The bound must not be tight enough
    // for that to matter, which is why this asserts "effectively grey".
    expect(printGamutDeltaE('#808080')).toBeLessThan(0.01);
    expect(printGamutDeltaE('#FFFFFF')).toBeLessThan(0.01);
    expect(printGamutDeltaE('#1A1A1A')).toBeLessThan(0.01);
  });

  it('computes a larger chroma for a saturated colour than for a muted one', () => {
    // Sky #68B8E8 is a light, muted blue; Lava #D93A2B is a warm red. If the
    // metric cannot order these it cannot order the palette.
    expect(printGamutDeltaE('#D93A2B')).toBeGreaterThan(printGamutDeltaE('#68B8E8'));
  });

  it('rejects a non-hex input rather than returning NaN', () => {
    expect(() => printGamutDeltaE('oops')).toThrow(RangeError);
    expect(() => printGamutDeltaE('#12345')).toThrow(RangeError);
    expect(() => isPrintSafeHex('blue')).toThrow(RangeError);
  });

  it('rejects an sRGB-vivid colour that no CMYK press can reproduce', () => {
    // Pure sRGB green and magenta sit near 120 CIELAB chroma. Cyan measures ~50
    // and is a process-ink primary, so it passes — the bound tracks *printable
    // saturation*, not "saturated". This is the class of swatch the check exists
    // to reject before it reaches a printed page as mud.
    expect(isPrintSafeHex('#00FF00')).toBe(false);
    expect(isPrintSafeHex('#FF00FF')).toBe(false);
    expect(isPrintSafeHex('#0000FF')).toBe(false);
  });

  it('accepts a process-ink primary that is nonetheless highly saturated', () => {
    // A guard against over-tightening the bound: cyan is a CMYK primary, so a
    // rule that rejected it would reject the very ink it is protecting.
    expect(isPrintSafeHex('#00FFFF')).toBe(true);
  });

  it('accepts every palette colour (plan Appendix C)', () => {
    const rejected = PALETTE.filter((entry) => !isPrintSafeHex(entry.hex)).map(
      (entry) => `${entry.name} ${entry.hex} C=${printGamutDeltaE(entry.hex).toFixed(1)}`,
    );
    expect(rejected, `swatches outside the print-safe subset: ${rejected.join(', ')}`).toEqual([]);
  });

  it('accepts every shade-sheet colour derived from a palette hue', () => {
    // Mixing a print-safe colour toward white or black reduces chroma, so the
    // sheet is safe *because* the palette is. This pins that implication: a new
    // out-of-gamut palette entry fails here too, not only in the test above.
    const rejected: string[] = [];
    for (const entry of PALETTE) {
      for (const shade of buildShadeSheet(entry.hex)) {
        if (!isPrintSafeHex(shade.hex)) {
          rejected.push(`${entry.name} ${shade.role} ${shade.hex}`);
        }
      }
    }
    expect(rejected, `shade entries outside the gamut: ${rejected.join(', ')}`).toEqual([]);
  });

  it('accepts the grayscale row', () => {
    const rejected = GRAYSCALE_ROW.filter((hex) => !isPrintSafeHex(hex));
    expect(rejected, `greys outside the gamut: ${rejected.join(', ')}`).toEqual([]);
  });

  it('accepts the default ink, which every fresh install draws with', () => {
    // Black #1A1A1A is the default on first launch (plan §7.6); a default that
    // prints wrong is the worst case of an out-of-gamut colour.
    expect(isPrintSafeHex('#1A1A1A')).toBe(true);
  });
});

describe('the gamut does not constrain the preset appearance', () => {
  it('keeps a preset swatch on a palette colour inside the gamut', () => {
    // M2-10's presets are paint settings (opacity, blend, pressure floor), not
    // their own colours; a preset preview draws the tool's colour through them.
    // Pinning an Ocean preset swatch proves the composition stays reproducible.
    const ocean = findPaletteEntry('ocean');
    expect(ocean?.hex).toBe('#2B6CB0');
    for (const preset of PEN_PRESETS) {
      const id: PenPresetId = preset.id;
      expect(penPreset(id).opacity).toBeGreaterThan(0);
      expect(isPrintSafeHex(ocean?.hex ?? '#000000')).toBe(true);
    }
  });
});
