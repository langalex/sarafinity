import { describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/index.ts';
import { drawEraserCursor, type CursorContext } from './overlay-cursor.ts';

const camera: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 2,
  viewportWidthPx: 1000,
  viewportHeightPx: 800,
  dpr: 1,
};

/** A recording context typed against the module's own surface. */
class RecordingCursor implements CursorContext {
  readonly calls: string[] = [];
  readonly arcs: { x: number; y: number; radius: number }[] = [];
  strokeStyle: string | CanvasGradient | CanvasPattern = '';
  lineWidth = 1;
  globalAlpha = 1;
  setTransform(): void {
    this.calls.push('setTransform');
  }
  beginPath(): void {
    this.calls.push('beginPath');
  }
  arc(x: number, y: number, radius: number): void {
    this.calls.push('arc');
    this.arcs.push({ x, y, radius });
  }
  stroke(): void {
    this.calls.push('stroke');
  }
}

describe('drawEraserCursor', () => {
  it('projects the world probe centre to a CSS-pixel circle of the eraser radius', () => {
    const ctx = new RecordingCursor();
    // World (10, 0) at zoom 2 from centre (0,0) lands at viewport centre + 20.
    drawEraserCursor(ctx, camera, { xWorld: 10, yWorld: 0, radiusWorld: 8 }, false);
    expect(ctx.arcs).toHaveLength(1);
    expect(ctx.arcs[0]).toEqual({ x: 500 + 20, y: 400, radius: 16 });
  });

  it('draws the circle at least one CSS pixel wide so it never disappears when zoomed out', () => {
    const ctx = new RecordingCursor();
    // Zoom 0.02: a radius-8 world eraser is 0.16 CSS px and would vanish.
    drawEraserCursor(
      ctx,
      { ...camera, zoom: 0.02 },
      { xWorld: 0, yWorld: 0, radiusWorld: 8 },
      false,
    );
    expect(ctx.lineWidth).toBeGreaterThanOrEqual(1);
  });

  it('uses a distinct ring when the probe is over ink, so the next touch is not a surprise', () => {
    const idle = new RecordingCursor();
    const active = new RecordingCursor();
    drawEraserCursor(idle, camera, { xWorld: 0, yWorld: 0, radiusWorld: 8 }, false);
    drawEraserCursor(active, camera, { xWorld: 0, yWorld: 0, radiusWorld: 8 }, true);
    // "Not colour alone" (AGENTS.md §15): the active state changes the ring's
    // weight as well as its colour, so it survives a greyscale screenshot.
    expect(active.lineWidth).toBeGreaterThan(idle.lineWidth);
    expect(active.strokeStyle).not.toBe(idle.strokeStyle);
  });

  it('strokes exactly one circle, with no fill and no per-call state save', () => {
    const ctx = new RecordingCursor();
    drawEraserCursor(ctx, camera, { xWorld: 0, yWorld: 0, radiusWorld: 8 }, false);
    expect(ctx.calls.filter((call) => call === 'arc')).toHaveLength(1);
    expect(ctx.calls.filter((call) => call === 'stroke')).toHaveLength(1);
  });
});
