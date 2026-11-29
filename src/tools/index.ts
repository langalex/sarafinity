/**
 * Public surface of the `tools` module (plan §4.1).
 *
 * Tools turn normalized input into scene objects and never touch the renderer:
 * a tool produces geometry, the caller decides when to commit and repaint
 * (AGENTS.md §7). `ToolSession` is the commit path; `PenTool` is the geometry
 * collector behind it.
 */

export { PenTool, type PenSample, type PenToolOptions } from './pen-tool.ts';
export { ToolSession, type CommitResult, type ToolSessionOptions } from './tool-session.ts';
export { EraserTool, type EraserToolOptions, type WorldPoint } from './eraser-tool.ts';
export { toolForShortcut, type ToolKind } from './tool-mode.ts';
