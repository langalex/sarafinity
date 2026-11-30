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
  strokeStyle: string | CanvasGradient | CanvasPattern = '';
  lineWidth = 1;
  lineCap: CanvasLineCap = 'butt';
  lineJoin: CanvasLineJoin = 'miter';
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

  stroke(): void {
    this.calls.push('stroke');
  }
}

describe('drawOverlayStroke clearing', () => {
  it('clears the overlay before drawing, so a committed stroke leaves no ink behind', () => {
    const ctx = new RecordingOverlay();
    drawOverlayStroke(ctx, camera, [0, 0, 10, 0], style);
    const clearIndex = ctx.calls.indexOf('clearRect');
    const strokeIndex = ctx.calls.indexOf('stroke');
    expect(clearIndex).toBeGreaterThanOrEqual(0);
    expect(clearIndex).toBeLessThan(strokeIndex);
  });

  it('installs the device-pixel transform first, so the clear and the path are in CSS pixels', () => {
    const ctx = new RecordingOverlay();
    drawOverlayStroke(ctx, { ...camera, dpr: 2 }, [0, 0, 10, 0], style);
    // dpr is applied once, by the transform, never to the path itself.
    expect(ctx.calls[0]).toBe('setTransform 2');
  });

  it('draws nothing for a single point, because a tap is not a stroke', () => {
    const ctx = new RecordingOverlay();
    drawOverlayStroke(ctx, camera, [0, 0], style);
    expect(ctx.calls).not.toContain('stroke');
    expect(ctx.calls).toContain('clearRect');
  });
});

describe('drawOverlayStroke projection', () => {
  it('projects world points to CSS pixels with the camera zoom applied', () => {
    const ctx = new RecordingOverlay();
    // The viewport centre is screen (500, 400); a point 10 world units right is
    // 20 px right at zoom 2.
    drawOverlayStroke(ctx, camera, [0, 0, 10, 0], style);
    expect(ctx.points).toEqual([500, 400, 520, 400]);
  });

  it('applies the camera centre offset', () => {
    const ctx = new RecordingOverlay();
    const offset: CameraState = { ...camera, centerWorldX: 100, centerWorldY: 50 };
    drawOverlayStroke(ctx, offset, [100, 50, 110, 60], style);
    expect(ctx.points.slice(0, 2)).toEqual([500, 400]);
  });

  it('never produces a non-finite coordinate for finite input', () => {
    const ctx = new RecordingOverlay();
    drawOverlayStroke(ctx, camera, [1e6, -1e6, 0, 0], style);
    expect(ctx.points.every((value) => Number.isFinite(value))).toBe(true);
  });
});

describe('drawOverlayStroke style', () => {
  it('uses the active style colour, opacity, and zoom-scaled width', () => {
    const ctx = new RecordingOverlay();
    drawOverlayStroke(ctx, camera, [0, 0, 10, 0], style);
    expect(ctx.strokeStyle).toBe('#2b6cb0');
    expect(ctx.lineWidth).toBe(6); // 3 world units × zoom 2
    expect(ctx.lineCap).toBe('round');
    expect(ctx.lineJoin).toBe('round');
    expect(ctx.globalAlpha).toBe(1); // reset after drawing
  });

  it('never sets a sub-pixel line width', () => {
    const ctx = new RecordingOverlay();
    drawOverlayStroke(ctx, { ...camera, zoom: 0.02 }, [0, 0, 10, 0], { ...style, widthWorld: 1 });
    expect(ctx.lineWidth).toBeGreaterThanOrEqual(1);
  });
});

describe('clearOverlay', () => {
  it('clears without drawing', () => {
    const ctx = new RecordingOverlay();
    clearOverlay(ctx, camera);
    expect(ctx.calls).toContain('clearRect');
    expect(ctx.calls).not.toContain('stroke');
  });
});
