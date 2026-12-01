/**
 * Public surface of the `tool-settings` module (plan §4.1, §7.5, §7.6).
 *
 * The app's *settings*, not its document: palette data, the shade sheet, the
 * recents row, and per-tool colour/width/opacity with `localStorage` persistence.
 * Nothing here is part of the file format, and nothing here imports scene or
 * render state — a colour change touches no scene object and invalidates no tile
 * (plan §7.6). The `ui` module renders these as a pure projection.
 *
 * Colours cross this boundary as resolved sRGB hex (`#rrggbb`), never as a
 * palette index, which is what makes a palette edit a document-compatible
 * additive change.
 */

export {
  PALETTE,
  PALETTE_SWATCH_RING_HEX,
  TRAY_BACKGROUND_HEX,
  findPaletteEntry,
  paletteEntryForShortcut,
  type FixedPaletteSlot,
  type PaletteEntry,
} from './palette.ts';
export {
  GRAYSCALE_ROW,
  SHADE_COUNT_PER_SIDE,
  buildShadeSheet,
  mixWithBlack,
  mixWithWhite,
  type ShadeRole,
  type ShadeSheetEntry,
} from './shades.ts';
export { PRINT_SAFE_MAX_CHROMA, isPrintSafeHex, printGamutDeltaE } from './print-gamut.ts';
export { RECENTS_LIMIT, RecentsList } from './recents.ts';
export {
  DEFAULT_TOOL_SETTINGS,
  InMemorySettingsStorage,
  MAX_WIDTH_PX,
  MIN_OPACITY,
  MIN_WIDTH_PX,
  SETTINGS_VERSION,
  TOOL_SETTINGS_STORAGE_KEY,
  ToolSettingsStore,
  clampOpacity,
  clampWidthPx,
  parseStoredSettings,
  type SettingsState,
  type SettingsStorage,
  type ToolSettings,
} from './tool-settings.ts';
export {
  createLocalStorage,
  findLocalStorage,
  type StorageFailureSink,
  type StorageLike,
} from './local-storage.ts';
