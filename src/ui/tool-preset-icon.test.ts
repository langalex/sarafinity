import { describe, expect, it } from 'vite-plus/test';
import { PEN_PRESETS, type PenPresetId } from '../scene/index.ts';
import { ICON_VIEW_BOX, hasPresetIcon, presetIconMarkup } from './tool-preset-icon.ts';

/**
 * The preset buttons show a glyph instead of a word (M2-14). The accessibility
 * contract is what these tests pin: a glyph is decoration, the button's accessible
 * name comes from its `aria-label`, and the selected state is still `aria-pressed`
 * — never colour or a shape alone (plan §7.6, AGENTS.md §15).
 */

const PRESET_IDS: readonly PenPresetId[] = ['ink', 'pencil', 'marker', 'nib'];

describe('presetIconMarkup', () => {
  it('draws one SVG glyph for every shipped preset', () => {
    const offenders = PEN_PRESETS.filter((preset) => !hasPresetIcon(preset.id)).map(
      (preset) => preset.id,
    );
    expect(offenders, `presets without an icon: ${offenders.join(', ')}`).toEqual([]);
  });

  it('marks the glyph decorative so a screen reader reads the button name, not the path', () => {
    for (const id of PRESET_IDS) {
      const icon = presetIconMarkup(id, {});
      expect(icon.ariaHidden, `${id} icon is not hidden from assistive tech`).toBe('true');
      expect(icon.markup, `${id} icon is focusable`).toContain('focusable="false"');
      expect(icon.markup, `${id} icon carries its own title`).not.toContain('<title');
    }
  });

  it('draws each preset with a distinct glyph, so no two buttons look identical', () => {
    // A glyph per preset is the whole point of the change; two buttons sharing an
    // outline would be a copy-paste defect the e2e screenshot would also catch.
    const markup = PRESET_IDS.map((id) => presetIconMarkup(id, {}).markup);
    expect(new Set(markup).size).toBe(PRESET_IDS.length);
  });

  it('takes its stroke colour from the caller, so the glyph follows the bar’s palette', () => {
    expect(presetIconMarkup('nib', { color: '#ff8800' }).markup).toContain('stroke="#ff8800"');
  });

  it('defaults to currentColor, so the glyph tracks the button’s pressed-state colour', () => {
    expect(presetIconMarkup('marker', {}).markup).toContain('stroke="currentColor"');
  });

  it('uses a 24×24 box at a fixed size so a 48 pt button can centre it', () => {
    const { markup } = presetIconMarkup('marker', {});
    expect(ICON_VIEW_BOX).toBe('0 0 24 24');
    expect(markup).toContain('width="24"');
    expect(markup).toContain('height="24"');
    expect(markup).toContain('viewBox="0 0 24 24"');
  });

  it('draws the nib glyph with two visibly different stroke widths, thin and thick', () => {
    const widths = [...presetIconMarkup('nib', {}).markup.matchAll(/stroke-width="([\d.]+)"/g)].map(
      (match) => Number(match[1]),
    );
    expect(Math.max(...widths)).toBeGreaterThan(2 * Math.min(...widths));
  });

  it('carries stroke and size as presentation attributes, not CSS', () => {
    // CSS from a stylesheet outranks presentation attributes (`stroke="…"` on the
    // element), and a glyph that relies on them renders invisible under any
    // `svg { stroke: none }` reset. Presentation attributes are the element's
    // *own* CSS and sit above inherited values, so they survive a reset either
    // way — this pins that the glyph is authored that way.
    for (const id of PRESET_IDS) {
      const { markup } = presetIconMarkup(id, {});
      expect(markup, `${id} glyph is not 24 px`).toContain('width="24"');
      for (const match of markup.matchAll(/<path [^>]*>/g)) {
        const tag = match[0];
        expect(tag, `${id} path has no stroke size`).toMatch(/stroke-width="[\d.]+"/);
        expect(tag, `${id} path has no stroke colour`).toContain('stroke="');
      }
    }
  });
});
