/**
 * Turning a tool's settings into a row in the document's style table.
 *
 * This is the one place that has both the app's `tool-settings` and the scene's
 * `StyleTable`; neither may import the other (AGENTS.md §7 — settings are app
 * state, `scene` is a leaf). Extracted from `drawing.ts` so that file stays
 * inside the AGENTS.md §6 size limit, and because this policy is subtle enough
 * to deserve its own documentation rather than being buried in an assembly
 * function.
 *
 * Four rules it encodes:
 *
 * - **Blend is implied by the preset, not chosen freely.** The user picks a
 *   preset (ink/pencil/marker) and that preset owns the blend mode: a marker is
 *   always `multiply`. Letting blend float independently would let the UI build a
 *   "pencil that multiplies", which is not a thing the plan defines.
 * - **The width is converted from screen pixels to world units at this zoom**
 *   (ADR 0008). The setting is what the user should see under the pen, so it is
 *   divided by the camera zoom before it reaches the style table: at 4× zoom an
 *   8 px setting stores 2 world units, and the committed stroke looks the same
 *   thickness as one drawn at 1×. `scene` only ever knows world widths, so the
 *   conversion lives here, at the seam that has both the settings and the camera.
 * - **Interning is value-deduplicated**, so the table stays small and a commit
 *   costs a `Map` lookup in the common case.
 * - **Nothing is mutated.** An existing stroke holds its own style id; interning
 *   a new row cannot reach it (plan §7.6), and the same zoom therefore does not
 *   rewrite previously committed ink.
 */

import type { CameraState } from '../camera/index.ts';
import { penPreset, type StyleTable } from '../scene/index.ts';
import type { ToolKind } from '../tools/index.ts';
import type { ToolSettingsStore, ToolSettings } from '../tool-settings/index.ts';

/**
 * Builds a resolver from tool kind to an interned style id.
 *
 * @param styles - The document's style table.
 * @param settings - The user's per-tool settings.
 * @param camera - Reads the current camera; its zoom converts the width.
 * @returns A resolver that interns the active tool's current settings.
 */
export function createStyleResolver(
  styles: StyleTable,
  settings: ToolSettingsStore,
  camera: () => CameraState,
): (tool: ToolKind) => number {
  return (tool: ToolKind): number => {
    const values: ToolSettings = settings.forTool(tool);
    const preset = penPreset(values.preset);
    // `screen = world × zoom`, so the on-screen setting divided by zoom is the
    // world width that renders at that thickness (ADR 0008). The camera clamps
    // zoom to [0.02, 16384] (ADR 0012); guarding here keeps a mis-wired camera
    // callback from handing `NaN` to the style table, which would reject the
    // commit.
    const zoom = camera().zoom;
    const widthWorld = values.widthPx / (Number.isFinite(zoom) && zoom > 0 ? zoom : 1);
    return styles.intern({
      colorHex: values.colorHex,
      opacity: values.opacity,
      widthWorld,
      blend: preset.blend,
      preset: preset.id,
    });
  };
}
