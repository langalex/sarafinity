import { describe, expect, it } from 'vite-plus/test';
import { clampZoom, screenToWorld, worldToScreen, type CameraState } from './transform.ts';

const camera: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 1,
  viewportWidthPx: 1024,
  viewportHeightPx: 768,
  dpr: 2,
};

describe('worldToScreen', () => {
  it('maps the camera center to the viewport center', () => {
    const screen = worldToScreen(camera, 0, 0);
    expect(screen.xPx).toBe(512);
    expect(screen.yPx).toBe(384);
  });

  it('scales world units by zoom', () => {
    const zoomed: CameraState = { ...camera, zoom: 2 };
    expect(worldToScreen(zoomed, 10, 0).xPx).toBe(532);
  });

  it('is independent of dpr for CSS-pixel output', () => {
    const hidpi: CameraState = { ...camera, dpr: 3 };
    expect(worldToScreen(hidpi, 10, 0).xPx).toBe(worldToScreen(camera, 10, 0).xPx);
  });

  it('keeps sub-unit precision at a far world coordinate', () => {
    // Plan §5.1: a 1-unit line near (1e6, 1e6) at 256x must stay 256 px wide.
    const far: CameraState = {
      centerWorldX: 1e6,
      centerWorldY: 1e6,
      zoom: 256,
      viewportWidthPx: 1024,
      viewportHeightPx: 768,
      dpr: 2,
    };
    const left = worldToScreen(far, 1e6, 1e6);
    const right = worldToScreen(far, 1e6 + 1, 1e6);
    expect(right.xPx - left.xPx).toBeCloseTo(256, 6);
  });
});

describe('screenToWorld', () => {
  it('inverts worldToScreen', () => {
    const screen = worldToScreen(camera, 123.5, -47.25);
    const world = screenToWorld(camera, screen.xPx, screen.yPx);
    expect(world.xWorld).toBeCloseTo(123.5, 9);
    expect(world.yWorld).toBeCloseTo(-47.25, 9);
  });
});

describe('clampZoom', () => {
  it('clamps above the ADR 0012 maximum of 16384x', () => {
    expect(clampZoom(100_000)).toBe(16_384);
    expect(clampZoom(16_384)).toBe(16_384);
  });

  it('clamps below the plan A5 minimum of 0.02x', () => {
    expect(clampZoom(0.001)).toBe(0.02);
  });

  it('leaves an in-range zoom untouched', () => {
    expect(clampZoom(3.5)).toBe(3.5);
  });

  it('rejects a non-finite zoom rather than propagating NaN', () => {
    expect(clampZoom(Number.NaN)).toBe(1);
  });
});
