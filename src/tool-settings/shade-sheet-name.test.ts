import { describe, expect, it } from 'vite-plus/test';
import { buildShadeSheet } from './shades.ts';

/**
 * Sheet names carry the base hue's name (M2-12).
 *
 * A screen reader entering the sheet announces each swatch on its own, without
 * the dialog heading to say which hue the sheet belongs to. "tint 3" is then a
 * colour with no name; "Ocean, tint 3" is distinguishable from "Sky, tint 3".
 */

describe('shade-sheet names', () => {
  it('prefixes each tint and shade with the base colour name', () => {
    const sheet = buildShadeSheet('#2B6CB0', 'Ocean');
    const names = sheet.map((entry) => entry.name);
    expect(names[0]).toBe('Ocean, tint 5');
    expect(names[4]).toBe('Ocean, tint 1');
    expect(names[5]).toBe('Ocean, shade 1');
    expect(names[9]).toBe('Ocean, shade 5');
  });

  it('keeps the grayscale row named independently of the base hue', () => {
    // A grey is not "Ocean, grey 3": it is a neutral, and naming it after the
    // active hue would be false.
    const sheet = buildShadeSheet('#2B6CB0', 'Ocean');
    const greys = sheet.filter((entry) => entry.role === 'gray');
    expect(greys[0]?.name).toBe('grey 1');
  });

  it('falls back to the bare role names when no base name is given', () => {
    const sheet = buildShadeSheet('#2B6CB0');
    expect(sheet[0]?.name).toBe('tint 5');
    const traded = buildShadeSheet('#2B6CB0', '');
    expect(traded[0]?.name).toBe('tint 5');
  });

  it('still rejects an invalid base colour', () => {
    expect(() => buildShadeSheet('oops', 'Ocean')).toThrow(RangeError);
  });
});
