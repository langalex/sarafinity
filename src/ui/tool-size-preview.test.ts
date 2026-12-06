import { describe, expect, it } from 'vite-plus/test';
import { MAX_WIDTH_PX, MIN_WIDTH_PX, type ToolSettings } from '../tool-settings/index.ts';
import { previewSpec } from './tool-size-preview.ts';

/** Settings for the active tool; only the fields the preview reads matter. */
function settings(overrides: Partial<ToolSettings> = {}): ToolSettings {
  return {
    colorHex: overrides.colorHex ?? '#1A1A1A',
    widthPx: overrides.widthPx ?? 3,
    opacity: overrides.opacity ?? 1,
    preset: overrides.preset ?? 'ink',
  };
}

describe('previewSpec', () => {
  it('draws the tool’s exact width once it is a whole pixel', () => {
    expect(previewSpec(settings({ widthPx: 12 })).diameterPx).toBe(12);
    expect(previewSpec(settings({ widthPx: MAX_WIDTH_PX })).diameterPx).toBe(MAX_WIDTH_PX);
  });

  it('draws a hairline at its true width rather than a larger stand-in', () => {
    // The circle must be the mark the tool will paint, so a 0.5 px setting is a
    // 0.5 px disc. The bar's 1 px ring keeps even that dot visible.
    expect(previewSpec(settings({ widthPx: MIN_WIDTH_PX })).diameterPx).toBe(MIN_WIDTH_PX);
  });

  it('caps the preview at the largest setting, so the bar cannot grow unbounded', () => {
    expect(previewSpec(settings({ widthPx: MAX_WIDTH_PX + 200 })).diameterPx).toBe(MAX_WIDTH_PX);
  });

  it('falls back to the minimum for a non-finite width', () => {
    expect(previewSpec(settings({ widthPx: Number.NaN })).diameterPx).toBe(MIN_WIDTH_PX);
  });

  it('paints with the stored opacity, not the preset’s default', () => {
    // Settings persisted by an older build can carry a tuned opacity, and the
    // style resolver paints with exactly that value. Reading the preset instead
    // would show an opaque circle over translucent ink.
    expect(previewSpec(settings({ preset: 'ink', opacity: 0.2 })).opacity).toBe(0.2);
  });

  it('uses the tool’s colour', () => {
    expect(previewSpec(settings({ colorHex: '#2B6CB0' })).colorHex).toBe('#2B6CB0');
  });
});
