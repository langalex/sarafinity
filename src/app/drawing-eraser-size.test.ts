import { beforeEach, describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/index.ts';
import type { PenSample } from '../tools/index.ts';
import { InMemorySettingsStorage, ToolSettingsStore } from '../tool-settings/index.ts';
import { createDrawingSession, type DrawingSession } from './drawing.ts';
import { FALLBACK_ERASER_DIAMETER_PX, createEraserRadiusWorld } from './eraser-radius.ts';

/**
 * The eraser's size setting (M2-14).
 *
 * The settings bar offers a size slider for whichever tool is active, and the
 * eraser is a tool. Before this wiring the slider edited a value the eraser never
 * read: the probe radius was a constant, so the control moved and nothing
 * changed — a control that lies, which AGENTS.md §15 forbids for the same reason
 * a disabled button must not look enabled.
 *
 * The rule is ADR 0008 applied to the eraser: its `widthPx` is a **screen-space
 * diameter**, and the probe radius is that converted to world units at the
 * current zoom (`widthPx / 2 / zoom`), so the ring under the finger is the same
 * physical size at any zoom. A committed erase is still a whole-stroke delete;
 * only the reach scales.
 */

const BASE_CAMERA: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 1,
  viewportWidthPx: 1000,
  viewportHeightPx: 800,
  dpr: 1,
};

let camera: CameraState;

beforeEach(() => {
  camera = { ...BASE_CAMERA };
});

function toWorld(xPx: number, yPx: number, pressure: number | undefined): PenSample {
  const xWorld = (xPx - camera.viewportWidthPx / 2) / camera.zoom;
  const yWorld = (yPx - camera.viewportHeightPx / 2) / camera.zoom;
  return pressure === undefined
    ? { xWorld, yWorld, timeMs: 0 }
    : { xWorld, yWorld, pressure, timeMs: 0 };
}

function harness(): { session: DrawingSession; settings: ToolSettingsStore } {
  const settings = new ToolSettingsStore(new InMemorySettingsStorage());
  const session = createDrawingSession({
    camera: () => camera,
    requestFrame: () => undefined,
    toWorld,
    rasterizer: { rasterize: (tile) => ({ tile }) },
    onTile: () => undefined,
    settings,
  });
  return { session, settings };
}

/** A committed black dot/stroke at a world position, via the pen path. */
function commitDot(session: DrawingSession, xWorld: number, yWorld: number): void {
  const xPx = xWorld + camera.viewportWidthPx / 2;
  const yPx = yWorld + camera.viewportHeightPx / 2;
  session.router.pointerDown({ id: 1, xPx, yPx, pointerType: 'pen', isDown: true });
  session.router.pointerUp({ id: 1, xPx: xPx + 2, yPx, pointerType: 'pen', isDown: false });
}

describe("the eraser probe follows the eraser's own size setting", () => {
  it('reports a radius half the screen-space diameter at zoom 1', () => {
    const { session, settings } = harness();
    settings.setWidth('eraser', 20);
    // 20 px diameter on screen is a 10 px radius = 10 world units at zoom 1.
    expect(session.eraserRadiusWorld()).toBeCloseTo(10, 6);
  });

  it('keeps the same on-screen reach when the camera zooms in', () => {
    const { session, settings } = harness();
    settings.setWidth('eraser', 20);
    camera = { ...camera, zoom: 4 };
    // 10 screen px at 4× zoom is 2.5 world units, so the ring looks the same.
    expect(session.eraserRadiusWorld()).toBeCloseTo(2.5, 6);
  });

  it('reads the pen size, not the eraser size, while the pen is active', () => {
    // Colour is per tool (plan §7.6); size is too. The pen's slider must not
    // change the eraser's reach while the pen is selected.
    const { session, settings } = harness();
    settings.setWidth('pen', 60);
    settings.setWidth('eraser', 4);
    expect(session.activeTool()).toBe('pen');
    expect(session.eraserRadiusWorld()).toBeCloseTo(2, 6);
  });

  it('erases a stroke that is out of reach of the default size but inside a large one', () => {
    const { session, settings } = harness();
    // A stroke whose centreline passes 20 world units above the probe point.
    commitDot(session, 0, 20);
    expect(session.store.count()).toBe(1);
    session.setTool('eraser');

    // The default 3 px eraser has a 1.5-unit radius and misses.
    expect(session.eraserOverInk({ xWorld: 0, yWorld: 0 })).toBe(false);

    // A 64 px eraser has a 32-unit radius and reaches it.
    settings.setWidth('eraser', 64);
    expect(session.eraserOverInk({ xWorld: 0, yWorld: 0 })).toBe(true);
  });

  it('never reports a zero or non-finite radius, so the cursor cannot vanish', () => {
    const { session, settings } = harness();
    settings.setWidth('eraser', 0.5);
    camera = { ...camera, zoom: 256 };
    const radius = session.eraserRadiusWorld();
    expect(Number.isFinite(radius)).toBe(true);
    expect(radius).toBeGreaterThan(0);
  });
});

describe('the eraser radius conversion', () => {
  it('falls back to a usable diameter when the zoom is not finite', () => {
    const widthPx = (): number => 20;
    const radius = createEraserRadiusWorld(widthPx, () => ({
      ...BASE_CAMERA,
      zoom: Number.NaN,
    }));
    // A NaN zoom would otherwise make the probe query rect NaN and erase nothing.
    expect(radius()).toBeCloseTo(10, 6);
  });

  it('uses the fallback diameter when a stored width is not finite', () => {
    // The store clamps what a caller sets, so a non-finite width can only arrive
    // from a corrupt blob or a future schema. A plain reader exercises that guard
    // without a cast or a fake store.
    const radius = createEraserRadiusWorld(
      () => 0,
      () => BASE_CAMERA,
    );
    expect(radius()).toBeCloseTo(FALLBACK_ERASER_DIAMETER_PX / 2, 6);
  });
});
