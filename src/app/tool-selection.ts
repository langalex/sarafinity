/**
 * The active tool and how it is switched.
 *
 * The selection is mutable state shared by the tool host, the session, and the
 * input router, so it is one object rather than a copy in each. Extracted from
 * `drawing.ts` to keep that file inside the AGENTS.md §6 size limit, and because
 * "which tool is active" is a distinct concern from "how a session is assembled".
 */

import type { ToolSession, ToolKind, WorldPoint } from '../tools/index.ts';
import type { ToolSettingsStore } from '../tool-settings/index.ts';

/** Mutable tool selection plus the eraser cursor position. */
export interface ToolSelection {
  current: ToolKind;
  /** The eraser cursor's world position; `null` while hidden. */
  cursor: WorldPoint | null;
}

/** Collaborators tool switching needs. */
export interface ToolSelectionDeps {
  readonly session: ToolSession;
  readonly toolState: ToolSelection;
  readonly settings: ToolSettingsStore;
  readonly requestFrame: () => void;
}

/**
 * Switches the active tool.
 *
 * Three rules, in order:
 *
 * 1. **A stroke in progress belongs to the tool that started it.** Switching
 *    mid-gesture discards it rather than committing it as the new tool.
 * 2. **The settings store follows the tool**, because colour is per tool: the
 *    tray's highlight and the next stroke's colour must move together.
 * 3. **Leaving the eraser hides its cursor**, or the ring follows the pointer
 *    as stale chrome.
 *
 * @param deps - The tool session, selection, settings, and frame wake.
 * @param tool - The tool to select.
 */
export function selectTool(deps: ToolSelectionDeps, tool: ToolKind): void {
  const { session, toolState, settings, requestFrame } = deps;
  if (toolState.current === tool) {
    return;
  }
  session.cancel();
  toolState.current = tool;
  settings.setActiveTool(tool);
  if (tool !== 'eraser') {
    toolState.cursor = null;
  }
  requestFrame();
}
