import { describe, expect, it } from 'vite-plus/test';
import { screenToWorld, worldToScreen, type CameraState } from './transform.ts';
import { fitToContent, panByScreen, zoomToCursor } from './ops.ts';

const camera: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 1,
  viewportWidthPx: 1024,
  viewportHeightPx: 768,
  dpr: 2,
};

describe('zoomToCursor', () => {
  it('keeps the world point under the cursor fixed', () => {
    const cursorX = 200;
    const cursorY = 150;
    const before = screenToWorld(camera, cursorX, cursorY);
    const zoomed = zoomToCursor(camera, cursorX, cursorY, 4);
    const after = screenToWorld(zoomed, cursorX, cursorY);
    expect(after.xWorld).toBeCloseTo(before.xWorld, 9);
    expect(after.yWorld).toBeCloseTo(before.yWorld, 9);
  });

  it('holds the cursor point at a far world coordinate', () => {
    const far: CameraState = { ...camera, centerWorldX: 1e6, centerWorldY: 1e6, zoom: 32 };
    const before = screenToWorld(far, 700, 400);
    const after = screenToWorld(zoomToCursor(far, 700, 400, 256), 700, 400);
    expect(after.xWorld).toBeCloseTo(before.xWorld, 3);
    expect(after.yWorld).toBeCloseTo(before.yWorld, 3);
  });

  it('pins the cursor at the deep-zoom ceiling', () => {
    // ADR 0012: 16384x is reachable, and the anchor must still not slide. The
    // tolerance is one device pixel's worth of world units at this zoom.
    const deep: CameraState = { ...camera, centerWorldX: 123.456, centerWorldY: -789.01 };
    const before = screenToWorld(deep, 300, 300);
    const zoomed = zoomToCursor(deep, 300, 300, 16_384);
    const after = screenToWorld(zoomed, 300, 300);
    expect(zoomed.zoom).toBe(16_384);
    expect(after.xWorld).toBeCloseTo(before.xWorld, 6);
    expect(after.yWorld).toBeCloseTo(before.yWorld, 6);
  });

  it('clamps the zoom to the ADR 0012 maximum while still pinning the cursor', () => {
    const zoomed = zoomToCursor(camera, 300, 300, 100_000);
    expect(zoomed.zoom).toBe(16_384);
    const before = screenToWorld(camera, 300, 300);
    const after = screenToWorld(zoomed, 300, 300);
    expect(after.xWorld).toBeCloseTo(before.xWorld, 9);
  });

  it('returns an equivalent camera when the zoom is unchanged', () => {
    const same = zoomToCursor(camera, 300, 300, 1);
    expect(same.zoom).toBe(1);
    expect(same.centerWorldX).toBeCloseTo(0, 9);
    expect(same.centerWorldY).toBeCloseTo(0, 9);
  });

  it('does not mutate the input camera', () => {
    zoomToCursor(camera, 10, 10, 8);
    expect(camera.zoom).toBe(1);
    expect(camera.centerWorldX).toBe(0);
  });
});

describe('panByScreen', () => {
  it('moves the center opposite the drag at zoom 1', () => {
    const panned = panByScreen(camera, 20, -10);
    expect(panned.centerWorldX).toBe(-20);
    expect(panned.centerWorldY).toBe(10);
  });

  it('scales the movement by zoom, so content tracks the finger', () => {
    const zoomed: CameraState = { ...camera, zoom: 4 };
    const panned = panByScreen(zoomed, 20, 0);
    expect(panned.centerWorldX).toBe(-5);
  });

  it('leaves zoom and viewport untouched', () => {
    const panned = panByScreen(camera, 5, 5);
    expect(panned.zoom).toBe(camera.zoom);
    expect(panned.viewportWidthPx).toBe(camera.viewportWidthPx);
  });

  it('keeps the dragged content point under the pointer', () => {
    const grabbed = screenToWorld(camera, 100, 100);
    const panned = panByScreen(camera, 40, 25);
    const moved = worldToScreen(panned, grabbed.xWorld, grabbed.yWorld);
    expect(moved.xPx).toBeCloseTo(140, 9);
    expect(moved.yPx).toBeCloseTo(125, 9);
  });
});

describe('fitToContent', () => {
  const content = { minXWorld: 100, minYWorld: 50, maxXWorld: 1100, maxYWorld: 550 };

  it('centers the camera on the content bbox', () => {
    const fitted = fitToContent(camera, content);
    expect(fitted.centerWorldX).toBe(600);
    expect(fitted.centerWorldY).toBe(300);
  });

  it('fits the constraining dimension inside the viewport', () => {
    // Available is 1024-48 = 976 wide and 768-48 = 720 tall for 1000x500 content,
    // so width binds at 976/1000.
    const fitted = fitToContent(camera, content);
    expect(fitted.zoom).toBeCloseTo(0.976, 9);
  });

  it('honors padding in CSS pixels', () => {
    const fitted = fitToContent(camera, content, 12);
    // (1024 - 24) / 1000 is still the binding constraint.
    expect(fitted.zoom).toBeCloseTo(1.0, 9);
  });

  it('clamps an enormous fit to the ADR 0012 maximum', () => {
    const tiny = { minXWorld: 0, minYWorld: 0, maxXWorld: 0.001, maxYWorld: 0.001 };
    expect(fitToContent(camera, tiny).zoom).toBe(16_384);
  });

  it('centers a zero-area rect without changing zoom', () => {
    const dot = { minXWorld: 42, minYWorld: 7, maxXWorld: 42, maxYWorld: 7 };
    const fitted = fitToContent(camera, dot);
    expect(fitted.centerWorldX).toBe(42);
    expect(fitted.centerWorldY).toBe(7);
    expect(fitted.zoom).toBe(camera.zoom);
  });

  it('returns the camera unchanged for an empty rect', () => {
    const fitted = fitToContent(camera, {
      minXWorld: 5,
      minYWorld: 0,
      maxXWorld: 1,
      maxYWorld: 10,
    });
    expect(fitted).toBe(camera);
  });

  it('never produces a zoom outside the A5 range for a huge document', () => {
    const huge = { minXWorld: -1e6, minYWorld: -1e6, maxXWorld: 1e6, maxYWorld: 1e6 };
    expect(fitToContent(camera, huge).zoom).toBeGreaterThanOrEqual(0.02);
  });
});
