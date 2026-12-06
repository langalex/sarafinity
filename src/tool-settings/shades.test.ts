import { describe, expect, it } from 'vitest';
import { SHADE_COUNT_PER_SIDE, buildShadeSheet, mixWithBlack, mixWithWhite } from './shades.ts';

/** Relative luminance of `#rrggbb`, for the print-safety spot checks below. */
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (channels[0] ?? 0) + 0.7152 * (channels[1] ?? 0) + 0.0722 * (channels[2] ?? 0);
}

/** Reads the three channels of a `#rrggbb` colour. */
function channels(hex: string): readonly [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16),
    Number.parseInt(hex.slice(3, 5), 16),
    Number.parseInt(hex.slice(5, 7), 16),
  ];
}

/** Formats a channel triple as uppercase `#rrggbb`. */
function toHex(rgb: readonly [number, number, number]): string {
  return `#${rgb
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
}

describe('mixing toward white and black', () => {
  it('returns the input unchanged at t = 0', () => {
    expect(mixWithWhite('#2B6CB0', 0)).toBe('#2B6CB0');
    expect(mixWithBlack('#2B6CB0', 0)).toBe('#2B6CB0');
  });

  it('reaches pure white and pure black at t = 1', () => {
    expect(mixWithWhite('#2B6CB0', 1)).toBe('#FFFFFF');
    expect(mixWithBlack('#2B6CB0', 1)).toBe('#000000');
  });

  it('lightens toward white and darkens toward black, monotonically', () => {
    const base = luminance('#2B6CB0');
    let previous = base;
    for (let step = 1; step <= SHADE_COUNT_PER_SIDE; step += 1) {
      const tint = luminance(mixWithWhite('#2B6CB0', step / (SHADE_COUNT_PER_SIDE + 1)));
      expect(tint, `tint ${String(step)} lighter than the last`).toBeGreaterThan(previous);
      previous = tint;
    }
    let previousDark = base;
    for (let step = 1; step <= SHADE_COUNT_PER_SIDE; step += 1) {
      const shade = luminance(mixWithBlack('#2B6CB0', step / (SHADE_COUNT_PER_SIDE + 1)));
      expect(shade, `shade ${String(step)} darker than the last`).toBeLessThan(previousDark);
      previousDark = shade;
    }
  });

  it('rejects a non-hex input rather than producing NaN channels', () => {
    expect(() => mixWithWhite('oops', 0.5)).toThrow(RangeError);
    expect(() => mixWithBlack('#12345', 0.5)).toThrow(RangeError);
  });

  it('rejects a mix factor outside [0, 1]', () => {
    expect(() => mixWithWhite('#2B6CB0', 1.5)).toThrow(RangeError);
    expect(() => mixWithWhite('#2B6CB0', -0.1)).toThrow(RangeError);
  });
});

describe('the shade sheet', () => {
  const sheet = buildShadeSheet('#2B6CB0');

  it('has five tints and five shades, and no grayscale row', () => {
    // Blacks and greys already live in the palette, so the sheet offers only
    // hues derived from the active colour.
    const tints = sheet.filter((entry) => entry.role === 'tint');
    const shades = sheet.filter((entry) => entry.role === 'shade');
    expect(tints).toHaveLength(5);
    expect(shades).toHaveLength(5);
    expect(sheet).toHaveLength(10);
  });

  it('orders tints lightest first so the sheet reads top-down from light to dark', () => {
    const tints = sheet.filter((entry) => entry.role === 'tint');
    const luminances = tints.map((entry) => luminance(entry.hex));
    expect(luminances).toEqual([...luminances].sort((a, b) => b - a));
  });

  it('orders shades lightest first within the darker half', () => {
    const shades = sheet.filter((entry) => entry.role === 'shade');
    const luminances = shades.map((entry) => luminance(entry.hex));
    expect(luminances).toEqual([...luminances].sort((a, b) => b - a));
  });

  it('never repeats the base colour: a sheet entry is always a new colour', () => {
    expect(sheet.some((entry) => entry.hex === '#2B6CB0')).toBe(false);
  });

  it('gives every entry a distinct hex', () => {
    const hexes = new Set(sheet.map((entry) => entry.hex));
    expect(hexes.size).toBe(sheet.length);
  });

  it('stays inside the sRGB gamut and out of hex precision loss', () => {
    // Collect first, assert once: the failure names every bad entry instead of
    // stopping at the first, which is what makes a palette edit debuggable.
    const offenders = sheet
      .filter(
        (entry) => !/^#[0-9A-F]{6}$/.test(entry.hex) || toHex(channels(entry.hex)) !== entry.hex,
      )
      .map((entry) => `${entry.id}:${entry.hex}`);
    expect(
      offenders,
      `entries that do not round-trip through hex: ${offenders.join(', ')}`,
    ).toEqual([]);
  });

  it('rejects a base colour that is not a valid hex', () => {
    expect(() => buildShadeSheet('blue')).toThrow(RangeError);
  });

  it('labels every entry for a screen reader', () => {
    const unlabelled = sheet.filter((entry) => entry.name.length === 0).map((entry) => entry.id);
    expect(unlabelled, `entries with no name: ${unlabelled.join(', ')}`).toEqual([]);
  });
});
