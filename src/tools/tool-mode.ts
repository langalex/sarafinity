/**
 * Which drawing tool is active (plan §7, M2-9).
 *
 * A discriminated union rather than a boolean `isErasing` (AGENTS.md §3): M3 adds
 * the brush and text tools, and every switch over the active tool must then fail
 * to compile instead of silently treating a brush as a pen.
 *
 * The keyboard shortcuts are the plan's convention (§7.5 "keyboard shortcuts"),
 * matching the industry standard so muscle memory transfers: `p` for pen, `e` for
 * eraser. The tool never changes on a modifier — ctrl/meta combinations belong to
 * the browser except the editing ones, which `input/keyboard.ts` owns.
 */

/** The tools a document can be edited with today. */
export type ToolKind = 'pen' | 'eraser';

/** Keyboard shortcuts for tool selection, keyed by `KeyboardEvent.key`. */
const TOOL_SHORTCUTS: Readonly<Record<string, ToolKind>> = {
  p: 'pen',
  P: 'pen',
  e: 'eraser',
  E: 'eraser',
};

/**
 * Maps a key press to a tool selection.
 *
 * @param key - `KeyboardEvent.key`, in either its shifted or unshifted spelling.
 * @returns The tool to select, or `undefined` when the key is not a tool shortcut.
 */
export function toolForShortcut(key: string): ToolKind | undefined {
  return TOOL_SHORTCUTS[key];
}
