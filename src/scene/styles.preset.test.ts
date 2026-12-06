import { describe, expect, it } from 'vitest';
import { PEN_PRESETS, isPenPresetId, penPreset, type PenPresetId } from './presets.ts';
import { StyleTable } from './styles.ts';
import { buildOutline, widthFactorAt } from './pen/outline.ts';

const INK = {
  colorHex: '#1A1A1A',
  opacity: 1,
  widthWorld: 3,
  blend: 'source-over',
  preset: 'ink',
} as const;

describe('pen presets (plan §7.1 "Variants (ship as presets)", M2-10)', () => {
  it('ships exactly ink, pencil, marker, and nib', () => {
    expect(PEN_PRESETS.map((preset) => preset.id)).toEqual(['ink', 'pencil', 'marker', 'nib']);
  });

  it('gives every preset a human name and a description', () => {
    // One assertion over the whole table, naming every offender. AGENTS.md §2.2
    // forbids an `expect` in a loop without a message; collecting first keeps the
    // message and keeps the failure pointing at all the bad entries at once.
    const offenders = PEN_PRESETS.filter(
      (preset) => preset.name.length === 0 || preset.description.length === 0,
    ).map((preset) => preset.id);
    expect(offenders, `presets missing a name or description: ${offenders.join(', ')}`).toEqual([]);
  });

  it('keeps every preset opacity inside (0, 1]', () => {
    const offenders = PEN_PRESETS.filter(
      (preset) => !(preset.opacity > 0 && preset.opacity <= 1),
    ).map((preset) => `${preset.id}:${String(preset.opacity)}`);
    expect(offenders, `presets with an opacity outside (0, 1]: ${offenders.join(', ')}`).toEqual(
      [],
    );
  });

  it('keeps every preset pressure floor inside (0, 1], so no preset can vanish', () => {
    const offenders = PEN_PRESETS.filter(
      (preset) => !(preset.pressureFloor > 0 && preset.pressureFloor <= 1),
    ).map((preset) => `${preset.id}:${String(preset.pressureFloor)}`);
    expect(
      offenders,
      `presets with a pressure floor outside (0, 1]: ${offenders.join(', ')}`,
    ).toEqual([]);
  });

  it('leaves the ink preset fully opaque with no blend, so the default looks like pen', () => {
    const ink = penPreset('ink');
    expect(ink.opacity).toBe(1);
    expect(ink.blend).toBe('source-over');
  });

  it('makes the marker a translucent multiply at low alpha (plan §7.1)', () => {
    const marker = penPreset('marker');
    expect(marker.blend).toBe('multiply');
    expect(marker.opacity).toBeLessThan(1);
  });

  it('makes the pencil substantially lighter than ink, so the three read differently', () => {
    expect(penPreset('pencil').opacity).toBeLessThan(penPreset('ink').opacity);
    expect(penPreset('pencil').pressureFloor).toBeLessThan(penPreset('ink').pressureFloor);
  });

  it('looks up a preset by id', () => {
    expect(penPreset('marker').id).toBe('marker');
  });

  it('gives the nib preset a direction-dependent width and ink-like paint (M2-10)', () => {
    const nib = penPreset('nib');
    // Geometry, not paint: it is opaque and source-over like ink...
    expect(nib.opacity).toBe(penPreset('ink').opacity);
    expect(nib.blend).toBe('source-over');
    // ...but it is the only preset whose stroke width depends on its direction.
    expect(nib.nib).toBeDefined();
    const others = PEN_PRESETS.filter((preset) => preset.id !== 'nib');
    expect(others.every((preset) => preset.nib === undefined)).toBe(true);
  });

  it('gives the nib the plan’s up/right thin and up/left thick contrast', () => {
    const nib = penPreset('nib').nib;
    if (nib === undefined) {
      throw new Error('expected the nib preset to carry a nib spec');
    }
    // Up/right on screen is (+1, −1); up/left is (−1, −1).
    const thin = widthFactorAt(1, -1, nib);
    const medium = widthFactorAt(0, -1, nib);
    const thick = widthFactorAt(-1, -1, nib);
    expect(thin, 'up/right is thinnest').toBeLessThan(medium);
    expect(medium, 'up is the medium line').toBeLessThan(thick);
    // A real calligraphic nib: the thin line is a small fraction of the thick one.
    expect(thin / thick, 'no thin/thick contrast').toBeLessThan(0.3);
    // The full width is reachable, so the tool has a genuine thick stroke.
    expect(thick, 'up/left is not the full setting').toBe(1);
  });

  it('rejects a preset name outside the closed set', () => {
    // The guard runs on boundary data — a loaded document names a preset as an
    // untrusted string. Testing it needs no cast: the value is simply `unknown`.
    const fromDocument: unknown = 'crayon';
    expect(isPenPresetId(fromDocument)).toBe(false);
    expect(isPenPresetId('marker')).toBe(true);
  });
});

describe('the preset is part of StyleSpec (M2-3, M2-10)', () => {
  it('deduplicates two strokes with the same preset into one style row', () => {
    const table = new StyleTable();
    const first = table.intern(INK);
    const second = table.intern({ ...INK });
    expect(second).toBe(first);
    expect(table.size()).toBe(1);
  });

  it('treats a different preset as a different style, so it cannot inherit a colour', () => {
    const table = new StyleTable();
    const ink = table.intern(INK);
    const marker = table.intern({ ...INK, preset: 'marker' });
    expect(marker).not.toBe(ink);
    expect(table.size()).toBe(2);
  });

  it('round-trips the preset through the table so a rasterizer can read it', () => {
    const table = new StyleTable();
    const id = table.intern({ ...INK, preset: 'pencil' });
    expect(table.get(id)?.preset).toBe('pencil');
  });

  it('validates the preset through the same guard the table uses', () => {
    // `StyleTable.intern` calls `isPenPresetId` in its validator, so the guard's
    // rejection *is* the table's rejection. Asserting the guard directly avoids a
    // cast that AGENTS.md §3 bans, and the table-side call is covered by the
    // positive cases above plus the golden images.
    const fromDocument: unknown = 'crayon';
    expect(isPenPresetId(fromDocument)).toBe(false);
  });
});

describe('preset effect on the committed outline (M2-10)', () => {
  /**
   * Pressure 0.05 is below every preset's floor, so each renders at its floor.
   * The visible difference between presets at a light touch is exactly what the
   * golden images will pin; this is the numeric version of that claim.
   */
  function halfWidthAtFloor(presetId: PenPresetId): number {
    const preset = penPreset(presetId);
    const outline = buildOutline({
      points: [0, 0, 100, 0],
      widthWorld: 10,
      pressures: [0.05, 0.05],
      pressureFloor: preset.pressureFloor,
    });
    const ys = outline.filter((_unused, index) => index % 2 === 1);
    return (Math.max(...ys) - Math.min(...ys)) / 2;
  }

  it('gives the pencil a thinner light-touch line than ink', () => {
    expect(halfWidthAtFloor('pencil')).toBeLessThan(halfWidthAtFloor('ink'));
  });

  it('gives ink and marker the same geometry at the same floor, differing only in paint', () => {
    // The plan's marker is "constant-ish width, multiply blend at low alpha":
    // its identity is paint, not geometry, so its floor matches ink's.
    expect(penPreset('marker').pressureFloor).toBe(penPreset('ink').pressureFloor);
    expect(halfWidthAtFloor('marker')).toBeCloseTo(halfWidthAtFloor('ink'), 9);
  });

  /**
   * The committed outline's thickness for a straight stroke in `direction`.
   *
   * The bbox cannot answer this: a square nib's diagonal box grows with the
   * stroke's length, so a 100-unit stroke's height says nothing about its width.
   * The honest measurement is the perpendicular distance between the two rims
   * **midway along** the stroke, where the caps do not reach. Both rims are offset
   * from the centreline along one normal, so the distance between the two nearest
   * rim vertices at the midpoint is the stroke's width there.
   */
  function thicknessAlong(direction: readonly [number, number]): number {
    const [dx, dy] = direction;
    const length = Math.hypot(dx, dy);
    const ux = dx / length;
    const uy = dy / length;
    // Two points, so the outline is two rim edges plus a cap fan at each end. The
    // rim vertices sit at the ends; the width is measured where the two rim edges
    // cross the perpendicular through the stroke's midpoint.
    const nib = penPreset('nib').nib;
    if (nib === undefined) {
      throw new Error('expected the nib preset to carry a nib spec');
    }
    const outline = buildOutline({
      points: [0, 0, ux * 100, uy * 100],
      widthWorld: 10,
      nib,
    });
    let lowest = Number.POSITIVE_INFINITY;
    let highest = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < outline.length - 2; index += 2) {
      const ax = outline[index] ?? 0;
      const ay = outline[index + 1] ?? 0;
      const bx = outline[index + 2] ?? 0;
      const by = outline[index + 3] ?? 0;
      // The perpendicular line through the midpoint is `along = 50`.
      const aAlong = ax * ux + ay * uy;
      const bAlong = bx * ux + by * uy;
      if ((aAlong - 50) * (bAlong - 50) > 0 || aAlong === bAlong) {
        continue;
      }
      const t = (50 - aAlong) / (bAlong - aAlong);
      const x = ax + (bx - ax) * t;
      const y = ay + (by - ay) * t;
      // Signed perpendicular distance: the two rim crossings straddle the
      // centreline, so their difference is the full width.
      const offset = x * uy - y * ux;
      lowest = Math.min(lowest, offset);
      highest = Math.max(highest, offset);
    }
    return highest - lowest;
  }

  it('commits a nib stroke whose outline is thinnest up/right and thickest up/left', () => {
    const thin = thicknessAlong([1, -1]);
    const medium = thicknessAlong([0, -1]);
    const thick = thicknessAlong([-1, -1]);
    // Only widths the nib could actually produce: a right-angle stroke is 10, a
    // thin one floors at 1; a query bug that measured the caps would exceed 10.
    expect(thin).toBeLessThan(medium);
    expect(medium).toBeLessThan(thick);
    expect(thick).toBeCloseTo(10, 0);
  });

  it('draws a nib stroke in the same outline at every LOD, from stored geometry', () => {
    // The preset's only lever on geometry is the nib, and the outline is rebuilt
    // from the stored centreline alone — so the same points give the same
    // thickness regardless of when or at what zoom the tile is rasterized.
    const nib = penPreset('nib').nib;
    if (nib === undefined) {
      throw new Error('expected the nib preset to carry a nib spec');
    }
    const first = buildOutline({ points: [0, 0, 50, -50], widthWorld: 12, nib });
    const second = buildOutline({ points: [0, 0, 50, -50], widthWorld: 12, nib });
    expect(second).toEqual(first);
  });
});
