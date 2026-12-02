/**
 * Size, opacity, and preset controls for the active tool (plan §7.5; M2-14).
 *
 * Plan §7.6's rule decides the whole shape: **opacity is a tool setting, never a
 * per-swatch value**, and **colour is per tool**. So this bar edits whichever
 * tool is active — switching to the eraser moves the controls onto the eraser's
 * own size, and there is one bar rather than a set per tool. The colour has its
 * own control (the tray and the chip), so the bar deals only in the two numbers
 * and the preset.
 *
 * Accessibility and the interaction rules it implements:
 *
 * - **Real range inputs with names**, so a keyboard user can change size and
 *   opacity, and a screen reader announces "Size, 3".
 * - **A live value readout**, so the number is visible without dragging.
 * - **Presets as pressed buttons**, mirroring the tray's swatch pattern.
 * - **Writes flow through the settings store**, which clamps and persists; this
 *   file holds no state of its own and never touches the scene.
 *
 * The controls are plain DOM for the same reason the tray is (AGENTS.md §7):
 * static chrome must not put a framework in charge of scene-adjacent state.
 */

import {
  MAX_WIDTH_PX,
  MIN_OPACITY,
  MIN_WIDTH_PX,
  PALETTE_SWATCH_RING_HEX,
  TRAY_BACKGROUND_HEX,
  type ToolSettingsStore,
} from '../tool-settings/index.ts';
import { PEN_PRESETS } from '../scene/index.ts';

export interface ToolSettingsBarOptions {
  /** Where to mount; the bar positions itself over the canvas. */
  readonly parent: HTMLElement;
  /** The settings the bar edits. */
  readonly settings: ToolSettingsStore;
}

export interface ToolSettingsBarHandle {
  /** Removes the bar and its listeners. */
  dispose(): void;
}

/** The bar's accessible name. */
const BAR_LABEL = 'Tool settings';

/** Injected once; scoped by class names so it cannot restyle the app. */
const BAR_CSS = `
.tool-settings-bar {
  position: fixed;
  left: calc(16px + env(safe-area-inset-left, 0px));
  bottom: calc(16px + env(safe-area-inset-bottom, 0px));
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  background: ${TRAY_BACKGROUND_HEX};
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 14px;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45);
  z-index: 20;
  color: ${PALETTE_SWATCH_RING_HEX};
  font: 12px/1.4 system-ui, -apple-system, sans-serif;
}
/* The readout column is sized for its widest value ("10.5 px" — four glyphs
   plus the unit), not a round number: at 40px the longest size wrapped at the
   space onto a second line and the whole bar grew a row taller as the slider
   crossed a half pixel (M2-14). 52px is that worst case with slack for the
   fallback system font; the slider keeps 1fr so only the readout flexes. */
.tool-settings-field {
  display: grid;
  grid-template-columns: 52px 1fr 52px;
  align-items: center;
  gap: 8px;
}
.tool-settings-field input[type='range'] {
  width: 140px;
  accent-color: ${PALETTE_SWATCH_RING_HEX};
}
.tool-settings-value {
  text-align: right;
  font-variant-numeric: tabular-nums;
  /* A readout is one number and its unit; it must never wrap, or the bar's
     height becomes a function of the slider position. */
  white-space: nowrap;
}
.tool-settings-presets {
  display: flex;
  gap: 6px;
}
.tool-settings-preset {
  min-width: 48px;
  min-height: 48px;
  padding: 0 8px;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 10px;
  background: transparent;
  color: ${PALETTE_SWATCH_RING_HEX};
  font: inherit;
  cursor: pointer;
  touch-action: manipulation;
}
.tool-settings-preset[aria-pressed='true'] {
  background: rgba(255, 255, 255, 0.2);
  border-color: ${PALETTE_SWATCH_RING_HEX};
}
.tool-settings-preset:focus-visible,
.tool-settings-field input:focus-visible {
  outline: 3px solid ${PALETTE_SWATCH_RING_HEX};
  outline-offset: 2px;
}
/* In landscape the palette becomes a left rail (plan §7.6); the settings bar
   moves right of it so the two pieces of chrome never overlap. */
@media (orientation: landscape) and (min-width: 700px) {
  .tool-settings-bar {
    left: calc(148px + env(safe-area-inset-left, 0px));
  }
}
`;

/** The controls, kept so a settings change can repaint them without rebuilding. */
interface Controls {
  readonly size: HTMLInputElement;
  readonly sizeValue: HTMLSpanElement;
  readonly opacity: HTMLInputElement;
  readonly opacityValue: HTMLSpanElement;
  readonly presets: ReadonlyMap<string, HTMLButtonElement>;
}

/**
 * Mounts the bar.
 *
 * @param options - The mount point and the settings store to edit.
 * @returns A handle whose `dispose` removes the bar and its listeners.
 */
export function mountToolSettingsBar(options: ToolSettingsBarOptions): ToolSettingsBarHandle {
  const { parent, settings } = options;
  const style = document.createElement('style');
  style.textContent = BAR_CSS;

  const bar = document.createElement('div');
  bar.className = 'tool-settings-bar';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', BAR_LABEL);

  const sizeField = createSizeField(settings);
  const opacityField = createOpacityField(settings);
  const presetButtons = createPresets(settings);

  bar.append(sizeField.field, opacityField.field, buildPresetRow(presetButtons));
  parent.append(style, bar);

  const controls: Controls = {
    size: sizeField.input,
    sizeValue: sizeField.value,
    opacity: opacityField.input,
    opacityValue: opacityField.value,
    presets: presetButtons,
  };
  const paint = (): void => {
    paintControls(controls, settings);
  };
  paint();
  const unsubscribe = settings.subscribe(paint);

  return {
    dispose(): void {
      unsubscribe();
      bar.remove();
      style.remove();
    },
  };
}

/** Builds the size control, writing the active tool's width. */
function createSizeField(settings: ToolSettingsStore): RangeField {
  return createRangeField({
    label: 'Size',
    min: MIN_WIDTH_PX,
    max: MAX_WIDTH_PX,
    step: 0.5,
    format: (value) => `${String(Math.round(value * 10) / 10)} px`,
    onInput: (value) => {
      settings.setWidth(settings.activeTool(), value);
    },
  });
}

/** Builds the opacity control, writing the active tool's opacity. */
function createOpacityField(settings: ToolSettingsStore): RangeField {
  return createRangeField({
    label: 'Opacity',
    min: MIN_OPACITY,
    max: 1,
    step: 0.05,
    format: (value) => `${String(Math.round(value * 100))}%`,
    onInput: (value) => {
      settings.setOpacity(settings.activeTool(), value);
    },
  });
}

/** Builds the preset buttons, keyed by preset id. */
function createPresets(settings: ToolSettingsStore): ReadonlyMap<string, HTMLButtonElement> {
  const buttons = new Map<string, HTMLButtonElement>();
  for (const preset of PEN_PRESETS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tool-settings-preset';
    button.textContent = preset.name;
    button.title = preset.description;
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('data-preset', preset.id);
    button.addEventListener('click', () => {
      settings.setPreset(settings.activeTool(), preset.id);
    });
    buttons.set(preset.id, button);
  }
  return buttons;
}

/** Wraps the preset buttons in their labelled group. */
function buildPresetRow(buttons: ReadonlyMap<string, HTMLButtonElement>): HTMLElement {
  const group = document.createElement('div');
  group.className = 'tool-settings-presets';
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', 'Pen preset');
  for (const button of buttons.values()) {
    group.append(button);
  }
  return group;
}

/** Repaints the controls from the active tool's settings. */
function paintControls(controls: Controls, settings: ToolSettingsStore): void {
  const values = settings.forTool(settings.activeTool());
  controls.size.value = String(values.widthPx);
  controls.sizeValue.textContent = `${String(Math.round(values.widthPx * 10) / 10)} px`;
  controls.opacity.value = String(values.opacity);
  controls.opacityValue.textContent = `${String(Math.round(values.opacity * 100))}%`;
  for (const [id, button] of controls.presets) {
    button.setAttribute('aria-pressed', id === values.preset ? 'true' : 'false');
  }
}

/** One labelled range control plus its live readout. */
interface RangeField {
  readonly field: HTMLElement;
  readonly input: HTMLInputElement;
  readonly value: HTMLSpanElement;
}

/**
 * Builds a labelled range input.
 *
 * The label is a real `<label for>` rather than `aria-label` alone, so the
 * control is discoverable by both assistive tech and click-to-focus.
 *
 * @param options - Label, bounds, step, display format, and the write callback.
 * @returns The row, its input, and its readout.
 */
function createRangeField(options: {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly format: (value: number) => string;
  readonly onInput: (value: number) => void;
}): RangeField {
  const { label, min, max, step, format, onInput } = options;
  const field = document.createElement('div');
  field.className = 'tool-settings-field';

  const id = `tool-setting-${label.toLowerCase()}`;
  const text = document.createElement('label');
  text.htmlFor = id;
  text.textContent = label;

  const input = document.createElement('input');
  input.type = 'range';
  input.id = id;
  input.min = String(min);
  input.max = String(max);
  input.step = String(step);
  input.setAttribute('data-control', label.toLowerCase());
  input.addEventListener('input', () => {
    onInput(Number(input.value));
  });

  const value = document.createElement('span');
  value.className = 'tool-settings-value';
  value.textContent = format(Number(input.value));

  field.append(text, input, value);
  return { field, input, value };
}
