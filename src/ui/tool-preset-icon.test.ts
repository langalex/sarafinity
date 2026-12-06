import { describe, expect, it } from 'vite-plus/test';
import { PEN_PRESETS, type PenPresetId } from '../scene/index.ts';
import { ICON_PX, ICON_VIEW_BOX, hasPresetIcon, presetIconMarkup } from './tool-preset-icon.ts';

/**
 * The preset buttons show a glyph instead of a word (M2-14). The glyphs are
 * vendored third-party icons (`icons/`, ADR 0020), so these tests pin three
 * things: the accessibility contract (decoration, named by the button), that the
 * vendored artwork is faithfully reproduced (no path was dropped in transcription),
 * and that both icon families — Lucide's stroked 24-grid and Phosphor's filled
 * 256-grid — are normalised into the same render path.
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
    const markup = PRESET_IDS.map((id) => presetIconMarkup(id, {}).markup);
    expect(new Set(markup).size).toBe(PRESET_IDS.length);
  });

  it('paints the nib glyph in the caller’s colour as a fill, since it is a solid nib', () => {
    // Phosphor's pen-nib is a filled silhouette, so colour goes on `fill`; a
    // stroked glyph would need `stroke`. The normaliser must pick the right one
    // or the nib renders as a hollow outline or not at all.
    expect(presetIconMarkup('nib', { color: '#ff8800' }).markup).toContain('fill="#ff8800"');
  });

  it('paints the stroked glyphs in the caller’s colour on their stroke', () => {
    expect(presetIconMarkup('marker', { color: '#ff8800' }).markup).toContain('stroke="#ff8800"');
  });

  it('defaults to currentColor, so the glyph tracks the button’s pressed-state colour', () => {
    expect(presetIconMarkup('marker', {}).markup).toContain('stroke="currentColor"');
    expect(presetIconMarkup('nib', {}).markup).toContain('fill="currentColor"');
  });

  it('renders every glyph in the same 24×24 box at a fixed size, whatever its source', () => {
    // The nib comes from a 256-grid and the rest from a 24-grid; the button must
    // not care. Both are scaled into the one box the CSS centres.
    expect(ICON_VIEW_BOX).toBe('0 0 24 24');
    for (const id of PRESET_IDS) {
      const { markup } = presetIconMarkup(id, {});
      expect(markup, `${id} has the wrong view box`).toContain('viewBox="0 0 24 24"');
      expect(markup, `${id} has the wrong width`).toContain(`width="${String(ICON_PX)}"`);
      expect(markup, `${id} has the wrong height`).toContain(`height="${String(ICON_PX)}"`);
    }
  });

  it('reproduces every path of the vendored artwork', () => {
    // Transcription guard: the vendored files are the source of truth, and each
    // one's path count is small and stable. A dropped `<path>` would still look
    // like an icon, so the count is asserted per preset.
    const expectedPathCounts: Readonly<Record<PenPresetId, number>> = {
      ink: 1,
      pencil: 2,
      marker: 2,
      nib: 1,
    };
    for (const id of PRESET_IDS) {
      const paths = presetIconMarkup(id, {}).markup.match(/<path /g) ?? [];
      expect(paths.length, `${id} lost a path in transcription`).toBe(expectedPathCounts[id]);
    }
  });
});
