/**
 * Size and preset controls for the active tool (plan §7.5; M2-14).
 *
 * Plan §7.6's rule decides the whole shape: **opacity is a tool setting, never a
 * per-swatch value**, and **colour is per tool**. So this bar edits whichever
 * tool is active — switching to the eraser moves the controls onto the eraser's
 * own size, and there is one bar rather than a set per tool. The colour has its
 * own control (the tray and the chip), so the bar deals only in size and preset.
 *
 * **The size is a circle, not a number.** The old readout said "10.5 px", which
 * is accurate and abstract: the user had to imagine what ten and a half pixels
 * looks like. The circle *is* that width, drawn at the thickness the tool will
 * paint, with the tool's stored colour and opacity, so the control shows the mark
 * rather than describing it. The slider, the label, and the circle's exact value
 * in `aria-valuetext` keep it adjustable and accessible.
 *
 * **Opacity is not on the bar.** The plan wants opacity to stay a tool setting
 * (§7.6) but the everyday case is the preset: Ink, Pencil, and Marker carry
 * their own opacity, and a separate slider asked a child to reason about a
 * percentage. The preset buttons still *set* opacity through the store, so the
 * setting is unchanged in the model and in the file-independent state; it is
 * simply not a second number the UI exposes. Nothing here reads or writes an
 * opacity control because there is none.
 *
 * Accessibility and the interaction rules it implements:
 *
 * - **A real range input with a name**, so a keyboard user can change size and a
 *   screen reader announces "Size, 10.5 pixels".
 * - **A live preview** in the tool's colour, with the exact value in
 *   `aria-valuetext` and a tooltip, so hiding the number hides nothing from
 *   assistive tech or a hover.
 * - **Presets as pressed buttons**, mirroring the tray's swatch pattern. Each
 *   shows a glyph of its mark rather than its name; the name is the accessible
 *   name, so the four presets stay distinguishable to assistive tech, voice, and
 *   tests (`tool-preset-icon.ts`).
 * - **Writes flow through the settings store**, which clamps and persists; this
 *   file holds no state of its own and never touches the scene.
 *
 * The controls are plain DOM for the same reason the tray is (AGENTS.md §7):
 * static chrome must not put a framework in charge of scene-adjacent state.
 */

import {
  MAX_WIDTH_PX,
  MIN_WIDTH_PX,
  PALETTE_SWATCH_RING_HEX,
  TRAY_BACKGROUND_HEX,
  type ToolSettingsStore,
} from '../tool-settings/index.ts';
import { PEN_PRESETS } from '../scene/index.ts';
import { previewSpec } from './tool-size-preview.ts';
import { mountPresetIcon } from './tool-preset-icon.ts';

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
  touch-action: pan-x pan-y;
  z-index: 20;
  color: ${PALETTE_SWATCH_RING_HEX};
  font: 12px/1.4 system-ui, -apple-system, sans-serif;
}
/* The trailing column is the live size circle. It reserves the largest preview
   (MAX_WIDTH_PX, 64 px) so dragging the slider cannot reflow the bar, and the
   circle is centred in it. */
.tool-settings-field {
  display: grid;
  grid-template-columns: 52px 1fr 72px;
  align-items: center;
  gap: 8px;
}
.tool-settings-field input[type='range'] {
  width: 140px;
  accent-color: ${PALETTE_SWATCH_RING_HEX};
}
.tool-settings-preview {
  width: 72px;
  height: 72px;
  display: grid;
  place-items: center;
}
/* One element, resized by the painter to exactly the tool's width: at the
   minimum it is a half-pixel disc, at the maximum a 64 px one. The ring keeps
   even a hairline visible on the dark bar; it is drawn outside the box, so it
   does not change the disc's measured diameter. */
.tool-settings-preview-disc {
  border-radius: 50%;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.45);
}
.tool-settings-presets {
  display: flex;
  gap: 6px;
}
.tool-settings-preset {
  min-width: 48px;
  min-height: 48px;
  padding: 0;
  display: grid;
  place-items: center;
  border: 1px solid rgba(255, 255, 255, 0.28);
  border-radius: 10px;
  background: transparent;
  color: ${PALETTE_SWATCH_RING_HEX};
  font: inherit;
  cursor: pointer;
  touch-action: pan-x pan-y;
}
/* The glyph is drawn in the current colour so it follows the button's text
   colour, including the pressed state's brighter foreground. */
.tool-settings-preset svg {
  display: block;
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
  readonly preview: HTMLSpanElement;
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
  const presetButtons = createPresets(settings);

  bar.append(sizeField.field, buildPresetRow(presetButtons));
  parent.append(style, bar);

  const controls: Controls = {
    size: sizeField.input,
    preview: sizeField.preview,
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

/** Builds the size row, writing the active tool's width. */
function createSizeField(settings: ToolSettingsStore): PreviewField {
  return createRangeField({
    label: 'Size',
    min: MIN_WIDTH_PX,
    max: MAX_WIDTH_PX,
    step: 0.5,
    format: formatWidth,
    onInput: (value) => {
      settings.setWidth(settings.activeTool(), value);
    },
  });
}

/**
 * Builds the preset buttons, keyed by preset id.
 *
 * Each button shows a glyph rather than its name (see `tool-preset-icon.ts`). The
 * name survives as the accessible name and the tooltip, so the button is not a
 * nameless picture to a screen reader, a voice user, or a test — and the selection
 * is still `aria-pressed`, never the glyph alone. The button is decorative inside
 * and a 48 pt target outside, per plan §7.6 and AGENTS.md §15.
 */
function createPresets(settings: ToolSettingsStore): ReadonlyMap<string, HTMLButtonElement> {
  const buttons = new Map<string, HTMLButtonElement>();
  for (const preset of PEN_PRESETS) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tool-settings-preset';
    button.title = preset.description;
    button.setAttribute('aria-label', preset.name);
    button.setAttribute('aria-pressed', 'false');
    button.setAttribute('data-preset', preset.id);
    mountPresetIcon(document, button, preset.id);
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

/**
 * Repaints the controls from the active tool's settings.
 *
 * The circle shows exactly what the next stroke will paint: the tool's stored
 * width, colour, and opacity — the same values `createStyleResolver` hands the
 * style table. Reading any of them from somewhere else (a preset default, a
 * floor) would let the preview disagree with the ink.
 */
function paintControls(controls: Controls, settings: ToolSettingsStore): void {
  const values = settings.forTool(settings.activeTool());
  const preview = previewSpec(values);
  controls.size.value = String(values.widthPx);
  controls.size.setAttribute('aria-valuetext', formatWidth(values.widthPx));
  controls.size.title = formatWidth(values.widthPx);
  controls.preview.style.width = `${String(preview.diameterPx)}px`;
  controls.preview.style.height = `${String(preview.diameterPx)}px`;
  controls.preview.style.background = preview.colorHex;
  controls.preview.style.opacity = String(preview.opacity);
  for (const [id, button] of controls.presets) {
    button.setAttribute('aria-pressed', id === values.preset ? 'true' : 'false');
  }
}

/** The human width used in `aria-valuetext` and the tooltip, e.g. "10.5 px". */
function formatWidth(widthPx: number): string {
  return `${String(Math.round(widthPx * 10) / 10)} px`;
}

/** One labelled range control with its live size preview. */
interface PreviewField {
  readonly field: HTMLElement;
  readonly input: HTMLInputElement;
  /** The circle whose box is resized to the tool's width. */
  readonly preview: HTMLSpanElement;
}

/**
 * Builds a labelled range input with the live size circle in its trailing slot.
 *
 * The label is a real `<label for>` rather than `aria-label` alone, so the
 * control is discoverable by both assistive tech and click-to-focus. The exact
 * numeric value lives in the input's `aria-valuetext` and tooltip rather than a
 * visible readout: the circle shows the size, the text keeps it precise for a
 * screen reader and for hover.
 *
 * @param options - Label, bounds, step, value format, and the write callback.
 * @returns The row, its input, and the preview element to paint.
 */
function createRangeField(options: {
  readonly label: string;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly format: (value: number) => string;
  readonly onInput: (value: number) => void;
}): PreviewField {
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
  input.value = String(min);
  input.setAttribute('data-control', label.toLowerCase());
  input.setAttribute('aria-valuetext', format(min));
  input.addEventListener('input', () => {
    onInput(Number(input.value));
  });

  // The slot is the grid's fixed trailing column, so the preview can grow to
  // the largest size without moving the slider. The circle is decorative: the
  // input already carries the value for assistive tech.
  const slot = document.createElement('span');
  slot.className = 'tool-settings-preview';
  slot.setAttribute('aria-hidden', 'true');
  const preview = document.createElement('span');
  preview.className = 'tool-settings-preview-disc';
  slot.append(preview);

  field.append(text, input, slot);
  return { field, input, preview };
}
