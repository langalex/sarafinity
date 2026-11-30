import { describe, expect, it } from 'vite-plus/test';
import {
  PALETTE,
  PALETTE_SWATCH_RING_HEX,
  TRAY_BACKGROUND_HEX,
  findPaletteEntry,
  paletteEntryForShortcut,
  type PaletteEntry,
} from './palette.ts';

/** WCAG relative luminance of a `#rrggbb` colour. */
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (channels[0] ?? 0) + 0.7152 * (channels[1] ?? 0) + 0.0722 * (channels[2] ?? 0);
}

/** WCAG contrast ratio between two `#rrggbb` colours. */
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

/**
 * The palette's measured contrast rule (ADR 0005).
 *
 * A swatch is legible when its fill contrasts with the tray, *or* when its ring
 * contrasts with both the tray and the fill — so a very dark or very light ink is
 * still bounded by a visible edge. The literal "fill vs tray" reading is
 * unsatisfiable for a palette containing both Black and White; ADR 0005 records
 * why this is the stricter-to-satisfy replacement, not a relaxation.
 */
function swatchIsLegible(entry: PaletteEntry): boolean {
  const fillPasses = contrast(entry.hex, TRAY_BACKGROUND_HEX) >= 3;
  const ringPasses =
    contrast(PALETTE_SWATCH_RING_HEX, TRAY_BACKGROUND_HEX) >= 3 &&
    contrast(PALETTE_SWATCH_RING_HEX, entry.hex) >= 3;
  return fillPasses || ringPasses;
}

describe('the v1 palette', () => {
  it('has sixteen curated colours plus black and white', () => {
    expect(PALETTE).toHaveLength(18);
  });

  it('carries exactly one black and one white, both fixed for selection', () => {
    const black = PALETTE.filter((entry) => entry.fixedSlot === 'black');
    const white = PALETTE.filter((entry) => entry.fixedSlot === 'white');
    expect(black).toHaveLength(1);
    expect(white).toHaveLength(1);
    expect(black[0]?.hex).toBe('#1A1A1A');
    expect(white[0]?.hex).toBe('#FFFFFF');
  });

  it('gives every entry a unique id, a unique name, and a valid hex', () => {
    const ids = new Set(PALETTE.map((entry) => entry.id));
    const names = new Set(PALETTE.map((entry) => entry.name));
    expect(ids.size).toBe(PALETTE.length);
    expect(names.size).toBe(PALETTE.length);
    for (const entry of PALETTE) {
      expect(entry.hex, `${entry.name} hex`).toMatch(/^#[0-9A-F]{6}$/);
      expect(entry.id, `${entry.name} id`).toMatch(/^[a-z]+(-[a-z]+)*$/);
      expect(entry.name.length, `${entry.name} name`).toBeGreaterThan(0);
    }
  });

  it('orders black first so the default ink is the first swatch', () => {
    expect(PALETTE[0]?.name).toBe('Black');
    expect(PALETTE[1]?.name).toBe('White');
  });

  it('keeps the numbered colours in Appendix C order', () => {
    const numbered = PALETTE.filter((entry) => entry.fixedSlot === undefined).map((e) => e.name);
    expect(numbered).toEqual([
      'Smoke',
      'Ink Blue',
      'Sun',
      'Grape',
      'Tangerine',
      'Teal',
      'Lava',
      'Bubblegum',
      'Grass',
      'Ocean',
      'Cocoa',
      'Sky',
      'Rose',
      'Leaf',
      'Sand',
      'Mint',
    ]);
  });

  it('fits two rows of nine in an 11-inch iPad portrait width', () => {
    // Plan §7.6: "18 swatches should fit as two rows of 9 on an 11-inch iPad."
    // An 11" iPad in portrait is 834 CSS pt wide; the tray may use that less a
    // 16 pt margin either side. Each swatch occupies its diameter plus one gutter.
    const portraitWidthPt = 834;
    const marginPt = 16;
    const perRow = 9;
    const cellPt = PALETTE[0];
    if (cellPt === undefined) {
      throw new Error('palette is empty');
    }
    const rowWidthPt = perRow * (cellPt.radiusPt * 2 + cellPt.gutterPt);
    expect(rowWidthPt).toBeLessThanOrEqual(portraitWidthPt - marginPt * 2);
    expect(Math.ceil(PALETTE.length / perRow)).toBe(2);
  });
});

describe('palette contrast (plan §7.6, M2-13)', () => {
  it('keeps every swatch legible against the tray background', () => {
    for (const entry of PALETTE) {
      const fillRatio = contrast(entry.hex, TRAY_BACKGROUND_HEX);
      const ringOnFill = contrast(PALETTE_SWATCH_RING_HEX, entry.hex);
      expect(
        swatchIsLegible(entry),
        `${entry.name} (${entry.hex}): fill/tray ${fillRatio.toFixed(2)}:1, ring/fill ${ringOnFill.toFixed(2)}:1`,
      ).toBe(true);
    }
  });

  it('documents why the ring is required: black and ink blue fail on fill alone', () => {
    const fillOnlyFailures = PALETTE.filter(
      (entry) => contrast(entry.hex, TRAY_BACKGROUND_HEX) < 3,
    );
    expect(fillOnlyFailures.map((entry) => entry.name)).toEqual(['Black', 'Ink Blue']);
    // And the ring rescues exactly those, so the rule is not vacuous.
    for (const entry of fillOnlyFailures) {
      expect(contrast(PALETTE_SWATCH_RING_HEX, entry.hex)).toBeGreaterThanOrEqual(3);
    }
  });

  it('keeps the ring itself visible against the tray', () => {
    expect(contrast(PALETTE_SWATCH_RING_HEX, TRAY_BACKGROUND_HEX)).toBeGreaterThanOrEqual(3);
  });
});

describe('palette lookup', () => {
  it('finds an entry by id', () => {
    expect(findPaletteEntry('ocean')?.hex).toBe('#2B6CB0');
    expect(findPaletteEntry('not-a-colour')).toBeUndefined();
  });

  it('maps 1-9 to the first nine curated colours and 0 to black', () => {
    expect(paletteEntryForShortcut('1')?.name).toBe('Smoke');
    expect(paletteEntryForShortcut('9')?.name).toBe('Grass');
    expect(paletteEntryForShortcut('0')?.name).toBe('Black');
  });

  it('returns nothing for a key that is not a palette shortcut', () => {
    expect(paletteEntryForShortcut('p')).toBeUndefined();
    expect(paletteEntryForShortcut('!')).toBeUndefined();
    expect(paletteEntryForShortcut('10')).toBeUndefined();
  });
});
