/**
 * The dependencies `createDrawingSession` builds when a caller supplies none.
 *
 * Extracted from `drawing.ts` to keep that file inside the AGENTS.md §6 size
 * limit, and because "what a headless session falls back to" is a separate idea
 * from "how a session is assembled". Three defaults live here:
 *
 * - **An in-memory settings store** for a caller with no `localStorage`-backed
 *   one. It behaves exactly like a fresh install: black ink on the pen.
 * - **The production offscreen rasterizer**, the only piece that needs a canvas
 *   and therefore the one a `node` test must replace.
 */

import type { CameraState } from '../camera/index.ts';
import {
  createRasterSurface,
  createSceneRasterizer,
  tileWorldRect,
  type SceneRasterizer,
} from '../render/index.ts';
import type { SceneStore, StyleTable } from '../scene/index.ts';
import { InMemorySettingsStorage, ToolSettingsStore } from '../tool-settings/index.ts';

/**
 * Builds the settings a session uses when the app supplies none.
 *
 * In-memory storage means "a fresh install that does not remember": black ink on
 * the pen, exactly as the real store's defaults. Only a test or a headless caller
 * takes this path; the app passes the `localStorage`-backed store.
 *
 * @returns A settings store backed by memory.
 */
export function createDefaultSettings(): ToolSettingsStore {
  return new ToolSettingsStore(new InMemorySettingsStorage());
}

/**
 * Builds the production tile rasterizer, the one that needs an offscreen canvas.
 *
 * Kept in its own function so `createDrawingSession` reads as a list of parts
 * rather than a nest of canvas setup, and so the canvas dependency is a single
 * line a `node` test can skip by injecting its own producer.
 *
 * @param camera - Reads the current camera when the surface is created.
 * @param styles - The style table the rasterizer resolves strokes through.
 * @param store - The scene it queries per tile.
 * @returns A rasterizer that can render any tile the queue asks for.
 */
export function createDefaultRasterizer(
  camera: () => CameraState,
  styles: StyleTable,
  store: SceneStore,
): SceneRasterizer {
  return createSceneRasterizer({
    surface: createRasterSurface(camera()),
    styleOf: (id) => styles.get(id),
    objectsInTile: (tile) => store.queryVisible(tileWorldRect(tile)),
  });
}
