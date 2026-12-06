import { describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/index.ts';
import type { StyleSpec } from '../scene/index.ts';
import { clearOverlay, drawOverlayStroke, type OverlayContext } from './overlay-stroke.ts';

const camera: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 2,
  viewportWidthPx: 1000,
  viewportHeightPx: 800,
  dpr: 1,
};

const style: StyleSpec = {
  colorHex: '#2b6cb0',
  opacity: 0.75,
  widthWorld: 3,
  blend: 'source-over',
  preset: 'ink',
};

/**
 * A recording overlay context, typed against the module's own surface, that
 * captures the projected points so the transform can be asserted.
 */
class RecordingOverlay implements OverlayContext {
  readonly calls: string[] = [];
  readonly points: number[] = [];
  fillStyle: string | CanvasGradient | CanvasPattern = '';
  globalAlpha = 1;

  setTransform(...matrix: [number, number, number, number, number, number]): void {
    this.calls.push(`setTransform ${String(matrix[0])}`);
  }

  clearRect(): void {
    this.calls.push('clearRect');
  }

  beginPath(): void {
    this.calls.push('beginPath');
  }

  moveTo(x: number, y: number): void {
    this.calls.push('moveTo');
    this.points.push(x, y);
  }

  lineTo(x: number, y: number): void {
    this.calls.push('lineTo');
    this.points.push(x, y);
  }

  closePath(): void {
    this.calls.push('closePath');
  }

  fill(): void {
    this.calls.push('fill');
  }
}

describe('drawOverlayStroke clearing', () => {
  it('clears the overlay before drawing, so a committed stroke leaves no ink behind', () => {
    const ctx = new RecordingOverlay();
    drawOverlayStroke(ctx, camera, { pointsWorld: [0, 0, 10, 0], style });
    const clearIndex = ctx.calls.indexOf('clearRect');
    const fillIndex = ctx.calls.indexOf('fill');
    expect(clearIndex).toBeGreaterThanOrEqual(0);
    expect(clearIndex).toBeLessThan(fillIndex);
  });

  it('installs the device-pixel transform first, so the clear and the path are in CSS pixels', () => {
    const ctx = new RecordingOverlay();
    drawOverlayStroke(ctx, { ...camera, dpr: 2 }, { pointsWorld: [0, 0, 10, 0], style });
    // dpr is applied once, by the transform, never to the path itself.
    expect(ctx.calls[0]).toBe('setTransform 2');
  });

  it('draws nothing for a single point, because a tap is not a stroke', () => {
    const ctx = new RecordingOverlay();
    drawOverlayStroke(ctx, camera, { pointsWorld: [0, 0], style });
    expect(ctx.calls).not.toContain('fill');
    expect(ctx.calls).toContain('clearRect');
  });
});

describe('drawOverlayStroke projection', () => {
  it('projects the stroke to CSS pixels with the camera zoom applied', () => {
    const ctx = new RecordingOverlay();
    // The viewport centre is screen (500, 400) and the start is the origin, so
    // the left rim's first vertex sits half a stroke above it. The stroke is 3
    // world units wide at zoom 2, so the rims are 6 CSS pixels apart and the
    // path's extent across the (horizontal) stroke is exactly that.
    drawOverlayStroke(ctx, camera, { pointsWorld: [0, 0, 10, 0], style });
    const [startX = 0, startY = 0] = ctx.points;
    expect(startX).toBeCloseTo(500, 5);
    const ys = ctx.points.filter((_, index) => index % 2 === 1);
    expect(Math.min(...ys)).toBeCloseTo(400 - 3, 5);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(6, 5);
    expect(startY).toBeCloseTo(400 - 3, 5);
    // The outline is one closed polygon, so the path is opened exactly once.
    expect(ctx.calls.filter((call) => call === 'moveTo')).toHaveLength(1);
  });

  it('applies the camera centre offset', () => {
    const ctx = new RecordingOverlay();
    const offset: CameraState = { ...camera, centerWorldX: 100, centerWorldY: 50 };
    // The stroke starts at the camera centre, so its cap is centred on screen.
    drawOverlayStroke(ctx, offset, { pointsWorld: [100, 50, 110, 60], style });
    const xs = ctx.points.filter((_, index) => index % 2 === 0);
    const ys = ctx.points.filter((_, index) => index % 2 === 1);
    const midX = (Math.min(...xs) + Math.max(...xs)) / 2;
    const midY = (Math.min(...ys) + Math.max(...ys)) / 2;
    // The bbox midpoint is the stroke's midpoint: origin + half of (10, 10).
    expect(midX).toBeCloseTo(500 + 10, 0);
    expect(midY).toBeCloseTo(400 + 10, 0);
  });

  it('never produces a non-finite coordinate for finite input', () => {
    const ctx = new RecordingOverlay();
    drawOverlayStroke(ctx, camera, { pointsWorld: [1e6, -1e6, 0, 0], style });
    expect(ctx.points.every((value) => Number.isFinite(value))).toBe(true);
  });
});

describe('drawOverlayStroke style', () => {
  it('uses the active style colour and opacity, and resets opacity afterwards', () => {
    const ctx = new RecordingOverlay();
    drawOverlayStroke(ctx, camera, { pointsWorld: [0, 0, 10, 0], style });
    expect(ctx.fillStyle).toBe('#2b6cb0');
    expect(ctx.globalAlpha).toBe(1); // reset after drawing
  });
});

/** The preview outline's extent across a straight `(dx, dy)` stroke, in CSS pixels. */
function traceAcross(
  candidate: StyleSpec,
  dx: number,
  dy: number,
  pressures?: readonly number[],
): number {
  const ctx = new RecordingOverlay();
  const length = Math.hypot(dx, dy);
  drawOverlayStroke(
    ctx,
    { ...camera, zoom: 1 },
    { pointsWorld: [0, 0, dx, dy], style: candidate, pressures },
  );
  // Unit normal to the stroke: the direction the width is measured along.
  const nx = -dy / length;
  const ny = dx / length;
  let low = Number.POSITIVE_INFINITY;
  let high = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < ctx.points.length; index += 2) {
    const across = (ctx.points[index] ?? 0) * nx + (ctx.points[index + 1] ?? 0) * ny;
    low = Math.min(low, across);
    high = Math.max(high, across);
  }
  return high - low;
}

describe('drawOverlayStroke previews the preset’s geometry', () => {
  it('fills an outline for a nib style instead of stroking a constant-width line', () => {
    // The nib's width varies with direction, which a round-capped `stroke()` at a
    // single `lineWidth` cannot express: drawing a horizontal nib stroke used to
    // preview as a full-width bar and then commit as a hairline on pen-up. The
    // preview is the same filled-outline shape the tile rasterizer uses.
    const ctx = new RecordingOverlay();
    drawOverlayStroke(ctx, camera, {
      pointsWorld: [0, 0, 40, 0],
      style: { ...style, preset: 'nib' },
    });
    expect(ctx.calls).toContain('fill');
    expect(ctx.calls.filter((call) => call === 'closePath')).toHaveLength(1);
  });

  it('draws a nib stroke along the thin axis thinner than one across it', () => {
    // Up/right is thin, up/left is thick: the same length of stroke must preview
    // with visibly different ink, which is the thing the user watches for.
    const upRight = traceAcross({ ...style, preset: 'nib' }, 60, -60);
    const upLeft = traceAcross({ ...style, preset: 'nib' }, -60, -60);
    expect(upRight, `up/right ${upRight} vs up/left ${upLeft}`).toBeLessThan(upLeft * 0.5);
  });

  it('previews a pressure stroke at the pressure width, not the base width', () => {
    // A stylus that presses half as hard must show half the width while drawing;
    // the old constant-width preview ignored pressure entirely and the line
    // visibly thinned at pen-up.
    const light = traceAcross(style, 60, 0, [0.25, 0.25]);
    const heavy = traceAcross(style, 60, 0, [1, 1]);
    expect(light, `light ${light} heavy ${heavy}`).toBeLessThan(heavy * 0.5);
  });

  it('keeps a uniform width for the round-nib presets, which have no nib face', () => {
    // Ink has no direction law; the preview must not vary with heading.
    const along = traceAcross(style, 60, 0);
    const diagonal = traceAcross(style, 60, -60);
    expect(Math.abs(along - diagonal)).toBeLessThan(0.5);
  });
});

describe('clearOverlay', () => {
  it('clears without drawing', () => {
    const ctx = new RecordingOverlay();
    clearOverlay(ctx, camera);
    expect(ctx.calls).toContain('clearRect');
    expect(ctx.calls).not.toContain('fill');
  });
});
