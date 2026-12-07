import { describe, expect, it } from 'vite-plus/test';
import { worldToScreen, type CameraState } from '../camera/index.ts';
import type { AppState } from './app-boot.ts';
import { OPEN_VIEW_PADDING_PX, fitOpenView } from './open-view.ts';

/** An app state with a 1000×800 viewport and an untouched camera by default. */
function stateWith(overrides: Partial<CameraState> = {}): AppState {
  return {
    camera: {
      centerWorldX: 0,
      centerWorldY: 0,
      zoom: 1,
      viewportWidthPx: 1000,
      viewportHeightPx: 800,
      dpr: 2,
      ...overrides,
    },
  };
}

const CONTENT = { minXWorld: 4000, minYWorld: 2000, maxXWorld: 6000, maxYWorld: 4000 };

describe('fitOpenView', () => {
  it('frames content drawn far from the world origin', () => {
    const state = stateWith();
    fitOpenView(state, CONTENT);
    const topLeft = worldToScreen(state.camera, CONTENT.minXWorld, CONTENT.minYWorld);
    const bottomRight = worldToScreen(state.camera, CONTENT.maxXWorld, CONTENT.maxYWorld);
    // The whole content rect is inside the viewport, with the fixed margin.
    expect(topLeft.xPx).toBeGreaterThanOrEqual(OPEN_VIEW_PADDING_PX - 1e-9);
    expect(topLeft.yPx).toBeGreaterThanOrEqual(OPEN_VIEW_PADDING_PX - 1e-9);
    expect(bottomRight.xPx).toBeLessThanOrEqual(1000 - OPEN_VIEW_PADDING_PX + 1e-9);
    expect(bottomRight.yPx).toBeLessThanOrEqual(800 - OPEN_VIEW_PADDING_PX + 1e-9);
  });

  it('centers the content in the viewport', () => {
    const state = stateWith();
    fitOpenView(state, CONTENT);
    const center = worldToScreen(state.camera, 5000, 3000);
    expect(center.xPx).toBeCloseTo(500, 9);
    expect(center.yPx).toBeCloseTo(400, 9);
  });

  it('zooms in to fill the viewport with a small drawing', () => {
    const state = stateWith();
    fitOpenView(state, { minXWorld: 0, minYWorld: 0, maxXWorld: 10, maxYWorld: 10 });
    expect(state.camera.zoom).toBeGreaterThan(1);
  });

  it('leaves the camera untouched when the drawing is empty', () => {
    const state = stateWith();
    const before = state.camera;
    fitOpenView(state, undefined);
    expect(state.camera).toBe(before);
  });
});
