import { describe, expect, it } from 'vite-plus/test';
import { DEFAULT_TOOL_SETTINGS } from '../tool-settings/index.ts';
import { CANVAS_BACKGROUND } from './scene-rasterizer.ts';

/**
 * The document surface is a correctness requirement, not a theme (ADR 0007).
 *
 * Plan §7.6 fixes the default ink at Black `#1A1A1A` and promises "a kid can draw
 * without touching anything but the canvas". That promise only holds if the paper
 * contrasts with the default ink — the bug this locks out is a near-black canvas
 * on which the first stroke is committed but invisible.
 */

/** WCAG relative luminance of an `#rrggbb` colour. */
function relativeLuminance(hex: string): number {
  const channel = (offset: number): number => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG contrast ratio between two `#rrggbb` colours. */
function contrast(a: string, b: string): number {
  const lighter = Math.max(relativeLuminance(a), relativeLuminance(b));
  const darker = Math.min(relativeLuminance(a), relativeLuminance(b));
  return (lighter + 0.05) / (darker + 0.05);
}

describe('the document paper', () => {
  it('gives the default ink strong contrast, so the first stroke is visible', () => {
    // AA large text is 3:1; committed ink at the pen's default width is thinner
    // than that, so require the stricter 7:1 body-text bar instead.
    expect(contrast(CANVAS_BACKGROUND, DEFAULT_TOOL_SETTINGS.pen.colorHex)).toBeGreaterThanOrEqual(
      7,
    );
  });
});
