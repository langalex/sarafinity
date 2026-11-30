import { beforeEach, describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/index.ts';
import type { PenSample } from '../tools/index.ts';
import { InMemorySettingsStorage, ToolSettingsStore } from '../tool-settings/index.ts';
import { createDrawingSession, type DrawingSession } from './drawing.ts';

/**
 * The settings → style path (M2-11, M2-14).
 *
 * The tray changes colour, width, opacity, and preset for the *active tool*, and
 * a stroke committed afterwards must be painted with exactly those values, in a
 * style row that already existed or was interned on demand. Nothing here mutates
 * an existing stroke.
 *
 * The width is a **screen-space** value: the stored `widthPx` is what the user
 * should see under the pen, so a stroke committed at 4× zoom stores a quarter of
 * that width in world units and looks the same thickness as one drawn at 1×.
 */

const BASE_CAMERA: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 1,
  viewportWidthPx: 1000,
  viewportHeightPx: 800,
  dpr: 1,
};

/** The camera the session reads; a test may zoom it between strokes. */
let camera: CameraState;

beforeEach(() => {
  camera = { ...BASE_CAMERA };
});

function setZoom(zoom: number): void {
  camera = { ...camera, zoom };
}

function toWorld(xPx: number, yPx: number, pressure: number | undefined): PenSample {
  const xWorld = (xPx - camera.viewportWidthPx / 2) / camera.zoom;
  const yWorld = (yPx - camera.viewportHeightPx / 2) / camera.zoom;
  return pressure === undefined
    ? { xWorld, yWorld, timeMs: 0 }
    : { xWorld, yWorld, pressure, timeMs: 0 };
}

interface Harness {
  readonly session: DrawingSession;
  readonly settings: ToolSettingsStore;
}

function harness(): Harness {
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

/** Draws one committed stroke. */
function drawStroke(session: DrawingSession, yOffsetPx = 0): void {
  const y = 400 + yOffsetPx;
  session.router.pointerDown({ id: 1, xPx: 100, yPx: y, pointerType: 'pen', isDown: true });
  session.router.pointerMove({
    id: 1,
    xPx: 200,
    yPx: y,
    pointerType: 'pen',
    isDown: true,
    coalesced: [],
  });
  session.router.pointerUp({ id: 1, xPx: 300, yPx: y, pointerType: 'pen', isDown: false });
}

/** Resolves the style of the most recent stroke. */
function lastStyle(session: DrawingSession) {
  const objects = session.store.queryVisible({
    minXWorld: -1e6,
    minYWorld: -1e6,
    maxXWorld: 1e6,
    maxYWorld: 1e6,
  });
  const stroke = objects[objects.length - 1];
  if (stroke === undefined || stroke.kind !== 'pen') {
    throw new Error('expected a committed pen stroke');
  }
  return session.styles.get(stroke.styleId);
}

describe('a stroke takes the active tool settings', () => {
  it('uses the colour the tray set', () => {
    const { session, settings } = harness();
    settings.setColor('pen', '#2B6CB0');
    drawStroke(session);
    expect(lastStyle(session)?.colorHex).toBe('#2B6CB0');
  });

  it('uses the width and opacity the tray set', () => {
    const { session, settings } = harness();
    settings.setWidth('pen', 9);
    settings.setOpacity('pen', 0.5);
    drawStroke(session);
    // At zoom 1, one screen pixel is one world unit, so the stored width is 9.
    expect(lastStyle(session)?.widthWorld).toBe(9);
    expect(lastStyle(session)?.opacity).toBe(0.5);
  });

  it('carries the preset that matches the width, opacity, and blend together', () => {
    const { session, settings } = harness();
    settings.setPreset('pen', 'marker');
    drawStroke(session);
    const style = lastStyle(session);
    expect(style?.preset).toBe('marker');
    expect(style?.blend).toBe('multiply');
    expect(style?.opacity).toBeLessThan(1);
  });

  it('keeps the pen style when the eraser settings change', () => {
    const { session, settings } = harness();
    settings.setColor('eraser', '#D93A2B');
    drawStroke(session);
    expect(lastStyle(session)?.colorHex).toBe('#1A1A1A');
  });

  it('reuses an interned style row rather than growing the table on every stroke', () => {
    const { session } = harness();
    drawStroke(session, 0);
    drawStroke(session, 40);
    drawStroke(session, 80);
    expect(session.styles.size()).toBe(1);
  });

  it('interns a new row only when the settings actually change', () => {
    const { session, settings } = harness();
    drawStroke(session, 0);
    settings.setColor('pen', '#4CA64C');
    drawStroke(session, 40);
    expect(session.styles.size()).toBe(2);
  });

  it('reports the active style for the overlay preview from the same resolution path', () => {
    const { session, settings } = harness();
    settings.setColor('pen', '#8A5CC7');
    expect(session.activeStyle().colorHex).toBe('#8A5CC7');
  });

  it('applies a settings change to the next stroke, not the committed one', () => {
    const { session, settings } = harness();
    drawStroke(session, 0);
    const before = lastStyle(session)?.colorHex;
    settings.setColor('pen', '#F08A24');
    expect(before).toBe('#1A1A1A');
    drawStroke(session, 40);
    expect(lastStyle(session)?.colorHex).toBe('#F08A24');
  });
});

describe('the width is a screen-space size, not a world-space constant', () => {
  it('stores a quarter of the width in world units when drawing at 4× zoom', () => {
    const { session, settings } = harness();
    settings.setWidth('pen', 8);
    setZoom(4);
    drawStroke(session);
    // 8 screen px at 4× zoom is 2 world units; the stroke is committed at 2 so
    // it looks 8 px thick on screen, the same as the same setting at 1×.
    expect(lastStyle(session)?.widthWorld).toBe(2);
  });

  it('stores a larger world width when drawing zoomed out, so the ink stays visible', () => {
    const { session, settings } = harness();
    settings.setWidth('pen', 8);
    setZoom(0.5);
    drawStroke(session);
    // 8 screen px at 0.5× zoom is 16 world units.
    expect(lastStyle(session)?.widthWorld).toBe(16);
  });

  it('keeps the committed stroke fixed if the camera zooms later', () => {
    const { session, settings } = harness();
    settings.setWidth('pen', 8);
    drawStroke(session, 0);
    const first = lastStyle(session)?.widthWorld;
    setZoom(8);
    drawStroke(session, 40);
    // The first stroke keeps the world width it was committed with; zooming is
    // not supposed to rewrite existing ink (plan §7.6). Only the new stroke
    // reflects the new screen-space width.
    expect(first).toBe(8);
    expect(lastStyle(session)?.widthWorld).toBe(1);
  });

  it('keeps drawing when the camera zooms mid-stroke and the overlay asks for a style', () => {
    // `setStyleId` cancels a stroke in flight — that is the tray's contract. Now
    // that the width depends on zoom, the frame body's per-frame
    // `activeStyle()` call must not re-resolve mid-gesture, or a pinch during a
    // stroke would look like a style change and delete the ink under the pen.
    const { session, settings } = harness();
    settings.setWidth('pen', 8);
    session.router.pointerDown({ id: 1, xPx: 400, yPx: 400, pointerType: 'pen', isDown: true });
    session.router.pointerMove({
      id: 1,
      xPx: 500,
      yPx: 400,
      pointerType: 'pen',
      isDown: true,
      coalesced: [],
    });
    setZoom(2);
    // This is exactly what the frame body does while drawing the overlay.
    const previewStyle = session.activeStyle();
    expect(session.isDrawing()).toBe(true);
    expect(previewStyle.widthWorld).toBe(8); // fixed at the zoom the stroke began with
    session.router.pointerUp({ id: 1, xPx: 600, yPx: 400, pointerType: 'pen', isDown: false });
    expect(session.store.count()).toBe(1);
    expect(lastStyle(session)?.widthWorld).toBe(8);
  });
});
