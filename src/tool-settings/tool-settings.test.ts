import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TOOL_SETTINGS,
  InMemorySettingsStorage,
  ToolSettingsStore,
  clampOpacity,
  clampWidthPx,
  parseStoredSettings,
  type SettingsStorage,
} from './tool-settings.ts';

/** A storage double that can be told to fail, for the quota and corrupt paths. */
class FlakyStorage implements SettingsStorage {
  private value: string | null = null;
  public failNextWrite = false;

  read(): string | null {
    return this.value;
  }

  write(serialised: string): void {
    if (this.failNextWrite) {
      throw new DOMException('quota', 'QuotaExceededError');
    }
    this.value = serialised;
  }

  /** Pretends a previous build (or a user) wrote this. */
  seed(serialised: string | null): void {
    this.value = serialised;
  }
}

describe('clamping tool settings', () => {
  it('keeps a width inside the usable range', () => {
    expect(clampWidthPx(3)).toBe(3);
    expect(clampWidthPx(0.1)).toBe(0.5);
    expect(clampWidthPx(1e6)).toBe(64);
  });

  it('replaces a non-finite width with the default rather than propagating NaN', () => {
    expect(clampWidthPx(Number.NaN)).toBe(DEFAULT_TOOL_SETTINGS.pen.widthPx);
    expect(clampWidthPx(Number.POSITIVE_INFINITY)).toBe(DEFAULT_TOOL_SETTINGS.pen.widthPx);
  });

  it('keeps opacity inside (0, 1]', () => {
    expect(clampOpacity(0.5)).toBe(0.5);
    expect(clampOpacity(0)).toBe(0.05);
    expect(clampOpacity(4)).toBe(1);
    expect(clampOpacity(Number.NaN)).toBe(1);
  });
});

describe('the tool settings store', () => {
  it('starts with black ink on the pen, per plan §7.6', () => {
    const store = new ToolSettingsStore(new InMemorySettingsStorage());
    expect(store.pen().colorHex).toBe('#1A1A1A');
    expect(store.activeTool()).toBe('pen');
  });

  it('keeps a colour per tool, not one global colour', () => {
    const store = new ToolSettingsStore(new InMemorySettingsStorage());
    store.setColor('pen', '#2B6CB0');
    store.setColor('eraser', '#D93A2B');
    expect(store.pen().colorHex).toBe('#2B6CB0');
    expect(store.eraser().colorHex).toBe('#D93A2B');
  });

  it('keeps width and opacity as tool settings, independent of colour', () => {
    const store = new ToolSettingsStore(new InMemorySettingsStorage());
    store.setColor('pen', '#F5C518');
    store.setWidth('pen', 8);
    store.setOpacity('pen', 0.4);
    expect(store.pen()).toEqual({
      colorHex: '#F5C518',
      widthPx: 8,
      opacity: 0.4,
      preset: 'ink',
    });
  });

  it('clamps what a caller sets rather than storing an unusable value', () => {
    const store = new ToolSettingsStore(new InMemorySettingsStorage());
    store.setWidth('pen', -5);
    store.setOpacity('pen', 9);
    expect(store.pen().widthPx).toBe(0.5);
    expect(store.pen().opacity).toBe(1);
  });

  it('rejects a colour that is not a hex value', () => {
    const store = new ToolSettingsStore(new InMemorySettingsStorage());
    expect(() => store.setColor('pen', 'blue')).toThrow(RangeError);
  });

  it('remembers the active tool across a reload', () => {
    const storage = new FlakyStorage();
    const first = new ToolSettingsStore(storage);
    first.setActiveTool('eraser');
    const second = new ToolSettingsStore(storage);
    expect(second.activeTool()).toBe('eraser');
  });

  it('remembers per-tool colour, width, and opacity across a reload', () => {
    const storage = new FlakyStorage();
    const first = new ToolSettingsStore(storage);
    first.setColor('pen', '#9FD8C8');
    first.setWidth('pen', 12);
    first.setOpacity('pen', 0.65);
    first.setColor('eraser', '#E86AA6');

    const second = new ToolSettingsStore(storage);
    expect(second.pen()).toEqual({
      colorHex: '#9FD8C8',
      widthPx: 12,
      opacity: 0.65,
      preset: 'ink',
    });
    expect(second.eraser().colorHex).toBe('#E86AA6');
  });

  it('persists the recents row across a reload', () => {
    const storage = new FlakyStorage();
    const first = new ToolSettingsStore(storage);
    first.recordRecent('#123456');
    const second = new ToolSettingsStore(storage);
    expect(second.recents().entries()).toEqual(['#123456']);
  });

  it('survives corrupt stored JSON by falling back to defaults', () => {
    const storage = new FlakyStorage();
    storage.seed('{not json');
    const store = new ToolSettingsStore(storage);
    expect(store.pen().colorHex).toBe('#1A1A1A');
  });

  it('survives a stored value of the wrong shape', () => {
    const storage = new FlakyStorage();
    storage.seed('{"pen":"nope","version":1}');
    const store = new ToolSettingsStore(storage);
    expect(store.pen()).toEqual(DEFAULT_TOOL_SETTINGS.pen);
  });

  it('ignores stored fields that fail validation but keeps the valid ones', () => {
    const storage = new FlakyStorage();
    storage.seed(
      JSON.stringify({
        version: 2,
        activeTool: 'eraser',
        pen: { colorHex: 'not-a-colour', widthPx: 6, opacity: 0.5 },
        eraser: { colorHex: '#F5C518', widthPx: 20, opacity: 1 },
        recents: ['#123456', 'garbage'],
      }),
    );
    const store = new ToolSettingsStore(storage);
    // The invalid colour falls back; the valid width and opacity are kept.
    expect(store.pen().colorHex).toBe(DEFAULT_TOOL_SETTINGS.pen.colorHex);
    expect(store.pen().widthPx).toBe(6);
    expect(store.pen().opacity).toBe(0.5);
    expect(store.eraser().colorHex).toBe('#F5C518');
    expect(store.activeTool()).toBe('eraser');
    expect(store.recents().entries()).toEqual(['#123456']);
  });

  it('keeps working when storage refuses to write', () => {
    const storage = new FlakyStorage();
    storage.failNextWrite = true;
    const store = new ToolSettingsStore(storage);
    // A full quota must not cost the user their colour choice, only its
    // persistence: the in-memory value is the one the tray renders.
    store.setColor('pen', '#4CA64C');
    expect(store.pen().colorHex).toBe('#4CA64C');
  });

  it('notifies subscribers of a change and stops after unsubscribe', () => {
    const store = new ToolSettingsStore(new InMemorySettingsStorage());
    let changes = 0;
    const unsubscribe = store.subscribe(() => {
      changes += 1;
    });
    store.setColor('pen', '#2B6CB0');
    expect(changes).toBe(1);
    unsubscribe();
    store.setColor('pen', '#1F9C8F');
    expect(changes).toBe(1);
  });

  it('does not notify when a set changes nothing', () => {
    const store = new ToolSettingsStore(new InMemorySettingsStorage());
    let changes = 0;
    store.subscribe(() => {
      changes += 1;
    });
    store.setColor('pen', store.pen().colorHex);
    store.setWidth('pen', store.pen().widthPx);
    expect(changes).toBe(0);
  });
});

describe('parsing stored settings', () => {
  it('returns defaults for null', () => {
    expect(parseStoredSettings(null)).toEqual(DEFAULT_TOOL_SETTINGS);
  });

  it('returns defaults for a non-object', () => {
    expect(parseStoredSettings('[]')).toEqual(DEFAULT_TOOL_SETTINGS);
    expect(parseStoredSettings('42')).toEqual(DEFAULT_TOOL_SETTINGS);
  });

  it('rejects an unknown active tool by falling back to the pen', () => {
    expect(parseStoredSettings('{"activeTool":"laser"}').activeTool).toBe('pen');
  });

  it('caps the recents row at five on load', () => {
    const parsed = parseStoredSettings(
      JSON.stringify({
        recents: ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666'],
      }),
    );
    expect(parsed.recents).toHaveLength(5);
  });

  it('returns a fresh object each time, so a caller cannot mutate the defaults', () => {
    const first = parseStoredSettings(null);
    const second = parseStoredSettings(null);
    expect(first).not.toBe(second);
    expect(first.pen).not.toBe(second.pen);
  });

  it('reads a v1 blob, whose width was stored in world units, into screen-space width', () => {
    // v1 stored `widthWorld`, meaning world units. A world unit was one CSS
    // pixel at 100% zoom, so the numeric value migrates unchanged; only the
    // field name changed, because the width is now interpreted on screen.
    const v1 = parseStoredSettings(
      JSON.stringify({
        version: 1,
        pen: { colorHex: '#2B6CB0', widthWorld: 6, opacity: 0.8, preset: 'pencil' },
      }),
    );
    expect(v1.pen).toEqual({ colorHex: '#2B6CB0', widthPx: 6, opacity: 0.8, preset: 'pencil' });
  });

  it('prefers a v2 widthPx over a leftover v1 widthWorld field', () => {
    const parsed = parseStoredSettings(
      JSON.stringify({ version: 2, pen: { widthWorld: 50, widthPx: 9 } }),
    );
    expect(parsed.pen.widthPx).toBe(9);
  });
});
