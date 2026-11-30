/**
 * Public surface of the `ui` module (plan §4.1, §7.6).
 *
 * Chrome that renders app state as a projection. The tray reads and writes
 * `tool-settings`; the history bar reads the undo stack's availability through
 * callbacks the app supplies. Neither imports scene or render state directly,
 * so a UI change cannot invalidate a tile (AGENTS.md §7).
 */

export {
  mountPaletteTray,
  type PaletteTrayHandle,
  type PaletteTrayOptions,
} from './palette-tray.ts';
export {
  mountHistoryBar,
  type HistoryBarHandle,
  type HistoryBarOptions,
  type HistoryControls,
} from './history-bar.ts';
