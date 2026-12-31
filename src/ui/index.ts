/**
 * Public surface of the `ui` module (plan §4.1, §7.6).
 *
 * Chrome that renders app state as a projection. The colour controls (chip,
 * tray, shade sheet) and the settings bar read and write `tool-settings`; the
 * history bar reads the undo stack's availability through callbacks the app
 * supplies. None imports scene or render state directly, so a UI change cannot
 * invalidate a tile (AGENTS.md §7).
 */

export {
  mountPaletteTray,
  type PaletteTrayHandle,
  type PaletteTrayOptions,
} from './palette-tray.ts';
export {
  mountColourControls,
  type ColourControlsHandle,
  type ColourControlsOptions,
} from './colour-controls.ts';
export {
  mountCurrentColourChip,
  CURRENT_COLOUR_CHIP_LABEL,
  type CurrentColourChipHandle,
  type CurrentColourChipOptions,
} from './current-colour-chip.ts';
export { mountShadeSheet, type ShadeSheetHandle, type ShadeSheetOptions } from './shade-sheet.ts';
export { buildSheetContent, type ChooseWith } from './shade-sheet-content.ts';
export {
  mountToolSettingsBar,
  type ToolSettingsBarHandle,
  type ToolSettingsBarOptions,
} from './tool-settings-bar.ts';
export { SWATCH_CSS, checkColorFor, createSwatch, type SwatchSpec } from './swatch.ts';
export {
  mountHistoryBar,
  type HistoryBarHandle,
  type HistoryBarOptions,
  type HistoryControls,
} from './history-bar.ts';
export {
  ERASE_ALL_LABEL,
  mountEraseAllButton,
  type EraseAllButtonHandle,
  type EraseAllButtonOptions,
  type EraseAllControls,
} from './erase-all-button.ts';
export {
  mountGalleryScreen,
  type GalleryCardView,
  type GalleryScreenHandle,
  type GalleryScreenOptions,
  type GalleryScreenState,
} from './gallery-screen.ts';
export {
  GALLERY_BUTTON_LABEL,
  mountGalleryButton,
  type GalleryButtonHandle,
  type GalleryButtonOptions,
} from './gallery-button.ts';
export {
  SAVE_ERROR_BANNER_LABEL,
  mountSaveErrorBanner,
  watchSaveError,
  type SaveErrorBannerHandle,
  type SaveErrorBannerOptions,
  type SaveErrorStatusView,
} from './save-error-banner.ts';
export {
  mountInstallHint,
  readInstallHintEnvironment,
  shouldShowInstallHint,
  type InstallHintEnvironment,
  type InstallHintHandle,
  type InstallHintOptions,
} from './install-hint.ts';
