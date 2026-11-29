import { describe, expect, it } from 'vite-plus/test';
import { toolForShortcut } from './tool-mode.ts';

describe('toolForShortcut', () => {
  it('selects the pen for p', () => {
    expect(toolForShortcut('p')).toBe('pen');
  });

  it('selects the eraser for e', () => {
    expect(toolForShortcut('e')).toBe('eraser');
  });

  it('accepts the shifted spellings a keyboard reports', () => {
    expect(toolForShortcut('P')).toBe('pen');
    expect(toolForShortcut('E')).toBe('eraser');
  });

  it('reports no tool for a key that is not a tool shortcut', () => {
    expect(toolForShortcut('z')).toBeUndefined();
    expect(toolForShortcut('ArrowLeft')).toBeUndefined();
  });
});
