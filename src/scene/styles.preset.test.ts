import { describe, expect, it } from 'vitest';
import { PEN_PRESETS, isPenPresetId, penPreset, type PenPresetId } from './presets.ts';
import { StyleTable } from './styles.ts';
import { buildOutline } from './pen/outline.ts';

const INK = {
  colorHex: '#1A1A1A',
  opacity: 1,
  widthWorld: 3,
  blend: 'source-over',
  preset: 'ink',
} as const;

describe('pen presets (plan §7.1 "Variants (ship as presets)", M2-10)', () => {
  it('ships exactly ink, pencil, and marker', () => {
    expect(PEN_PRESETS.map((preset) => preset.id)).toEqual(['ink', 'pencil', 'marker']);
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
});
