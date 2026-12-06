import { describe, expect, it } from 'vite-plus/test';
import { classifyWheel, wheelToCameraCommand, type CameraCommand } from './wheel.ts';

/**
 * Type predicate for a command kind.
 *
 * A predicate, not a cast: AGENTS.md §3 allows `as` only after a documented
 * runtime check, and a hand-written predicate keeps the narrowing honest and
 * reusable. Paired with `assertKind`, it also avoids a conditional `expect`,
 * which would pass silently when the branch is never entered.
 */
function isKind<K extends CameraCommand['kind']>(
  command: CameraCommand,
  kind: K,
): command is Extract<CameraCommand, { kind: K }> {
  return command.kind === kind;
}

/** Returns `command` narrowed to `kind`, throwing on a mismatch. */
function assertKind<K extends CameraCommand['kind']>(
  command: CameraCommand,
  kind: K,
): Extract<CameraCommand, { kind: K }> {
  if (!isKind(command, kind)) {
    throw new Error(`expected a ${kind} command, got ${command.kind}`);
  }
  return command;
}

describe('classifyWheel', () => {
  it('treats a plain wheel as a pan (M1-4)', () => {
    expect(classifyWheel({ deltaX: 0, deltaY: 120, ctrlKey: false, metaKey: false })).toBe('pan');
  });

  it('treats ctrl+wheel as a zoom, which is how browsers report a trackpad pinch', () => {
    expect(classifyWheel({ deltaX: 0, deltaY: -120, ctrlKey: true, metaKey: false })).toBe('zoom');
  });

  it('treats meta+wheel as a zoom for macOS users', () => {
    expect(classifyWheel({ deltaX: 0, deltaY: -120, ctrlKey: false, metaKey: true })).toBe('zoom');
  });

  it('treats a horizontal-only wheel as a pan', () => {
    expect(classifyWheel({ deltaX: 40, deltaY: 0, ctrlKey: false, metaKey: false })).toBe('pan');
  });

  it('reports no command for a wheel with no delta', () => {
    expect(classifyWheel({ deltaX: 0, deltaY: 0, ctrlKey: false, metaKey: false })).toBe('none');
  });
});

describe('wheelToCameraCommand', () => {
  it('pans by the wheel delta', () => {
    const command = wheelToCameraCommand(
      {
        deltaX: 10,
        deltaY: 20,
        ctrlKey: false,
        metaKey: false,
        xPx: 0,
        yPx: 0,
        deltaMode: 'pixel',
      },
      1,
    );
    const pan = assertKind(command, 'pan');
    expect(pan.deltaXPx).toBe(10);
    expect(pan.deltaYPx).toBe(20);
  });

  it('scales a line-mode wheel delta so a mouse wheel is not 100x too slow', () => {
    const command = wheelToCameraCommand(
      { deltaX: 0, deltaY: 3, ctrlKey: false, metaKey: false, xPx: 0, yPx: 0, deltaMode: 'line' },
      1,
    );
    // Magnitude, because wheel-down yields a positive delta and the camera
    // helper negates it into a downward drag.
    expect(Math.abs(assertKind(command, 'pan').deltaYPx)).toBeGreaterThan(3);
  });

  it('produces an absolute zoom target anchored at the cursor', () => {
    const command = wheelToCameraCommand(
      {
        deltaX: 0,
        deltaY: -120,
        ctrlKey: true,
        metaKey: false,
        xPx: 300,
        yPx: 200,
        deltaMode: 'pixel',
      },
      2,
    );
    // Wheel up zooms in; 120 units of notional delta doubles the zoom.
    const zoom = assertKind(command, 'zoom');
    expect(zoom.targetZoom).toBeCloseTo(4, 6);
    expect(zoom.anchorXPx).toBe(300);
    expect(zoom.anchorYPx).toBe(200);
  });

  it('zooms out on a positive ctrl+wheel delta', () => {
    const command = wheelToCameraCommand(
      { deltaX: 0, deltaY: 120, ctrlKey: true, metaKey: false, xPx: 0, yPx: 0, deltaMode: 'pixel' },
      2,
    );
    expect(assertKind(command, 'zoom').targetZoom).toBeCloseTo(1, 6);
  });

  it('clamps the produced zoom into the plan A5 range', () => {
    // A single huge delta (a flung trackpad) must not overflow the camera.
    const command = wheelToCameraCommand(
      {
        deltaX: 0,
        deltaY: -5000,
        ctrlKey: true,
        metaKey: false,
        xPx: 0,
        yPx: 0,
        deltaMode: 'pixel',
      },
      1,
    );
    expect(assertKind(command, 'zoom').targetZoom).toBe(16_384);
    const out = wheelToCameraCommand(
      {
        deltaX: 0,
        deltaY: 5000,
        ctrlKey: true,
        metaKey: false,
        xPx: 0,
        yPx: 0,
        deltaMode: 'pixel',
      },
      1,
    );
    expect(assertKind(out, 'zoom').targetZoom).toBe(0.02);
  });

  it('produces no command for a zero delta', () => {
    const command = wheelToCameraCommand(
      { deltaX: 0, deltaY: 0, ctrlKey: false, metaKey: false, xPx: 0, yPx: 0, deltaMode: 'pixel' },
      1,
    );
    expect(command.kind).toBe('none');
  });
});
