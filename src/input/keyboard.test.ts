import { describe, expect, it } from 'vite-plus/test';
import type { CameraState } from '../camera/transform.ts';
import { panByScreen, zoomToCursor } from '../camera/ops.ts';
import { KeyboardInput, keyToCommand } from './keyboard.ts';

const camera: CameraState = {
  centerWorldX: 0,
  centerWorldY: 0,
  zoom: 1,
  viewportWidthPx: 1000,
  viewportHeightPx: 800,
  dpr: 1,
};

describe('keyToCommand', () => {
  it('maps the arrow keys to a pan', () => {
    expect(keyToCommand('ArrowLeft', false)).toEqual({ kind: 'pan', deltaXPx: 80, deltaYPx: 0 });
    expect(keyToCommand('ArrowRight', false)).toEqual({ kind: 'pan', deltaXPx: -80, deltaYPx: 0 });
    expect(keyToCommand('ArrowUp', false)).toEqual({ kind: 'pan', deltaXPx: 0, deltaYPx: 80 });
    expect(keyToCommand('ArrowDown', false)).toEqual({ kind: 'pan', deltaXPx: 0, deltaYPx: -80 });
  });

  it('pans by a larger step when a modifier is held', () => {
    const step = keyToCommand('ArrowLeft', true);
    if (step.kind !== 'pan') {
      throw new Error(`expected a pan, got ${step.kind}`);
    }
    // Shift is the coarse-move modifier; it must move strictly further.
    expect(Math.abs(step.deltaXPx)).toBeGreaterThan(80);
  });

  it('maps + and - to an absolute zoom target', () => {
    expect(keyToCommand('+', false)).toEqual({ kind: 'zoomStep', direction: 'in' });
    expect(keyToCommand('-', false)).toEqual({ kind: 'zoomStep', direction: 'out' });
  });

  it('accepts the shifted and keyboard-only numeric forms', () => {
    // `=` is what the key is before shift; browsers report both.
    expect(keyToCommand('=', false)).toEqual({ kind: 'zoomStep', direction: 'in' });
    expect(keyToCommand('_', false)).toEqual({ kind: 'zoomStep', direction: 'out' });
  });

  it('maps 0 to fit-to-content', () => {
    expect(keyToCommand('0', false)).toEqual({ kind: 'fitToContent' });
  });

  it('ignores unrelated keys', () => {
    expect(keyToCommand('a', false).kind).toBe('none');
    expect(keyToCommand('Tab', false).kind).toBe('none');
  });

  it('ignores keys typed with ctrl or meta so browser shortcuts still work', () => {
    // `browserShortcut` is the modifier flag; `coarse` is the step size.
    expect(keyToCommand('+', false, true).kind).toBe('none');
    expect(keyToCommand('-', false, true).kind).toBe('none');
    expect(keyToCommand('0', false, true).kind).toBe('none');
    // Arrows are safe to claim: ctrl+arrow does not zoom or navigate here.
    expect(keyToCommand('ArrowLeft', true, true).kind).toBe('pan');
  });

  it('maps ctrl+z to undo and ctrl+shift+z to redo', () => {
    // The universal editing convention, and the keyboard path AGENTS.md §15
    // requires for every action.
    expect(keyToCommand('z', false, true).kind).toBe('undo');
    expect(keyToCommand('Z', true, true).kind).toBe('redo');
  });

  it('maps ctrl+y to redo for the Windows spelling', () => {
    expect(keyToCommand('y', false, true).kind).toBe('redo');
  });

  it('does not claim z without a modifier, so typing on the canvas is unaffected', () => {
    expect(keyToCommand('z', false, false).kind).toBe('none');
  });
});

describe('KeyboardInput', () => {
  it('pans the camera on an arrow key', () => {
    const keyboard = new KeyboardInput();
    const next = keyboard.apply(keyToCommand('ArrowLeft', false), camera);
    expect(next?.centerWorldX).toBe(-80);
  });

  it('zooms about the viewport center on +', () => {
    const keyboard = new KeyboardInput();
    const next = keyboard.apply(keyToCommand('+', false), camera);
    if (next === null) {
      throw new Error('expected a camera change');
    }
    expect(next.zoom).toBeGreaterThan(1);
    // Zooming about the center keeps the center fixed.
    expect(next.centerWorldX).toBeCloseTo(0, 9);
  });

  it('zooms out on -', () => {
    const keyboard = new KeyboardInput();
    const next = keyboard.apply(keyToCommand('-', false), camera);
    if (next === null) {
      throw new Error('expected a camera change');
    }
    expect(next.zoom).toBeLessThan(1);
  });

  it('returns null for a no-op command so the caller does not repaint', () => {
    const keyboard = new KeyboardInput();
    expect(keyboard.apply({ kind: 'none' }, camera)).toBeNull();
  });

  it('agrees with panByScreen for the same delta', () => {
    const keyboard = new KeyboardInput();
    const next = keyboard.apply(keyToCommand('ArrowRight', false), camera);
    const expected = panByScreen(camera, -80, 0);
    expect(next?.centerWorldX).toBeCloseTo(expected.centerWorldX, 9);
  });

  it('agrees with zoomToCursor anchored at the viewport center', () => {
    const keyboard = new KeyboardInput();
    const next = keyboard.apply(keyToCommand('+', false), camera);
    const expected = zoomToCursor(camera, 500, 400, next?.zoom ?? 1);
    expect(next?.centerWorldX).toBeCloseTo(expected.centerWorldX, 9);
    expect(next?.centerWorldY).toBeCloseTo(expected.centerWorldY, 9);
  });
});
