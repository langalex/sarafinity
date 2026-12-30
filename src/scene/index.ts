/**
 * Public surface of the `scene` module (plan §4.1).
 *
 * Object types, the store, ops, undo, and the spatial index. `scene` is a leaf:
 * it imports only `shared` (AGENTS.md §7), so the renderer may read scene state
 * and nothing in the scene may reach toward rendering, UI, or persistence.
 *
 * M2 status: pen strokes only. `brush` and `text` object kinds arrive in M3 and
 * extend {@link SceneObject}, which forces every exhaustive switch to be updated
 * by the compiler rather than by hope.
 */

export {
  layerId,
  objectId,
  type LayerId,
  type ObjectId,
  type PenStroke,
  type SceneObject,
  type StrokeGeometry,
  type StrokeOrigin,
  type StyleId,
} from './types.ts';
export { retainedBytes, type SceneOp } from './ops.ts';
export { SceneStore } from './store.ts';
export { UndoStack, type UndoStackOptions } from './undo.ts';
export { SpatialIndex } from './index/spatial-index.ts';
export { DEFAULT_STYLE_ID, StyleTable, type BlendMode, type StyleSpec } from './styles.ts';
export {
  DEFAULT_PEN_PRESET,
  PEN_PRESETS,
  isPenPresetId,
  penPreset,
  type PenPreset,
  type PenPresetId,
} from './presets.ts';
export {
  DEFAULT_WORLD_PER_PX,
  MAX_STROKE_VERTICES,
  buildPenStroke,
  type BuildStrokeOptions,
  type RawSample,
} from './pen/stroke.ts';
export { hitTestCandidates, hitTestStroke, probeQueryRect, type EraseProbe } from './hit-test.ts';
export {
  DEFAULT_PRESSURE_FLOOR,
  buildOutline,
  widthAt,
  type OutlineOptions,
} from './pen/outline.ts';
export { catmullRomCentripetal, catmullRomChannels } from './pen/spline.ts';
export { resampleUniform, type ResampleOptions } from './pen/resample.ts';
