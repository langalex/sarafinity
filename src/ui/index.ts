/**
 * Public surface of the `ui` module (plan §4.1, §7.6).
 *
 * Chrome that renders app settings as a projection. It reads `tool-settings`
 * and never scene or render state, so a UI change cannot invalidate a tile
 * (AGENTS.md §7). The one component today is the colour tray, which writes the
 * chosen hex back through `ToolSettingsStore`.
 */

export {
  mountPaletteTray,
  type PaletteTrayHandle,
  type PaletteTrayOptions,
} from './palette-tray.ts';
