/**
 * Per-tool settings and their persistence (plan §7.5, §7.6; M2-14).
 *
 * Three product rules from plan §7.5–7.6 decide this module's shape:
 *
 * - **Colour is per tool, not per document.** Switching from pen to brush keeps
 *   each tool's own last colour; the tray always edits the *active* tool's colour
 *   (plan §7.6 "Rules that keep it simple"). The easiest way to get this wrong is
 *   a single global `currentColor`, so there isn't one.
 * - **Opacity is a tool setting, never per swatch.** One value per tool. Plan
 *   §7.6 is explicit that "light blue" and "blue at 30%" must not become two
 *   indistinguishable things for a child.
 * - **Settings live in the app, not the document.** They persist to
 *   `localStorage` and are absent from the file format. Changing colour therefore
 *   "invalidates no tiles and touches no scene objects" (plan §7.6): this module
 *   never imports scene state, and the app re-interns a style on the next commit
 *   instead.
 *
 * The width is a **screen-space** size, in CSS pixels, not a world-space one
 * (ADR 0008). "Size" means how thick the line looks under the pen, which should
 * not change because the canvas happens to be zoomed. The app converts it to
 * world units at commit time (`widthPx / zoom`), so a given setting draws the
 * same on-screen thickness at any zoom; the committed stroke then scales with
 * zoom like ink on paper. `scene` still stores only world widths — this module
 * must not import the camera, so the conversion lives at the app's seam.
 *
 * Storage is a trust boundary (AGENTS.md §14): a value written by an older build
 * or edited by hand must not crash the tray at boot, and a full quota must cost
 * the user persistence, never their choice. Both paths are tested.
 *
 * Colour is stored as resolved sRGB hex and validated here for the same reason
 * `scene/styles.ts` validates it: the value ends up in a style row that the print
 * path parses.
 */

import { isPenPresetId, penPreset, type PenPresetId } from '../scene/index.ts';
import type { ToolKind } from '../tools/index.ts';
import { RecentsList } from './recents.ts';

/** Width range in CSS pixels. Below 0.5 a stroke is a hairline; above 64 it is a blob. */
export const MIN_WIDTH_PX = 0.5;
export const MAX_WIDTH_PX = 64;
/** Opacity floor. Zero would make a stroke invisible while still undoable. */
export const MIN_OPACITY = 0.05;

/** One tool's settings: colour, width, opacity, and preset. */
export interface ToolSettings {
  /** Resolved sRGB, `#rrggbb`. This is what becomes a style's colour. */
  readonly colorHex: string;
  /**
   * Thickness in CSS pixels at the current zoom — screen space, not world space.
   * The app divides by zoom to store world units (ADR 0008).
   */
  readonly widthPx: number;
  readonly opacity: number;
  /**
   * The pen preset (M2-10).
   *
   * Part of the settings rather than derived from the tool, because M3's brush is
   * a different `ToolKind` that will reuse the pen presets for its own defaults;
   * making the preset a per-tool value is what lets the tray offer it without a
   * second enum.
   */
  readonly preset: PenPresetId;
}

/** Everything this module persists. */
export interface SettingsState {
  readonly activeTool: ToolKind;
  readonly pen: ToolSettings;
  readonly eraser: ToolSettings;
  /** Non-palette colours, newest first, at most five. */
  readonly recents: readonly string[];
}

/**
 * Persisted schema version.
 *
 * v1 stored the width as `widthWorld` in world units; v2 stores `widthPx` in
 * screen pixels (ADR 0008). The numeric value migrates unchanged — a world unit
 * was one CSS pixel at 100% zoom — so only the field name moved. The storage key
 * keeps the `.v1` suffix deliberately: it is a stable namespace, and renaming it
 * would strand every existing user's settings instead of migrating them.
 */
export const SETTINGS_VERSION = 2;

/** The storage key. Namespaced so a future app can coexist with this one. */
const STORAGE_KEY = 'sarafinity.tool-settings.v1';

/**
 * The state a fresh install starts with.
 *
 * Black ink on the pen, per plan §7.6: "Default color on first launch is black;
 * the pen is selected and ready to draw. A kid can draw without touching
 * anything but the canvas."
 */
export const DEFAULT_TOOL_SETTINGS: SettingsState = {
  activeTool: 'pen',
  pen: { colorHex: '#1A1A1A', widthPx: 3, opacity: 1, preset: 'ink' },
  eraser: { colorHex: '#1A1A1A', widthPx: 3, opacity: 1, preset: 'ink' },
  recents: [],
};

const HEX_PATTERN = /^#[0-9a-fA-F]{6}$/;

/**
 * The narrow storage surface this module uses.
 *
 * A structural interface rather than `Storage` so tests can drive a fake without
 * a DOM, and so a quota error can be simulated. The app passes `localStorage`.
 */
export interface SettingsStorage {
  read(): string | null;
  /** @throws when the store is full or blocked; the caller treats that as non-fatal. */
  write(serialised: string): void;
}

/** An in-memory storage double, also useful when `localStorage` is unavailable. */
export class InMemorySettingsStorage implements SettingsStorage {
  private value: string | null = null;

  read(): string | null {
    return this.value;
  }

  write(serialised: string): void {
    this.value = serialised;
  }
}

/**
 * Clamps a width into the usable range.
 *
 * A non-finite value falls back to the default rather than to a clamp bound: a
 * `NaN` converted to world units would be rejected at style intern time, and the
 * user would lose their colour change to an unrelated error.
 *
 * @param widthPx - The requested width in CSS pixels.
 * @returns A finite width inside `[MIN_WIDTH_PX, MAX_WIDTH_PX]`.
 */
export function clampWidthPx(widthPx: number): number {
  if (!Number.isFinite(widthPx)) {
    return DEFAULT_TOOL_SETTINGS.pen.widthPx;
  }
  return Math.min(MAX_WIDTH_PX, Math.max(MIN_WIDTH_PX, widthPx));
}

/**
 * Clamps an opacity into `[MIN_OPACITY, 1]`.
 *
 * @param opacity - The requested opacity.
 * @returns A finite opacity, with `NaN` falling back to fully opaque.
 */
export function clampOpacity(opacity: number): number {
  if (!Number.isFinite(opacity)) {
    return 1;
  }
  return Math.min(1, Math.max(MIN_OPACITY, opacity));
}

/**
 * Validates a colour, normalising nothing.
 *
 * Case is preserved: the palette declares uppercase and the shade sheet emits
 * uppercase, but a lowercase value is a different string in the style table's
 * dedupe key, so silently changing a user's stored value would split one colour
 * into two style rows.
 */
function readColor(value: unknown, fallback: string): string {
  return typeof value === 'string' && HEX_PATTERN.test(value) ? value : fallback;
}

/**
 * Reads the width, falling back to a v1 `widthWorld` field.
 *
 * A v1 blob stored the width in world units. One world unit was one CSS pixel at
 * 100% zoom, so the numeric value carries over unchanged; a v2 `widthPx` wins
 * when both are present, so a re-saved blob is not re-migrated.
 */
function readWidthPx(record: Record<string, unknown>, fallback: number): number {
  const width = record['widthPx'] ?? record['widthWorld'];
  return typeof width === 'number' ? clampWidthPx(width) : fallback;
}

/** Reads a settings group, keeping every valid field and falling back per field. */
function readToolSettings(value: unknown, fallback: ToolSettings): ToolSettings {
  if (typeof value !== 'object' || value === null) {
    return fallback;
  }
  const record: Record<string, unknown> = { ...value };
  const opacity = record['opacity'];
  const preset = record['preset'];
  return {
    colorHex: readColor(record['colorHex'], fallback.colorHex),
    widthPx: readWidthPx(record, fallback.widthPx),
    opacity: typeof opacity === 'number' ? clampOpacity(opacity) : fallback.opacity,
    preset: isPenPresetId(preset) ? preset : fallback.preset,
  };
}

/**
 * Parses a stored blob into usable settings, never throwing.
 *
 * Per-field fallback rather than all-or-nothing: a build that changed the width
 * range should not cost the user their colour. Every rejection is a documented
 * default, not a guess.
 *
 * @param serialised - Whatever was in storage, or `null`.
 * @returns Fresh settings, safe to mutate through the store.
 */
export function parseStoredSettings(serialised: string | null): SettingsState {
  if (serialised === null) {
    return freshDefaults();
  }
  let decoded: unknown;
  try {
    decoded = JSON.parse(serialised);
  } catch (error) {
    // A corrupt blob is expected on this boundary (AGENTS.md §14 "treat every
    // imported file as hostile"); falling back to defaults is the recovery.
    void error;
    return freshDefaults();
  }
  if (typeof decoded !== 'object' || decoded === null || Array.isArray(decoded)) {
    return freshDefaults();
  }
  const record: Record<string, unknown> = { ...decoded };
  const activeTool = record['activeTool'];
  const recents = record['recents'];
  return {
    activeTool: activeTool === 'eraser' ? 'eraser' : 'pen',
    pen: readToolSettings(record['pen'], DEFAULT_TOOL_SETTINGS.pen),
    eraser: readToolSettings(record['eraser'], DEFAULT_TOOL_SETTINGS.eraser),
    recents: Array.isArray(recents)
      ? RecentsList.from(
          recents.filter((entry): entry is string => typeof entry === 'string'),
        ).entries()
      : [],
  };
}

/** Builds a detached copy of the defaults, so a caller cannot mutate them. */
function freshDefaults(): SettingsState {
  return {
    activeTool: DEFAULT_TOOL_SETTINGS.activeTool,
    pen: { ...DEFAULT_TOOL_SETTINGS.pen },
    eraser: { ...DEFAULT_TOOL_SETTINGS.eraser },
    recents: [],
  };
}

/**
 * The current settings plus a change subscription.
 *
 * Not a Svelte store: the UI subscribes via {@link subscribe} and reads via the
 * getters, so the tray is a pure projection of this object and nothing in the
 * drawing or render path depends on it (AGENTS.md §7 "UI must never own scene
 * state" — and equally, settings must never own document state).
 */
export class ToolSettingsStore {
  private state: SettingsState;
  private readonly storage: SettingsStorage;
  private readonly listeners = new Set<() => void>();
  private readonly recentColors: RecentsList;

  /**
   * @param storage - Where to persist; a fake in tests.
   */
  constructor(storage: SettingsStorage) {
    this.storage = storage;
    this.state = parseStoredSettings(storage.read());
    this.recentColors = RecentsList.from(this.state.recents);
  }

  /** The pen's settings. */
  pen(): ToolSettings {
    return this.state.pen;
  }

  /** The eraser's settings. */
  eraser(): ToolSettings {
    return this.state.eraser;
  }

  /** Settings for a tool, by kind. */
  forTool(tool: ToolKind): ToolSettings {
    return tool === 'eraser' ? this.state.eraser : this.state.pen;
  }

  /** Which tool the tray is editing. */
  activeTool(): ToolKind {
    return this.state.activeTool;
  }

  /** The recents row. */
  recents(): RecentsList {
    return this.recentColors;
  }

  /**
   * Sets a tool's colour.
   *
   * @param tool - Which tool to change.
   * @param colorHex - `#rrggbb`; see {@link readColor} on case preservation.
   * @throws RangeError when the colour is not a hex value.
   */
  setColor(tool: ToolKind, colorHex: string): void {
    if (!HEX_PATTERN.test(colorHex)) {
      throw new RangeError(`settings: colorHex must be #rrggbb, got ${colorHex}`);
    }
    this.updateTool(tool, { ...this.forTool(tool), colorHex });
  }

  /**
   * Switches a tool to a pen preset.
   *
   * Choosing a preset sets its opacity as well as its id: a pencil selected with
   * the marker's 0.4 opacity would be a fourth appearance the plan does not
   * define. The opacity remains a separate field so a future tool UI can tune it
   * (`setOpacity`), but the v1 pen bar has no opacity slider — the preset is the
   * user-facing write (ADR 0013).
   *
   * @param tool - Which tool to change.
   * @param preset - A shipped preset id.
   * @throws RangeError when the preset is not one this build ships.
   */
  setPreset(tool: ToolKind, preset: PenPresetId): void {
    const values = penPreset(preset);
    this.updateTool(tool, {
      ...this.forTool(tool),
      preset: values.id,
      opacity: values.opacity,
    });
  }

  /**
   * Sets a tool's width, clamped.
   *
   * @param tool - Which tool to change.
   * @param widthPx - The requested on-screen width in CSS pixels.
   */
  setWidth(tool: ToolKind, widthPx: number): void {
    this.updateTool(tool, { ...this.forTool(tool), widthPx: clampWidthPx(widthPx) });
  }

  /**
   * Sets a tool's opacity, clamped.
   *
   * @param tool - Which tool to change.
   * @param opacity - The requested opacity.
   */
  setOpacity(tool: ToolKind, opacity: number): void {
    this.updateTool(tool, { ...this.forTool(tool), opacity: clampOpacity(opacity) });
  }

  /**
   * Records a colour chosen from the shade sheet in the recents row.
   *
   * @param colorHex - The colour.
   * @throws RangeError when the colour is not a hex value.
   */
  recordRecent(colorHex: string): void {
    this.recentColors.record(colorHex);
    this.commit({ ...this.state, recents: this.recentColors.entries() });
  }

  /**
   * Sets the active tool, so a reload restores the tray's target.
   *
   * @param tool - The tool to select.
   */
  setActiveTool(tool: ToolKind): void {
    if (this.state.activeTool === tool) {
      return;
    }
    this.commit({ ...this.state, activeTool: tool });
  }

  /**
   * Subscribes to changes.
   *
   * @param listener - Called after every actual change.
   * @returns An unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Applies a change to one tool's settings. */
  private updateTool(tool: ToolKind, next: ToolSettings): void {
    const current = this.forTool(tool);
    if (
      current.colorHex === next.colorHex &&
      current.widthPx === next.widthPx &&
      current.opacity === next.opacity &&
      current.preset === next.preset
    ) {
      return;
    }
    this.commit({
      ...this.state,
      pen: tool === 'eraser' ? this.state.pen : next,
      eraser: tool === 'eraser' ? next : this.state.eraser,
    });
  }

  /**
   * Stores the new state, persists it, and notifies.
   *
   * Persistence is best-effort: a full or blocked `localStorage` must not cost
   * the user the change they just made, only its survival across reloads. The
   * in-memory state is what the tray renders.
   */
  private commit(next: SettingsState): void {
    this.state = next;
    try {
      this.storage.write(JSON.stringify({ version: SETTINGS_VERSION, ...next }));
    } catch (error) {
      // A quota or privacy-mode failure is expected on this boundary and is
      // non-fatal; there is no user-facing action beyond "it will not persist".
      void error;
    }
    for (const listener of this.listeners) {
      listener();
    }
  }
}

/** The `localStorage` key, exported for a test or a future migration. */
export const TOOL_SETTINGS_STORAGE_KEY = STORAGE_KEY;
